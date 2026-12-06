"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import MasonryGrid from "./MasonryGrid";
import {
  FEED_BEFORE_LEAVE_EVENT,
  buildDiscoverFeedCacheKey,
  consumePopRestoreEligibility,
  deleteFeedScrollSnapshot,
  installFeedNavigationTracker,
  readFeedScrollSnapshot,
  saveFeedScrollSnapshot,
  scheduleScrollRestore,
} from "@/lib/feed-scroll-cache";
import { describeUpstreamError } from "@/lib/upstream-error-messages";
import type { GalleryListItem, Paginated } from "@/lib/types";

type CursorSource = "index" | "upstream";
type Page = Paginated<GalleryListItem> & {
  next_offset?: number;
  source?: CursorSource;
  reset?: boolean;
};

interface DiscoverFeedSnapshot {
  items: GalleryListItem[];
  offset: number;
  source: CursorSource;
  hasMore: boolean;
}

const MAX_CONSECUTIVE_EMPTY = 3;
const FETCH_TIMEOUT_MS = 20_000;

function isTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const name = error.name.toLowerCase();
  const message = error.message.toLowerCase();
  return (
    name === "timeouterror" ||
    name === "aborterror" ||
    message.includes("timeout") ||
    message.includes("aborted") ||
    message.includes("timed out")
  );
}

