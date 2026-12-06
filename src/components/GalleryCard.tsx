"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Heart, X } from "lucide-react";
import RemoteImage from "./RemoteImage";
import {
  FALLBACK_COVER_RATIO,
  clampCoverRatio,
  getExplicitCoverRatio,
} from "@/lib/cover-ratio";
import { notifyBeforeFeedLeave } from "@/lib/feed-scroll-cache";
import {
  DESKTOP_NEW_TAB_MEDIA_QUERY,
  markInAppNavigation,
  shouldOpenCardInNewTab,
} from "@/lib/in-app-navigation";
import { imageUrl } from "@/lib/image-url";
import { parseGalleryTitle } from "@/lib/gallery-title";
import { useInteractions } from "./InteractionsProvider";
import type { GalleryImagePage, GalleryListItem } from "@/lib/types";

const HOVER_FETCH_DELAY_MS = 160;
const PREVIEW_LIMIT = 6;

const MAX_PREVIEW_CACHE_ENTRIES = 120;
const MAX_PRELOADED_URLS = 400;

const previewFrameCache = new Map<number, number[]>();
const preloadedUrls = new Set<string>();

function setBoundedPreviewCache(id: number, frames: number[]): void {
  if (previewFrameCache.has(id)) {
    previewFrameCache.delete(id);
  } else if (previewFrameCache.size >= MAX_PREVIEW_CACHE_ENTRIES) {
    const oldest = previewFrameCache.keys().next().value;
    if (oldest !== undefined) previewFrameCache.delete(oldest);
  }
  previewFrameCache.set(id, frames);
}

function preloadImageUrl(url: string): void {
  if (typeof window === "undefined" || preloadedUrls.has(url)) return;
  if (preloadedUrls.size >= MAX_PRELOADED_URLS) {
    const oldest = preloadedUrls.values().next().value;
    if (oldest !== undefined) preloadedUrls.delete(oldest);
  }
  preloadedUrls.add(url);
  const img = new window.Image();
  img.referrerPolicy = "no-referrer";
  img.src = url;
}

function CoverPlaceholder({ label }: { label: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 text-xs text-subtle">
      <span>{label}</span>
    </div>
  );
}

export interface GalleryCardAction {
  kind: "unlike" | "remove";
  label: string;
  onTrigger: (galleryId: number) => void;
  isPending?: (galleryId: number) => boolean;
}

