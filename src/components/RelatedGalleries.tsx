"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, ChevronLeft, Search } from "lucide-react";
import MasonryGrid from "./MasonryGrid";
import type { GalleryListItem } from "@/lib/types";

const RELATED_LIMIT = 12;
const INTERSECTION_ROOT_MARGIN = "400px 0px";

interface RelatedPayload {
  items?: GalleryListItem[];
  matched_model?: string | null;
  same_model_count?: number;
}

interface RelatedGalleriesProps {
  galleryId: number;
  primaryModel?: string | null;
}

function getSectionHeading(
  itemsCount: number,
  sameModelCount: number,
  model: string | null
): string {
  if (sameModelCount > 0 && model && sameModelCount >= itemsCount) {
    return `更多 ${model} 图集`;
  }
  if (sameModelCount > 0) {
    return "同模特与相关图集";
  }
  return "相关图集";
}

export default function RelatedGalleries({
  galleryId,
  primaryModel = null,
}: RelatedGalleriesProps) {
  const headingId = useId();
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const triggeredForIdRef = useRef<number | null>(null);

  const [items, setItems] = useState<GalleryListItem[]>([]);
  const [sameModelCount, setSameModelCount] = useState(0);
  const [fetchedModel, setFetchedModel] = useState<string | null>(null);

  useEffect(() => {
    setItems([]);
    setSameModelCount(0);
    setFetchedModel(null);

    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const loadRelated = async () => {
      try {
        const response = await fetch(
          `/api/gallery/${galleryId}/related?limit=${RELATED_LIMIT}`,
          { signal: controller.signal }
        );
        if (!response.ok || cancelled) return;
        const data = (await response.json()) as RelatedPayload;
        if (cancelled) return;

        const nextItems = Array.isArray(data.items)
          ? data.items.filter((item) => item && item.id !== galleryId)
          : [];
        if (nextItems.length === 0) return;

        const rawSameCount =
          typeof data.same_model_count === "number" &&
          Number.isFinite(data.same_model_count)
            ? Math.max(0, Math.min(nextItems.length, data.same_model_count))
            : 0;
        const rawModel =
          typeof data.matched_model === "string" &&
          data.matched_model.trim().length > 0
            ? data.matched_model.trim()
            : null;

        setItems(nextItems);
        setSameModelCount(rawSameCount);
        setFetchedModel(rawModel);
      } catch {
        // Silently collapse on network failure or abort without disturbing reading
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (triggeredForIdRef.current === galleryId) return;
        triggeredForIdRef.current = galleryId;
        observer.disconnect();
        void loadRelated();
      },
      { rootMargin: INTERSECTION_ROOT_MARGIN }
    );

    observer.observe(sentinel);

    return () => {
      cancelled = true;
      controller.abort();
      observer.disconnect();
    };
  }, [galleryId]);

  const effectiveModel = primaryModel?.trim() || fetchedModel || null;

  const handleScrollToTop = () => {
    if (typeof window === "undefined") return;
    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({
      top: 0,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  };

  return (
    <div className="mt-4">
      <div
        ref={sentinelRef}
        data-related-sentinel=""
        aria-hidden="true"
        className="h-px w-full"
      />

      <nav
        aria-label="图集末尾导航"
        className="flex flex-wrap items-center justify-center gap-2.5 border-t border-border/70 py-5"
      >
        <button
          type="button"
          onClick={handleScrollToTop}
          className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground active:scale-95"
        >
          <ArrowUp
            className="h-3.5 w-3.5 text-muted"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>返回顶部</span>
        </button>

        <Link
          href="/"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
        >
          <ChevronLeft
            className="h-3.5 w-3.5"
            strokeWidth={1.8}
            aria-hidden="true"
          />
          <span>返回发现</span>
        </Link>

        {effectiveModel && (
          <Link
            href={`/search?q=${encodeURIComponent(effectiveModel)}`}
            className="inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground"
          >
            <Search
              className="h-3.5 w-3.5 shrink-0 text-muted"
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span className="truncate">查看 {effectiveModel} 全部图集</span>
          </Link>
        )}
      </nav>

      {items.length > 0 && (
        <section
          aria-labelledby={headingId}
          className="mt-4 border-t border-border/70 pt-6"
        >
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2
              id={headingId}
              className="text-base font-medium tracking-tight text-foreground"
            >
              {getSectionHeading(items.length, sameModelCount, effectiveModel)}
            </h2>
            <span className="text-xs tabular-nums text-subtle">
              {items.length} 套
            </span>
          </div>

          <MasonryGrid
            items={items}
            priorityCount={0}
            density="compact"
          />
        </section>
      )}
    </div>
  );
}
