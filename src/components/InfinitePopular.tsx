"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import MasonryGrid from "./MasonryGrid";
import {
  buildPopularFeedCacheKey,
  useFeedScrollSnapshot,
} from "@/lib/feed-scroll-cache";
import type { PopularPage } from "@/lib/gallery-views";
import { buildPopularHref, type PopularWindow } from "@/lib/popular-periods";
import type { GalleryListItem } from "@/lib/types";
import {
  describeUpstreamError,
  UPSTREAM_FORBIDDEN,
  UPSTREAM_RATE_LIMIT,
} from "@/lib/upstream-error-messages";

export type PopularPageData = Pick<
  PopularPage,
  "items" | "total" | "next_offset" | "has_next" | "period"
>;

interface PopularFeedSnapshot {
  items: GalleryListItem[];
  offset: number;
  hasMore: boolean;
}

function buildPopularExpectedUrls(
  popularWindow: string,
  period?: string,
  isCurrentPeriod?: boolean
): string | string[] {
  const urls: string[] = [];
  const add = (url: string) => {
    if (!urls.includes(url)) urls.push(url);
  };

  if (isCurrentPeriod || !period) {
    add(buildPopularHref(popularWindow as PopularWindow));
    if (popularWindow === "day") {
      add("/popular?window=day");
    }
  }
  if (period) {
    add(buildPopularHref(popularWindow as PopularWindow, period));
    if (popularWindow === "day") {
      add(`/popular?window=day&period=${encodeURIComponent(period)}`);
    }
  }

  return urls.length === 1 ? urls[0]! : urls;
}

const FETCH_TIMEOUT_MS = 15_000;

function isTimeoutError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name =
    "name" in error
      ? String((error as { name?: unknown }).name).toLowerCase()
      : "";
  const message =
    "message" in error
      ? String((error as { message?: unknown }).message).toLowerCase()
      : "";
  return (
    name === "timeouterror" ||
    name === "aborterror" ||
    message.includes("timeout") ||
    message.includes("aborted") ||
    message.includes("timed out")
  );
}

function isNetworkError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name =
    "name" in error
      ? String((error as { name?: unknown }).name).toLowerCase()
      : "";
  const message =
    "message" in error
      ? String((error as { message?: unknown }).message).toLowerCase()
      : "";
  return (
    name === "typeerror" ||
    /failed to fetch|load failed|network|econn|enotfound|offline|socket/i.test(
      message
    )
  );
}

export default function InfinitePopular({
  initial,
  window: popularWindow,
  period,
  isCurrentPeriod,
  pageSize = 24,
}: {
  initial: PopularPageData;
  window: string;
  period?: string;
  isCurrentPeriod?: boolean;
  pageSize?: number;
}) {
  const pinnedPeriod = period ?? initial.period ?? undefined;
  const [items, setItems] = useState(initial.items);
  const [hasMore, setHasMore] = useState(initial.has_next);
  const [loadedPages, setLoadedPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const offsetRef = useRef(initial.next_offset);
  const hasMoreRef = useRef(initial.has_next);
  const seenRef = useRef(new Set(initial.items.map((g) => g.id)));
  const initialCountRef = useRef(initial.items.length);

  const cacheKey = buildPopularFeedCacheKey({
    window: popularWindow,
    period: pinnedPeriod,
  });
  const expectedUrls = buildPopularExpectedUrls(
    popularWindow,
    pinnedPeriod,
    isCurrentPeriod
  );

  useFeedScrollSnapshot<PopularFeedSnapshot>({
    restoreKey: cacheKey,
    expectedUrl: expectedUrls,
    getSnapshotState: () =>
      items.length > 0
        ? {
            items,
            offset: offsetRef.current,
            hasMore: hasMoreRef.current,
          }
        : null,
    hasExtraItems: () => items.length > initialCountRef.current,
    onRestore: (snapshotState) => {
      if (
        !Array.isArray(snapshotState?.items) ||
        snapshotState.items.length === 0
      ) {
        return false;
      }
      setItems(snapshotState.items);
      offsetRef.current = snapshotState.offset;
      hasMoreRef.current = Boolean(snapshotState.hasMore);
      setHasMore(Boolean(snapshotState.hasMore));
      seenRef.current = new Set(snapshotState.items.map((g) => g.id));
      setError(null);
      return true;
    },
  });

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set("window", popularWindow);
      if (pinnedPeriod) {
        params.set("period", pinnedPeriod);
      }
      params.set("limit", String(pageSize));
      params.set("offset", String(offsetRef.current));
      const res = await fetch(`/api/popular-galleries?${params.toString()}`, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          message?: string;
          error?: string;
        };
        if (res.status === 429) {
          throw new Error(UPSTREAM_RATE_LIMIT);
        }
        if (res.status === 403) {
          throw new Error(UPSTREAM_FORBIDDEN);
        }
        throw new Error(body.message || body.error || `HTTP ${res.status}`);
      }
      const data: PopularPageData = await res.json();
      if (pinnedPeriod && data.period && data.period !== pinnedPeriod) {
        hasMoreRef.current = false;
        setHasMore(false);
        return;
      }
      const seen = seenRef.current;
      const fresh = data.items.filter((g) => !seen.has(g.id));
      fresh.forEach((g) => seen.add(g.id));
      setItems((prev) => [...prev, ...fresh]);
      offsetRef.current = data.next_offset;
      hasMoreRef.current = data.has_next;
      setHasMore(data.has_next);
      setLoadedPages((n) => n + 1);
    } catch (caught) {
      if (isTimeoutError(caught)) {
        setError("请求超时，请稍后重试");
      } else if (isNetworkError(caught)) {
        setError("网络异常，请检查网络后重试");
      } else {
        const raw = caught instanceof Error ? caught.message : "";
        setError(
          describeUpstreamError(
            raw,
            "当前访问较繁忙，请稍后再试",
            "当前访问受限，请稍后再试",
            "榜单加载失败，请稍后重试"
          )
        );
      }
    } finally {
      setLoading(false);
      loadingRef.current = false;
    }
  }, [popularWindow, pinnedPeriod, pageSize]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || error) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "600px 0px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [error, hasMore, items.length, loadedPages, loadMore]);

  return (
    <div>
      <MasonryGrid items={items} showRank />
      <div
        ref={sentinelRef}
        className="flex min-h-24 items-center justify-center py-6"
      >
        {loading && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2.5 text-xs text-subtle"
          >
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" />
            <span>加载中…</span>
          </div>
        )}
      </div>
      {error && (
        <div
          role="alert"
          className="py-4 text-center text-sm text-status-danger"
        >
          {error}
          <button
            type="button"
            onClick={() => void loadMore()}
            className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
          >
            重试
          </button>
        </div>
      )}
      {!loading && !hasMore && items.length > 0 && (
        <p className="py-6 text-center text-xs tabular-nums text-subtle">
          已加载全部 {items.length} 套热门图集
        </p>
      )}
    </div>
  );
}
