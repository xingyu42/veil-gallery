"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchMeCollectionPage,
  type MeCollectionKind,
  type MeCollectionResponse,
} from "./me-client";
import type { GalleryListItem } from "./types";

const PAGE_SIZE = 24;

export interface UseMeCollectionOptions<K extends MeCollectionKind> {
  kind: K;
  active: boolean;
  userId: number | null;
  onPageData?: (data: MeCollectionResponse<K>, reset: boolean) => void;
  onUnauthorized?: () => void;
}

export function useMeCollection<K extends MeCollectionKind>({
  kind,
  active,
  userId,
  onPageData,
  onUnauthorized,
}: UseMeCollectionOptions<K>) {
  const [items, setItems] = useState<GalleryListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const epochRef = useRef(0);
  const offsetRef = useRef(0);
  const hasMoreRef = useRef(false);
  const loadingMoreRef = useRef(false);
  const itemsRef = useRef<GalleryListItem[]>([]);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const onPageDataRef = useRef(onPageData);
  onPageDataRef.current = onPageData;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  const resetState = useCallback(() => {
    abortRef.current?.abort();
    epochRef.current += 1;
    loadingMoreRef.current = false;
    offsetRef.current = 0;
    hasMoreRef.current = false;
    itemsRef.current = [];
    setItems([]);
    setTotal(0);
    setHasMore(false);
    setHasLoaded(false);
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(null);
  }, []);

  const loadPage = useCallback(
    async (reset: boolean) => {
      if (userId === null) return;
      if (!reset && (loadingMoreRef.current || !hasMoreRef.current)) {
        return;
      }

      if (reset) {
        abortRef.current?.abort();
        epochRef.current += 1;
        loadingMoreRef.current = false;
        setLoading(true);
        setLoadingMore(false);
        setError(null);
        setLoadMoreError(null);
      } else {
        loadingMoreRef.current = true;
        setLoadingMore(true);
        setLoadMoreError(null);
      }

      const epoch = epochRef.current;
      const reqOffset = reset ? 0 : offsetRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      const res = await fetchMeCollectionPage(kind, PAGE_SIZE, reqOffset, {
        signal: controller.signal,
      });

      if (controller.signal.aborted || epoch !== epochRef.current) {
        return;
      }

      if (reset) {
        setLoading(false);
      } else {
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }

      if (!res.ok) {
        if (res.unauthorized) {
          onUnauthorizedRef.current?.();
        }
        if (reset) {
          setError(res.error);
          setHasLoaded(true);
        } else {
          setLoadMoreError(res.error);
        }
        return;
      }

      const nextItems = Array.isArray(res.data.items) ? res.data.items : [];
      const nextTotal =
        typeof res.data.total === "number" && Number.isFinite(res.data.total)
          ? Math.max(0, Math.floor(res.data.total))
          : nextItems.length;

      onPageDataRef.current?.(res.data, reset);

      if (reset) {
        itemsRef.current = nextItems;
        setItems(nextItems);
        offsetRef.current = res.data.next_offset ?? nextItems.length;
      } else {
        const seen = new Set(itemsRef.current.map((item) => item.id));
        const merged = [
          ...itemsRef.current,
          ...nextItems.filter((item) => !seen.has(item.id)),
        ];
        itemsRef.current = merged;
        setItems(merged);
        offsetRef.current =
          res.data.next_offset ?? reqOffset + nextItems.length;
      }

      setTotal(nextTotal);
      const nextHasMore = Boolean(res.data.has_next);
      hasMoreRef.current = nextHasMore;
      setHasMore(nextHasMore);
      setHasLoaded(true);
    },
    [kind, userId]
  );

  useEffect(() => {
    if (userId === null) {
      resetState();
      return;
    }
    if (active) {
      void loadPage(true);
    }
  }, [active, loadPage, resetState, userId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const el = sentinelRef.current;
    if (
      !el ||
      !active ||
      userId === null ||
      !hasMore ||
      loading ||
      error ||
      loadMoreError
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadPage(false);
        }
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    active,
    error,
    hasMore,
    items.length,
    loadMoreError,
    loadPage,
    loading,
    userId,
  ]);

  const removeItem = useCallback(
    (galleryId: number) => {
      const prev = itemsRef.current;
      const next = prev.filter((item) => item.id !== galleryId);
      if (next.length === prev.length) {
        return false;
      }
      itemsRef.current = next;
      setItems(next);
      offsetRef.current = Math.max(0, offsetRef.current - 1);
      setTotal((prevTotal) => Math.max(0, prevTotal - 1));
      if (next.length === 0 && hasMoreRef.current) {
        void loadPage(true);
      }
      return true;
    },
    [loadPage]
  );

  const clearAll = useCallback(() => {
    itemsRef.current = [];
    offsetRef.current = 0;
    hasMoreRef.current = false;
    setItems([]);
    setTotal(0);
    setHasMore(false);
    setHasLoaded(true);
  }, []);

  const reload = useCallback(() => loadPage(true), [loadPage]);
  const loadMore = useCallback(() => loadPage(false), [loadPage]);

  return {
    items,
    itemsRef,
    total,
    hasMore,
    hasLoaded,
    loading,
    loadingMore,
    error,
    loadMoreError,
    sentinelRef,
    reload,
    loadMore,
    removeItem,
    clearAll,
  };
}