export default function GalleryCard({
  gallery,
  priority = false,
  ratioOverride,
  onRatioDetected,
  itemAction,
  rank,
}: {
  gallery: GalleryListItem;
  priority?: boolean;
  ratioOverride?: number;
  onRatioDetected?: (id: number, ratio: number) => void;
  itemAction?: GalleryCardAction;
  rank?: number;
}) {
  const coverId = gallery.cover?.image_id ?? null;
  const title = gallery.title || `图集 #${gallery.id}`;
  const href = `/gallery/${gallery.id}`;
  const explicitRatio = getExplicitCoverRatio(gallery);
  const [localMeasuredRatio, setLocalMeasuredRatio] = useState<number | null>(
    null
  );
  const ratio =
    explicitRatio ?? ratioOverride ?? localMeasuredRatio ?? FALLBACK_COVER_RATIO;

  const parsed = useMemo(
    () => parseGalleryTitle(title, gallery.series_number),
    [title, gallery.series_number]
  );

  const { isBookmarked, toggleBookmark } = useInteractions();
  const saved = isBookmarked(gallery.id);

  const [frames, setFrames] = useState<number[]>(() => {
    const cached = previewFrameCache.get(gallery.id);
    if (cached && cached.length > 1) return cached;
    return coverId ? [coverId] : [];
  });
  const [hovering, setHovering] = useState(false);
  const [activeFrameIdx, setActiveFrameIdx] = useState(0);
  const [coverFailed, setCoverFailed] = useState(false);
  const [openInNewTab, setOpenInNewTab] = useState(true);
  const hoverTimerRef = useRef<number | null>(null);
  const fetchingRef = useRef(false);
  const cardRectRef = useRef<{ left: number; width: number } | null>(null);

  useEffect(() => {
    setOpenInNewTab(shouldOpenCardInNewTab());
    if (typeof window === "undefined") return;

    const update = () => {
      setOpenInNewTab(shouldOpenCardInNewTab());
    };

    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia(DESKTOP_NEW_TAB_MEDIA_QUERY)
        : null;
    if (mql && typeof mql.addEventListener === "function") {
      mql.addEventListener("change", update);
      return () => {
        mql.removeEventListener("change", update);
      };
    }

    if (typeof window.addEventListener === "function") {
      window.addEventListener("resize", update);
      return () => {
        window.removeEventListener("resize", update);
      };
    }
  }, []);

  useEffect(() => {
    setCoverFailed(false);
  }, [coverId]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

  const handleCoverLoad = useCallback(
    (naturalWidth?: number, naturalHeight?: number) => {
      setCoverFailed(false);
      if (
        explicitRatio !== null ||
        typeof naturalWidth !== "number" ||
        typeof naturalHeight !== "number" ||
        !(naturalWidth > 0) ||
        !(naturalHeight > 0)
      ) {
        return;
      }
      const nextRatio = clampCoverRatio(naturalWidth / naturalHeight);
      if (onRatioDetected) {
        onRatioDetected(gallery.id, nextRatio);
      } else {
        setLocalMeasuredRatio(nextRatio);
      }
    },
    [explicitRatio, gallery.id, onRatioDetected]
  );

  const ensurePreviewFrames = async () => {
    if (coverFailed) return;
    const cached = previewFrameCache.get(gallery.id);
    if (cached && cached.length > 1) {
      setFrames(cached);
      return;
    }
    if (fetchingRef.current || gallery.image_count <= 1) return;
    fetchingRef.current = true;
    try {
      const response = await fetch(
        `/api/gallery/${gallery.id}/images?offset=0&limit=${PREVIEW_LIMIT}&total=${gallery.image_count}`
      );
      if (!response.ok) return;
      const data = (await response.json()) as GalleryImagePage;
      const uploadedIds = (data.items ?? [])
        .filter(
          (img) =>
            (img.status === "active" || !img.status) && img.uploaded !== false
        )
        .map((img) => img.id);

      const merged: number[] = [];
      if (coverId && coverId > 0) merged.push(coverId);
      for (const id of uploadedIds) {
        if (!merged.includes(id)) merged.push(id);
      }
      const bounded = merged.slice(0, PREVIEW_LIMIT);
      if (bounded.length > 1) {
        setBoundedPreviewCache(gallery.id, bounded);
        setFrames(bounded);
        for (const id of bounded) {
          preloadImageUrl(imageUrl(id));
        }
      }
    } catch {
    } finally {
      fetchingRef.current = false;
    }
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse" || coverFailed) return;
    const rect = e.currentTarget.getBoundingClientRect();
    cardRectRef.current = { left: rect.left, width: rect.width };
    setHovering(true);
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = window.setTimeout(() => {
      void ensurePreviewFrames();
    }, HOVER_FETCH_DELAY_MS);
  };

  const handlePointerLeave = () => {
    cardRectRef.current = null;
    setHovering(false);
    setActiveFrameIdx(0);
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== "mouse" || coverFailed || frames.length <= 1) return;
    const rect = cardRectRef.current ?? e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const progress = Math.min(
      0.999,
      Math.max(0, (e.clientX - rect.left) / rect.width)
    );
    const nextIdx = Math.floor(progress * frames.length);
    if (nextIdx !== activeFrameIdx) {
      setActiveFrameIdx(nextIdx);
    }
  };

  const activeFrameId = frames[activeFrameIdx] ?? coverId;
  const showScrubOverlay = hovering && !coverFailed && frames.length > 1;
  const brandIssueLabel = [parsed.brand, parsed.issue].filter(Boolean).join(" ");
  const itemActionPending = itemAction?.isPending
    ? itemAction.isPending(gallery.id)
    : false;
  const itemActionAriaLabel = itemAction
    ? `${itemAction.label} ${parsed.primaryTitle}`
    : "";
  const validRank =
    typeof rank === "number" && Number.isInteger(rank) && rank > 0
      ? rank
      : null;
  const formattedRank =
    validRank !== null ? String(validRank).padStart(2, "0") : null;

  return (
    <article
      className="group relative min-w-0"
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerMove={handlePointerMove}
    >
      <div
        style={{ aspectRatio: String(ratio) }}
        className="relative w-full overflow-hidden rounded-xl bg-placeholder"
      >
        {coverId ? (
          <RemoteImage
            id={coverId}
            alt={title}
            priority={priority}
            onLoad={handleCoverLoad}
            onError={() => {
              setCoverFailed(true);
              setHovering(false);
            }}
            className="h-full w-full object-cover transition-opacity duration-150 ease-[var(--ease-out)]"
            placeholderClassName="h-full w-full animate-pulse bg-placeholder"
            fallback={<CoverPlaceholder label="图片暂不可用" />}
          />
        ) : (
          <CoverPlaceholder label="暂无封面" />
        )}

        {showScrubOverlay && activeFrameId && activeFrameId !== coverId && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl(activeFrameId)}
            alt=""
            aria-hidden="true"
            decoding="async"
            referrerPolicy="no-referrer"
            className="pointer-events-none absolute inset-0 z-[4] h-full w-full object-cover"
          />
        )}

        {showScrubOverlay && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-2.5 top-2 z-10 flex gap-1"
          >
            {frames.map((frameId, idx) => (
              <span
                key={frameId}
                className={`h-0.5 flex-1 rounded-full transition-colors duration-150 ${
                  idx === activeFrameIdx ? "bg-white" : "bg-white/35"
                }`}
              />
            ))}
          </div>
        )}

        {showScrubOverlay && (
          <span className="keep-white pointer-events-none absolute left-2.5 top-4 z-10 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium tabular-nums backdrop-blur-sm">
            {activeFrameIdx + 1} / {gallery.image_count}P
          </span>
        )}

        {brandIssueLabel && !coverFailed && (
          <span className="keep-white pointer-events-none absolute bottom-2.5 left-2.5 z-10 hidden max-w-[calc(100%-20px)] truncate rounded-md bg-black/65 px-2 py-0.5 text-[11px] opacity-0 backdrop-blur-sm transition-opacity duration-150 ease-[var(--ease-out)] group-hover:opacity-100 group-focus-within:opacity-100 md:block [@media(hover:none)]:hidden">
            {brandIssueLabel}
          </span>
        )}

        {itemAction && (
          <button
            type="button"
            disabled={itemActionPending}
            onClick={() => itemAction.onTrigger(gallery.id)}
            aria-label={itemActionAriaLabel}
            title={itemAction.label}
            className={`absolute right-12 top-3 z-20 hidden h-8 w-8 items-center justify-center rounded-full backdrop-blur-sm transition-opacity duration-150 ease-[var(--ease-out)] active:scale-95 disabled:opacity-60 md:flex [@media(hover:none)]:hidden ${
              itemAction.kind === "unlike"
                ? "bg-black/65 text-saved opacity-0 hover:bg-black/75 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                : "bg-black/55 text-white opacity-0 hover:bg-black/75 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
            }`}
          >
            {itemAction.kind === "unlike" ? (
              <Heart
                className="h-3.5 w-3.5 fill-saved text-saved"
                strokeWidth={2}
                aria-hidden="true"
              />
            ) : (
              <X
                className="h-3.5 w-3.5 text-white"
                strokeWidth={2}
                aria-hidden="true"
              />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={() => void toggleBookmark(gallery.id)}
          aria-label={saved ? `取消收藏 ${parsed.primaryTitle}` : `收藏 ${parsed.primaryTitle}`}
          aria-pressed={saved}
          title={saved ? "取消收藏" : "收藏图集"}
          className={`absolute right-2.5 top-3 z-20 hidden h-8 w-8 items-center justify-center rounded-full backdrop-blur-sm transition-opacity duration-150 ease-[var(--ease-out)] active:scale-95 md:flex [@media(hover:none)]:hidden ${
            saved
              ? "bg-black/65 text-saved opacity-100"
              : "bg-black/55 text-white opacity-0 hover:bg-black/75 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
          }`}
        >
          <Bookmark
            className={`h-3.5 w-3.5 ${saved ? "fill-saved text-saved" : "text-white"}`}
            strokeWidth={2}
          />
        </button>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-1.5 px-0.5">
        {formattedRank && validRank !== null && (
          <span
            data-popular-rank={validRank}
            aria-label={`第 ${validRank} 名`}
            className={`shrink-0 font-mono text-xs tabular-nums tracking-tight ${
              validRank <= 3
                ? "font-semibold text-foreground"
                : "text-subtle"
            }`}
          >
            {formattedRank}
          </span>
        )}
        <Link
          href={href}
          target={openInNewTab ? "_blank" : undefined}
          rel={openInNewTab ? "noopener noreferrer" : undefined}
          prefetch={false}
          onClick={(e) => {
            if (
              openInNewTab ||
              e.metaKey ||
              e.ctrlKey ||
              e.shiftKey ||
              e.altKey ||
              e.button !== 0
            ) {
              return;
            }
            notifyBeforeFeedLeave();
            markInAppNavigation();
          }}
          className="min-w-0 flex-1 focus-visible:outline-none after:absolute after:inset-0 after:z-[1] after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-foreground focus-visible:after:outline-offset-2"
        >
          <h2 className="truncate text-[13px] leading-snug text-foreground/90 transition-colors duration-150 group-hover:text-foreground">
            {parsed.primaryTitle}
          </h2>
          {openInNewTab && <span className="sr-only">（在新标签页打开）</span>}
        </Link>
        <div className="flex shrink-0 items-center gap-1">
          <span className="text-[11px] tabular-nums text-subtle">
            {gallery.image_count}P
          </span>
          {itemAction && (
            <button
              type="button"
              disabled={itemActionPending}
              onClick={() => itemAction.onTrigger(gallery.id)}
              aria-label={itemActionAriaLabel}
              title={itemAction.label}
              className="relative z-20 -my-1.5 flex h-9 w-9 items-center justify-center rounded-full text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground active:scale-95 disabled:opacity-60 md:hidden [@media(hover:none)]:flex"
            >
              {itemAction.kind === "unlike" ? (
                <Heart
                  className="h-3.5 w-3.5 fill-saved text-saved"
                  strokeWidth={1.9}
                  aria-hidden="true"
                />
              ) : (
                <X
                  className="h-3.5 w-3.5 text-muted"
                  strokeWidth={1.9}
                  aria-hidden="true"
                />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => void toggleBookmark(gallery.id)}
            aria-label={saved ? `取消收藏 ${parsed.primaryTitle}` : `收藏 ${parsed.primaryTitle}`}
            aria-pressed={saved}
            title={saved ? "取消收藏" : "收藏图集"}
            className="relative z-20 -my-1.5 -mr-1.5 flex h-9 w-9 items-center justify-center rounded-full text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground active:scale-95 md:hidden [@media(hover:none)]:flex"
          >
            <Bookmark
              className={`h-3.5 w-3.5 ${saved ? "fill-saved text-saved" : "text-muted"}`}
              strokeWidth={1.9}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {brandIssueLabel && (
        <p className="mt-0.5 truncate px-0.5 text-[11px] leading-tight text-subtle md:hidden [@media(hover:none)]:block">
          {brandIssueLabel}
        </p>
      )}
    </article>
  );
}
