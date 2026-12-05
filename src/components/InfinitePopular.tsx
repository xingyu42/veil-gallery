"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import MasonryGrid from "./MasonryGrid";
import type { PopularPage } from "@/lib/gallery-views";

export type PopularPageData = Pick<
  PopularPage,
  "items" | "total" | "next_offset" | "has_next"
>;

const FETCH_TIMEOUT_MS = 15_000;

/**
 * Infinite scroll over /api/popular-galleries. Unlike InfiniteGalleries the
 * source is a dense local Redis ZSET — no sparse-scan or empty-streak handling.
 * Parent remounts this component (key=window) when the board changes.
 */
export default function InfinitePopular({
  initial,
  window,
  pageSize = 24,
}: {
  initial: PopularPageData;
  window: string;
  pageSize?: number;
}) {
  const [items, setItems] = useState(initial.items);
  const [hasMore, setHasMore] = useState(initial.has_next);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  // Cursor state lives in refs: it drives fetch URLs/guards, never rendering,
  // so loadMore (and the observer) stays stable across page loads.
  const offsetRef = useRef(initial.next_offset);
  const hasMoreRef = useRef(initial.has_next);
  const seenRef = useRef(new Set(initial.items.map((g) => g.id)));

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMoreRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setError(false);
    try {
      const res = await fetch(
        `/api/popular-galleries?window=${window}&limit=${pageSize}&offset=${offsetRef.current}`,
        { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: PopularPageData = await res.json();
      const seen = seenRef.current;
      const fresh = data.items.filter((g) => !seen.has(g.id));
      fresh.forEach((g) => seen.add(g.id));
      setItems((prev) => [...prev, ...fresh]);
      offsetRef.current = data.next_offset;
      hasMoreRef.current = data.has_next;
      setHasMore(data.has_next);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
      loadingRef.current = false;
    }
  }, [window, pageSize]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "600px 0px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [loadMore]);

  return (
    <div>
      <MasonryGrid items={items} />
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
          加载失败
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
