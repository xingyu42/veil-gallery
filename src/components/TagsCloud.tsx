"use client";

import Link from "next/link";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Search, X } from "lucide-react";
import { scrollPageToTop } from "@/lib/dom-helpers";
import { markInAppNavigation } from "@/lib/in-app-navigation";
import { shouldHandleSearchShortcut } from "@/lib/search-jump";
import type { SearchTagsResult, TagSort } from "@/lib/search-tags";
import type { TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 120;
const FETCH_TIMEOUT_MS = 15_000;
const TAG_SORT_TABS: ReadonlyArray<{ value: TagSort; label: string }> = [
  { value: "popular", label: "图集最多" },
  { value: "name", label: "名称排序" },
];

export function parseTagsUrlParams(search: string): {
  q: string;
  sort: TagSort;
  page: number;
} {
  const params = new URLSearchParams(search);
  const q = (params.get("q") ?? "").trim();
  const sort: TagSort = params.get("sort") === "name" ? "name" : "popular";
  const rawPage = params.get("page");
  const parsedPage = rawPage ? Number.parseInt(rawPage, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  return { q, sort, page };
}

export function shouldHandleTagsHistoryLocation(pathname: string): boolean {
  return pathname === "/tags";
}

interface TagsCloudProps {
  initialQuery: string;
  initialSort: TagSort;
  initialPage: number;
  initialData: SearchTagsResult | null;
  initialError: string | null;
}

export default function TagsCloud({
  initialQuery,
  initialSort,
  initialPage,
  initialData,
  initialError,
}: TagsCloudProps) {
  const [query, setQuery] = useState(initialQuery);
  const [sortMode, setSortMode] = useState<TagSort>(initialSort);
  const [page, setPage] = useState(initialPage);
  const [items, setItems] = useState<TagItem[]>(initialData?.items ?? []);
  const [total, setTotal] = useState(initialData?.total ?? 0);
  const [hasNext, setHasNext] = useState(initialData?.has_next ?? false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const [committedKey, setCommittedKey] = useState(
    `${initialQuery}::${initialSort}`
  );

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastFetchedQuerySortRef = useRef(`${initialQuery}::${initialSort}`);
  const currentStateRef = useRef({
    q: initialQuery.trim(),
    sort: initialSort,
    page: initialPage,
  });

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const buildApiUrl = useCallback(
    (qVal: string, sortVal: TagSort, pageNum: number) => {
      const offset = Math.max(0, pageNum - 1) * PAGE_SIZE;
      const params = new URLSearchParams({
        sort: sortVal,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (qVal.trim()) params.set("q", qVal.trim());
      return `/api/tags?${params.toString()}`;
    },
    []
  );

  const syncBrowserUrl = useCallback(
    (qVal: string, sortVal: TagSort, pageNum: number) => {
      if (
        typeof window === "undefined" ||
        !shouldHandleTagsHistoryLocation(window.location.pathname)
      ) {
        return;
      }
      const params = new URLSearchParams();
      if (qVal.trim()) params.set("q", qVal.trim());
      if (sortVal !== "popular") params.set("sort", sortVal);
      if (pageNum > 1) params.set("page", String(pageNum));
      const qs = params.toString();
      window.history.replaceState(null, "", qs ? `/tags?${qs}` : "/tags");
    },
    []
  );

  const fetchTags = useCallback(
    async (
      qVal: string,
      sortVal: TagSort,
      pageNum: number,
      scrollToTop = false,
      syncUrl = true
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      setFailedPage(null);
      if (syncUrl) {
        syncBrowserUrl(qVal, sortVal, pageNum);
      }
      const nextKey = `${qVal}::${sortVal}`;
      lastFetchedQuerySortRef.current = nextKey;
      setCommittedKey(nextKey);
      currentStateRef.current = {
        q: qVal.trim(),
        sort: sortVal,
        page: pageNum,
      };

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, FETCH_TIMEOUT_MS);

      try {
        const res = await fetch(buildApiUrl(qVal, sortVal, pageNum), {
          signal: controller.signal,
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          if (abortRef.current !== controller) return;
          throw new Error(
            (errBody as { message?: string; error?: string }).message ||
              (errBody as { error?: string }).error ||
              "标签列表暂不可用，请稍后再试"
          );
        }

        const data = (await res.json()) as SearchTagsResult;
        if (abortRef.current !== controller || controller.signal.aborted) {
          return;
        }
        setItems(Array.isArray(data.items) ? data.items : []);
        setTotal(data.total ?? 0);
        setHasNext(Boolean(data.has_next));
        setPage(pageNum);

        if (scrollToTop) {
          scrollPageToTop();
        }
      } catch (err) {
        if (abortRef.current !== controller || controller.signal.aborted) {
          if (timedOut) {
            setFailedPage(pageNum);
            setError("标签加载超时，请稍后重试");
          }
          return;
        }
        setFailedPage(pageNum);
        setError(
          timedOut
            ? "标签加载超时，请稍后重试"
            : err instanceof Error
              ? err.message
              : "标签列表暂不可用，请稍后再试"
        );
      } finally {
        clearTimeout(timer);
        if (abortRef.current === controller) {
          setLoading(false);
        }
      }
    },
    [buildApiUrl, syncBrowserUrl]
  );

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (
      typeof window !== "undefined" &&
      shouldHandleTagsHistoryLocation(window.location.pathname)
    ) {
      const urlState = parseTagsUrlParams(window.location.search);
      if (
        urlState.q !== initialQuery.trim() ||
        urlState.sort !== initialSort ||
        urlState.page !== initialPage
      ) {
        const reconciledKey = `${urlState.q}::${urlState.sort}`;
        setFailedPage(null);
        setQuery(urlState.q);
        setSortMode(urlState.sort);
        setPage(urlState.page);
        lastFetchedQuerySortRef.current = reconciledKey;
        setCommittedKey(reconciledKey);
        currentStateRef.current = urlState;
        void fetchTags(urlState.q, urlState.sort, urlState.page, false, false);
        return;
      }
    }

    setLoading(false);
    setFailedPage(null);
    setQuery(initialQuery);
    setSortMode(initialSort);
    setPage(initialPage);
    setItems(initialData?.items ?? []);
    setTotal(initialData?.total ?? 0);
    setHasNext(initialData?.has_next ?? false);
    setError(initialError);
    const initialKey = `${initialQuery}::${initialSort}`;
    lastFetchedQuerySortRef.current = initialKey;
    setCommittedKey(initialKey);
    currentStateRef.current = {
      q: initialQuery.trim(),
      sort: initialSort,
      page: initialPage,
    };
  }, [fetchTags, initialData, initialError, initialPage, initialQuery, initialSort]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopState = () => {
      if (!shouldHandleTagsHistoryLocation(window.location.pathname)) {
        return;
      }
      const urlState = parseTagsUrlParams(window.location.search);
      const cur = currentStateRef.current;
      if (
        urlState.q === cur.q &&
        urlState.sort === cur.sort &&
        urlState.page === cur.page
      ) {
        return;
      }
      if (debounceRef.current) clearTimeout(debounceRef.current);
      const nextKey = `${urlState.q}::${urlState.sort}`;
      lastFetchedQuerySortRef.current = nextKey;
      setCommittedKey(nextKey);
      setQuery(urlState.q);
      setSortMode(urlState.sort);
      setPage(urlState.page);
      currentStateRef.current = urlState;
      void fetchTags(urlState.q, urlState.sort, urlState.page, false, false);
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [fetchTags]);

  useEffect(() => {
    const key = `${query}::${sortMode}`;
    if (key === lastFetchedQuerySortRef.current) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void fetchTags(query, sortMode, 1);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [fetchTags, query, sortMode]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const input = searchInputRef.current;
      if (!input || input.offsetParent === null) return;
      const hasOpenOverlay = Boolean(
        document.querySelector(
          '[role="dialog"], [aria-modal="true"], .yarl__root'
        )
      );
      if (
        !shouldHandleSearchShortcut(event, {
          activeElement: document.activeElement,
          hasOpenOverlay,
        })
      ) {
        return;
      }
      event.preventDefault();
      input.focus();
      if (input.value) {
        input.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    void fetchTags(query, sortMode, 1);
  };

  const handleSortChange = (nextSort: TagSort) => {
    if (nextSort === sortMode) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSortMode(nextSort);
    void fetchTags(query, nextSort, 1);
  };

  const handleClear = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setQuery("");
    void fetchTags("", sortMode, 1);
  };

  const isQueryPending = `${query}::${sortMode}` !== committedKey;

  const handlePageChange = (nextPage: number) => {
    if (nextPage < 1 || loading) return;
    if (isQueryPending) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      void fetchTags(query, sortMode, 1, true);
      return;
    }
    if (nextPage === page) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    void fetchTags(query, sortMode, nextPage, true);
  };

  const activeQuery = query.trim();
  const summaryLabel = loading
    ? "正在搜索..."
    : activeQuery
      ? `找到 ${total.toLocaleString()} 个标签`
      : `共 ${total.toLocaleString()} 个标签`;

  return (
    <>
      <div className="sticky top-0 z-40 -mx-3 mb-1.5 flex items-center border-b border-border/70 bg-header px-3 py-2 pt-[calc(0.5rem+env(safe-area-inset-top))] backdrop-blur-xl sm:-mx-6 sm:px-6 md:static md:mx-auto md:mb-4 md:max-w-xl md:border-b-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
        <form
          onSubmit={handleSubmit}
          role="search"
          className="min-w-0 flex-1"
        >
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-subtle"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
              placeholder="搜索标签名称…"
              aria-label="搜索标签名称"
              aria-keyshortcuts="/ Control+K Meta+K"
              className="h-10 w-full rounded-full bg-surface pl-10 pr-10 text-sm text-foreground placeholder:text-[14px] placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover md:placeholder:text-sm"
            />
            {query ? (
              <button
                type="button"
                onClick={handleClear}
                aria-label="清空标签搜索"
                className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : (
              <kbd
                aria-hidden="true"
                className="pointer-events-none absolute right-3 hidden h-5 items-center rounded border border-border bg-background/70 px-1.5 font-mono text-[10px] leading-none text-subtle md:inline-flex"
              >
                /
              </kbd>
            )}
          </div>
        </form>
      </div>

      <div className="mb-4 flex items-center justify-between gap-2 border-b border-border/70">
        <div
          role="tablist"
          aria-label="标签排序方式"
          className="flex shrink-0 items-center gap-4 text-[13px] sm:gap-5"
        >
          {TAG_SORT_TABS.map((tab) => {
            const active = sortMode === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSortChange(tab.value)}
                className={`relative shrink-0 whitespace-nowrap py-2 transition-colors duration-150 ease-[var(--ease-out)] md:py-1.5 ${
                  active
                    ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {!error && (
          <p
            className="shrink-0 whitespace-nowrap pr-1 text-xs tabular-nums text-subtle md:py-1 md:pr-0"
            aria-live="polite"
          >
            {summaryLabel}
          </p>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-status-warning/30 bg-status-warning/10 px-4 py-4 text-center text-sm text-status-warning"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void fetchTags(query, sortMode, failedPage ?? page)}
            className="mt-2 text-xs text-foreground underline underline-offset-4"
          >
            重试加载
          </button>
        </div>
      )}

      {!error && items.length > 0 && (
        <div
          className={`flex flex-wrap items-center gap-2 transition-opacity duration-150 ${
            loading ? "opacity-60" : "opacity-100"
          }`}
        >
          {items.map((tag) => (
            <Link
              key={tag.id}
              href={`/search?tag=${encodeURIComponent(tag.name)}`}
              onClick={(event) => {
                if (
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                ) {
                  return;
                }
                markInAppNavigation();
              }}
              title={`${tag.name} (${tag.gallery_count.toLocaleString()})`}
              className="group inline-flex min-h-9 max-w-full select-none items-center gap-1.5 rounded-full bg-surface px-3.5 py-1.5 text-[13px] leading-snug text-foreground/90 [-webkit-tap-highlight-color:transparent] transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-[0.97] motion-reduce:transition-none motion-reduce:active:scale-100"
            >
              <span className="text-subtle transition-colors duration-150 group-hover:text-muted">
                #
              </span>
              <span className="break-words">{tag.name}</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-subtle">
                {tag.gallery_count.toLocaleString()}
              </span>
            </Link>
          ))}
        </div>
      )}

      {!error && loading && items.length === 0 && (
        <div
          role="status"
          aria-live="polite"
          className="flex min-h-40 items-center justify-center gap-2.5 py-12 text-xs text-subtle"
        >
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" />
          <span>加载中…</span>
        </div>
      )}

      {!error && !loading && items.length === 0 && (
        <div className="rounded-xl border border-border bg-surface px-6 py-16 text-center">
          <p className="text-sm text-muted">
            {total > 0 && page > totalPages
              ? `第 ${page.toLocaleString()} 页超出当前结果范围（共 ${totalPages.toLocaleString()} 页）`
              : activeQuery
                ? `未找到与「${activeQuery}」匹配的标签`
                : "暂时没有可展示的标签，请稍后再试"}
          </p>
          {total > 0 && page > totalPages ? (
            <button
              type="button"
              onClick={() => handlePageChange(totalPages)}
              className="mt-4 inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
            >
              回到第 {totalPages.toLocaleString()} 页
            </button>
          ) : (
            activeQuery && (
              <button
                type="button"
                onClick={handleClear}
                className="mt-4 inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
              >
                清空筛选查看全部标签
              </button>
            )
          )}
        </div>
      )}

      {!error && (total > PAGE_SIZE || page > 1) && (
        <nav
          aria-label="标签分页"
          className="mt-8 flex items-center justify-center gap-3 border-t border-border/70 pt-6"
        >
          <button
            type="button"
            disabled={loading || isQueryPending || page <= 1}
            onClick={() => handlePageChange(Math.min(page - 1, totalPages))}
            className="rounded-full bg-surface px-4 py-2 text-xs text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            上一页
          </button>
          <span className="text-xs tabular-nums text-subtle">
            第 {page.toLocaleString()} / {totalPages.toLocaleString()} 页
          </span>
          <button
            type="button"
            disabled={loading || isQueryPending || !hasNext}
            onClick={() => handlePageChange(page + 1)}
            className="rounded-full bg-surface px-4 py-2 text-xs text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
          >
            下一页
          </button>
        </nav>
      )}
    </>
  );
}
