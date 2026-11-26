"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import GalleryCard from "./GalleryCard";
import TagPill from "./TagPill";
import type { SearchGalleriesResult, SearchSort } from "@/lib/search-galleries";
import type { GalleryListItem, TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 12;
const FETCH_TIMEOUT_MS = 15_000;

const SORT_OPTIONS: Array<{ value: SearchSort; label: string }> = [
  { value: "relevance", label: "相关度" },
  { value: "latest", label: "最新更新" },
  { value: "images", label: "图片最多" },
];

type SearchPageData = SearchGalleriesResult & { matched_tags?: TagItem[] };

interface SearchClientProps {
  initialQuery: string;
  initialSort: SearchSort;
  initialData: SearchPageData | null;
  initialError: string | null;
}

export default function SearchClient({
  initialQuery,
  initialSort,
  initialData,
  initialError,
}: SearchClientProps) {
  const [query, setQuery] = useState(initialQuery);
  const [sort, setSort] = useState<SearchSort>(initialSort);
  const [items, setItems] = useState<GalleryListItem[]>(
    initialData?.items ?? []
  );
  const [matchedTags, setMatchedTags] = useState<TagItem[]>(
    initialData?.matched_tags ?? []
  );
  const [total, setTotal] = useState(initialData?.total ?? 0);
  const [offset, setOffset] = useState(
    initialData?.next_offset ?? initialData?.items.length ?? 0
  );
  const [hasMore, setHasMore] = useState(initialData?.has_next ?? false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFetchedKeyRef = useRef(
    `${initialQuery}::${initialSort}`
  );

  const buildApiUrl = useCallback(
    (qVal: string, sortVal: SearchSort, off: number) => {
      const params = new URLSearchParams({
        sort: sortVal,
        limit: String(PAGE_SIZE),
        offset: String(off),
      });
      if (qVal.trim()) params.set("q", qVal.trim());
      return `/api/search?${params.toString()}`;
    },
    []
  );

  const syncBrowserUrl = useCallback((qVal: string, sortVal: SearchSort) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams();
    if (qVal.trim()) params.set("q", qVal.trim());
    if (sortVal !== "relevance") params.set("sort", sortVal);
    const qs = params.toString();
    const nextUrl = qs ? `/search?${qs}` : "/search";
    window.history.replaceState(null, "", nextUrl);
  }, []);

  const runSearch = useCallback(
    async (qVal: string, sortVal: SearchSort) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      syncBrowserUrl(qVal, sortVal);
      lastFetchedKeyRef.current = `${qVal}::${sortVal}`;

      try {
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        const res = await fetch(buildApiUrl(qVal, sortVal, 0), {
          signal: controller.signal,
        });
        clearTimeout(timer);

        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            (body as { message?: string; error?: string }).message ||
              (body as { error?: string }).error ||
              "搜索服务暂不可用，请稍后再试"
          );
        }

        const data = body as SearchPageData;
        setItems(data.items);
        setMatchedTags(qVal.trim() ? (data.matched_tags ?? []) : []);
        setTotal(data.total);
        setOffset(data.next_offset ?? data.items.length);
        setHasMore(Boolean(data.has_next));
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        setItems([]);
        setMatchedTags([]);
        setTotal(0);
        setOffset(0);
        setHasMore(false);
        setError(
          err instanceof Error
            ? err.message
            : "搜索服务暂不可用，请稍后再试"
        );
      } finally {
        if (abortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [buildApiUrl, syncBrowserUrl]
  );

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || loading || !hasMore || error) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);

    try {
      const res = await fetch(buildApiUrl(query, sort, offset), {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          (body as { message?: string; error?: string }).message ||
            "加载更多失败，请稍后重试"
        );
      }
      const data = body as SearchGalleriesResult;
      setItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        return [...prev, ...data.items.filter((item) => !seen.has(item.id))];
      });
      setTotal(data.total);
      setOffset(data.next_offset ?? offset + data.items.length);
      setHasMore(Boolean(data.has_next));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "加载更多失败，请稍后重试"
      );
    } finally {
      setLoadingMore(false);
      loadingMoreRef.current = false;
    }
  }, [buildApiUrl, error, hasMore, loading, offset, query, sort]);

  // Sync props when user navigates via Header search form to a different ?q=
  useEffect(() => {
    setQuery(initialQuery);
    setSort(initialSort);
    setItems(initialData?.items ?? []);
    setMatchedTags(initialData?.matched_tags ?? []);
    setTotal(initialData?.total ?? 0);
    setOffset(initialData?.next_offset ?? initialData?.items.length ?? 0);
    setHasMore(initialData?.has_next ?? false);
    setError(initialError);
    lastFetchedKeyRef.current = `${initialQuery}::${initialSort}`;
  }, [initialData, initialError, initialQuery, initialSort]);

  // 300ms debounced search on query changes
  useEffect(() => {
    const key = `${query}::${sort}`;
    if (key === lastFetchedKeyRef.current) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void runSearch(query, sort);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, sort, runSearch]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "800px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const el = sentinelRef.current;
        if (!el || loadingMoreRef.current || !hasMore) return;
        if (el.getBoundingClientRect().top <= window.innerHeight + 800) {
          void loadMore();
        }
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [loadMore, hasMore]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    void runSearch(query, sort);
  };

  const handleSortChange = (nextSort: SearchSort) => {
    if (nextSort === sort) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSort(nextSort);
    void runSearch(query, nextSort);
  };

  const handleClear = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setQuery("");
    void runSearch("", sort);
  };

  return (
    <div>
      <form
        onSubmit={handleSubmit}
        role="search"
        className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center"
      >
        <div className="relative flex-1">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="输入关键词、期号（如 Vol.447）、简体或繁体、日文或英文..."
            aria-label="搜索图集关键词"
            className="h-11 w-full rounded-xl border border-border bg-card pl-4 pr-20 text-sm text-foreground placeholder:text-subtle transition focus:border-accent/60 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="清空搜索"
              className="absolute right-11 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs text-muted transition hover:text-foreground"
            >
              清空
            </button>
          )}
          <button
            type="submit"
            aria-label="搜索"
            className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted transition hover:text-accent"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          </button>
        </div>
      </form>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs text-subtle">排序</span>
          <div className="inline-flex rounded-lg border border-border bg-card p-1">
            {SORT_OPTIONS.map((option) => {
              const active = sort === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => handleSortChange(option.value)}
                  className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                    active
                      ? "bg-accent text-accent-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        {!error && (
          <p className="text-xs text-subtle">
            {loading
              ? "正在搜索..."
              : query.trim()
                ? `找到 ${total} 个相关图集`
                : `共 ${total} 个可展示图集`}
          </p>
        )}
      </div>

      {error && (
        <div className="mb-8 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-4 text-center text-sm text-status-warning">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void runSearch(query, sort)}
            className="mt-2 text-xs text-accent underline"
          >
            重试搜索
          </button>
        </div>
      )}

      {!error && query.trim() && matchedTags.length > 0 && (
        <section
          aria-label="相关标签"
          className="mb-6 rounded-xl border border-border bg-card/60 px-4 py-3"
        >
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs font-medium text-subtle">相关标签</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            {matchedTags.slice(0, 12).map((tag) => (
              <TagPill
                key={tag.id}
                name={tag.name}
                count={tag.gallery_count}
              />
            ))}
          </div>
        </section>
      )}

      {!error && items.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
          {items.map((gallery) => (
            <GalleryCard key={gallery.id} gallery={gallery} />
          ))}
        </div>
      )}

      {!error && !loading && items.length === 0 && (
        <div className="rounded-xl border border-border bg-card px-6 py-16 text-center">
          <p className="text-sm text-muted">
            {query.trim()
              ? `未找到与“${query.trim()}”匹配的图集`
              : "索引中暂无可展示的图集"}
          </p>
          {query.trim() && (
            <button
              type="button"
              onClick={handleClear}
              className="mt-4 inline-flex items-center rounded-full border border-border px-4 py-1.5 text-xs text-foreground transition hover:border-accent/50 hover:text-accent"
            >
              清空关键词查看全部图集
            </button>
          )}
        </div>
      )}

      <div
        ref={sentinelRef}
        className="flex min-h-20 items-center justify-center py-6"
      >
        {(loading || loadingMore) && (
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-accent/30 border-t-accent" />
        )}
      </div>

      {!error && !loading && !loadingMore && !hasMore && items.length > 0 && (
        <p className="pb-6 text-center text-sm text-subtle">
          已经到底了 · 共 {items.length} 个图集
        </p>
      )}
    </div>
  );
}