export default function InfiniteGalleries({
  initial,
  category,
  pageSize = 12,
}: {
  initial: Page;
  category?: string;
  pageSize?: number;
}) {
  const initialSource: CursorSource = initial.source ?? "index";
  const [items, setItems] = useState(initial.items);
  const [offset, setOffset] = useState(
    initial.next_offset ?? initial.offset + initial.items.length
  );
  const [source, setSource] = useState<CursorSource>(initialSource);
  const [hasMore, setHasMore] = useState(initial.has_next ?? true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stoppedReason, setStoppedReason] = useState<"end" | "empty" | null>(
    null
  );
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(false);
  const consecutiveEmptyRef = useRef(0);
  const generationRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const prefetchAbortRef = useRef<AbortController | null>(null);
  const prefetchRef = useRef<{
    category: string;
    source: CursorSource;
    offset: number;
    data: Page;
  } | null>(null);
  const prefetchingRef = useRef(false);

  const categoryKey = category ?? "";
  const cacheKey = buildDiscoverFeedCacheKey(category);
  const initialCountRef = useRef(initial.items.length);
  const lastScrollYRef = useRef(0);
  const snapshotStateRef = useRef<DiscoverFeedSnapshot>({
    items,
    offset,
    source,
    hasMore,
  });
  snapshotStateRef.current = { items, offset, source, hasMore };

  const persistSnapshot = useCallback(() => {
    const current = snapshotStateRef.current;
    if (current.items.length === 0) return;
    const scrollY =
      typeof window !== "undefined"
        ? Math.max(0, window.scrollY || lastScrollYRef.current)
        : lastScrollYRef.current;
    saveFeedScrollSnapshot<DiscoverFeedSnapshot>(cacheKey, {
      scrollY,
      state: {
        items: current.items,
        offset: current.offset,
        source: current.source,
        hasMore: current.hasMore,
      },
    });
  }, [cacheKey]);

  const buildUrl = useCallback(
    (off: number, src: CursorSource) => {
      const params = new URLSearchParams({
        limit: String(pageSize),
        offset: String(off),
        source: src,
      });
      if (category) params.set("category", category);
      return `/api/galleries?${params}`;
    },
    [category, pageSize]
  );

  const prefetchNext = useCallback(
    async (forOffset: number, forSource: CursorSource) => {
      if (!hasMore) return;
      if (
        prefetchRef.current &&
        prefetchRef.current.category === categoryKey &&
        prefetchRef.current.source === forSource &&
        prefetchRef.current.offset === forOffset
      ) {
        return;
      }
      if (prefetchingRef.current) return;
      prefetchingRef.current = true;
      const gen = generationRef.current;
      prefetchAbortRef.current?.abort();
      const controller = new AbortController();
      prefetchAbortRef.current = controller;
      const timer = window.setTimeout(
        () => controller.abort(),
        FETCH_TIMEOUT_MS
      );
      try {
        const res = await fetch(buildUrl(forOffset, forSource), {
          signal: controller.signal,
        });
        if (!res.ok || gen !== generationRef.current) return;
        const data: Page = await res.json();
        if (gen !== generationRef.current) return;
        prefetchRef.current = {
          category: categoryKey,
          source: forSource,
          offset: forOffset,
          data,
        };
      } catch {
      } finally {
        window.clearTimeout(timer);
        if (prefetchAbortRef.current === controller) {
          prefetchingRef.current = false;
        }
      }
    },
    [buildUrl, categoryKey, hasMore]
  );

  const applyPage = useCallback(
    (data: Page, currentOffset: number, currentSource: CursorSource) => {
      const nextSource: CursorSource = data.source ?? currentSource;
      setSource(nextSource);
      if (data.reset) {
        prefetchRef.current = null;
      }

      setItems((prev) => {
        const ids = new Set(prev.map((g) => g.id));
        return [...prev, ...data.items.filter((g) => !ids.has(g.id))];
      });

      const next = data.next_offset ?? currentOffset + pageSize;
      setOffset(next);

      if (data.items.length === 0) {
        consecutiveEmptyRef.current += 1;
        if (consecutiveEmptyRef.current >= MAX_CONSECUTIVE_EMPTY) {
          setHasMore(false);
          setStoppedReason("empty");
        } else {
          const stillHasNext =
            data.has_next ??
            (Number.isFinite(data.total) ? next < data.total : true);
          setHasMore(Boolean(stillHasNext));
          if (!stillHasNext) setStoppedReason("end");
        }
      } else {
        consecutiveEmptyRef.current = 0;
        setStoppedReason(null);
        const stillHasNext =
          data.has_next ??
          (Number.isFinite(data.total) ? next < data.total : true);
        setHasMore(Boolean(stillHasNext));
        if (!stillHasNext) setStoppedReason("end");
      }

      return { next, nextSource };
    },
    [pageSize]
  );

  const loadMore = useCallback(async () => {
    if (loadingRef.current || !hasMore) return;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    const gen = generationRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, FETCH_TIMEOUT_MS);

    try {
      let data: Page;
      const hit = prefetchRef.current;
      if (
        hit &&
        hit.category === categoryKey &&
        hit.source === source &&
        hit.offset === offset
      ) {
        data = hit.data;
        prefetchRef.current = null;
      } else {
        const res = await fetch(buildUrl(offset, source), {
          signal: controller.signal,
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.message || body.error || `HTTP ${res.status}`);
        }
        data = await res.json();
      }
      if (gen !== generationRef.current) return;
      const { next, nextSource } = applyPage(data, offset, source);
      void prefetchNext(next, nextSource);
    } catch (e) {
      if (gen !== generationRef.current) return;
      if (controller.signal.aborted && !timedOut) return;
      if (timedOut || isTimeoutError(e)) {
        setError("加载超时，请重试");
      } else {
        setError(e instanceof Error ? e.message : "加载失败");
      }
    } finally {
      window.clearTimeout(timer);
      if (gen === generationRef.current) {
        setLoading(false);
        loadingRef.current = false;
      }
    }
  }, [
    applyPage,
    buildUrl,
    categoryKey,
    hasMore,
    offset,
    prefetchNext,
    source,
  ]);

  const resumeAfterEmptyStop = useCallback(() => {
    consecutiveEmptyRef.current = 0;
    setStoppedReason(null);
    setHasMore(true);
    setError(null);
    void loadMore();
  }, [loadMore]);

  useEffect(() => {
    if (hasMore) void prefetchNext(offset, source);
  }, [offset, source, hasMore, prefetchNext]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || error) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "800px 0px" }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [error, hasMore, items.length, loadMore]);

  const prevSyncPropsRef = useRef({ initial, category });

  useEffect(() => {
    if (
      prevSyncPropsRef.current.initial === initial &&
      prevSyncPropsRef.current.category === category
    ) {
      return;
    }
    prevSyncPropsRef.current = { initial, category };
    generationRef.current += 1;
    loadAbortRef.current?.abort();
    prefetchAbortRef.current?.abort();
    loadingRef.current = false;
    prefetchingRef.current = false;
    setLoading(false);
    setItems(initial.items);
    setSource(initial.source ?? "index");
    setOffset(initial.next_offset ?? initial.offset + initial.items.length);
    setHasMore(initial.has_next ?? true);
    setError(null);
    setStoppedReason(null);
    consecutiveEmptyRef.current = 0;
    prefetchRef.current = null;
  }, [initial, category]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    installFeedNavigationTracker();
    const expectedUrl = category
      ? `/?category=${encodeURIComponent(category)}`
      : "/";
    const eligibility = consumePopRestoreEligibility(expectedUrl);
    if (eligibility === "restore") {
      const snapshot = readFeedScrollSnapshot<DiscoverFeedSnapshot>(cacheKey);
      if (
        snapshot &&
        Array.isArray(snapshot.state?.items) &&
        snapshot.state.items.length > 0
      ) {
        setItems(snapshot.state.items);
        setOffset(snapshot.state.offset);
        setSource(snapshot.state.source ?? "index");
        setHasMore(Boolean(snapshot.state.hasMore));
        setError(null);
        setStoppedReason(null);
        lastScrollYRef.current = snapshot.scrollY;
        return scheduleScrollRestore(snapshot.scrollY);
      }
      return;
    }
    deleteFeedScrollSnapshot(cacheKey);
  }, [cacheKey, category]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let debounceTimer: number | null = null;

    const handleScroll = () => {
      lastScrollYRef.current = Math.max(0, window.scrollY || 0);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        if (
          lastScrollYRef.current > 0 ||
          snapshotStateRef.current.items.length > initialCountRef.current
        ) {
          persistSnapshot();
        }
      }, 200);
    };

    const handleBeforeLeave = () => {
      persistSnapshot();
    };

    const handlePageHide = () => {
      if (
        lastScrollYRef.current > 0 ||
        snapshotStateRef.current.items.length > initialCountRef.current
      ) {
        persistSnapshot();
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener(FEED_BEFORE_LEAVE_EVENT, handleBeforeLeave);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener(FEED_BEFORE_LEAVE_EVENT, handleBeforeLeave);
      window.removeEventListener("pagehide", handlePageHide);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
    };
  }, [persistSnapshot]);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      loadAbortRef.current?.abort();
      prefetchAbortRef.current?.abort();
    };
  }, []);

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
          {describeUpstreamError(error, "加载受限，请稍后再试")}
          <button
            type="button"
            onClick={() => void loadMore()}
            className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
          >
            重试
          </button>
        </div>
      )}
      {!loading && !hasMore && stoppedReason === "empty" && (
        <div className="py-6 text-center text-sm text-subtle">
          暂时没有更多可展示的图集
          <button
            type="button"
            onClick={() => void resumeAfterEmptyStop()}
            className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
          >
            继续尝试
          </button>
        </div>
      )}
      {!loading && !hasMore && items.length > 0 && stoppedReason !== "empty" && (
        <p className="py-6 text-center text-xs tabular-nums text-subtle">
          已加载全部 {items.length} 套图集
        </p>
      )}
      {!loading && !hasMore && items.length === 0 && stoppedReason !== "empty" && (
        <p className="py-12 text-center text-sm text-subtle">暂无可用图集</p>
      )}
    </div>
  );
}
