"use client";

import Link from "next/link";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Search } from "lucide-react";
import SelectDropdown, { type SelectOption } from "./SelectDropdown";
import type { SearchTagsResult, TagSort } from "@/lib/search-tags";
import type { TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 120;
const FETCH_TIMEOUT_MS = 15_000;
const TAG_SORT_OPTIONS: readonly SelectOption[] = [
  { value: "popular", label: "按图集数排序" },
  { value: "name", label: "按名称排序" },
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

function sizeForCount(count: number, maxCount: number): number {
  const ratio = Math.log(Math.max(0, count) + 1) / Math.log(maxCount + 1);
  return Number((0.85 + 0.7 * ratio).toFixed(2));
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
  const [directoryTotal, setDirectoryTotal] = useState<number | null>(
    !initialQuery.trim() && initialData ? initialData.total : null
  );
  const [hasNext, setHasNext] = useState(initialData?.has_next ?? false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const [committedKey, setCommittedKey] = useState(
    `${initialQuery}::${initialSort}`
  );

  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
        if (!qVal.trim()) {
          setDirectoryTotal(data.total ?? 0);
        }
        setHasNext(Boolean(data.has_next));
        setPage(pageNum);

        if (scrollToTop && typeof window !== "undefined") {
          window.scrollTo({ top: 0, behavior: "smooth" });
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

  // Sync props when navigating to /tags, or reconcile with replaceState URL on history back/forward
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
    if (!initialQuery.trim() && initialData) {
      setDirectoryTotal(initialData.total);
    }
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

  // Keep state synced when navigating browser history within /tags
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

  // 300ms debounced search when query changes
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
    return () => {
      abortRef.current?.abort();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const maxCount = useMemo(
    () => Math.max(...items.map((tag) => tag.gallery_count), 1),
    [items]
  );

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

  return (
    <>
      <p
        className="mt-1.5 text-xs tabular-nums text-subtle"
        aria-live="polite"
      >
        {activeQuery ? (
          <>
            找到 {total.toLocaleString()} 个匹配标签
            {directoryTotal !== null &&
              `（全站共 ${directoryTotal.toLocaleString()} 个标签）`}
          </>
        ) : (
          <>共 {total.toLocaleString()} 个标签</>
        )}
        {total > 0 && `  第 ${page.toLocaleString()} / ${totalPages.toLocaleString()} 页`}
      </p>

      <form
        onSubmit={handleSubmit}
        role="search"
        className="my-4 flex flex-wrap items-center gap-2.5"
      >
        <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            placeholder="搜索标签名称..."
            aria-label="搜索标签名称"
            className="h-10 w-full rounded-full bg-surface pl-10 pr-16 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover"
          />
          {query && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="清空标签搜索"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full px-2 py-1 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground"
            >
              清空
            </button>
          )}
        </div>

        <SelectDropdown
          value={sortMode}
          options={TAG_SORT_OPTIONS}
          onChange={(val) => handleSortChange(val as TagSort)}
          ariaLabel="标签排序方式"
          className="w-40 shrink-0"
          triggerClassName="h-10"
        />
      </form>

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
          className={`flex flex-wrap items-baseline gap-x-2.5 gap-y-2 leading-[1.9] transition-opacity duration-150 ${
            loading ? "opacity-60" : "opacity-100"
          }`}
        >
          {items.map((tag) => (
            <Link
              key={tag.id}
              href={`/search?tag=${encodeURIComponent(tag.name)}`}
              title={`${tag.name} ${tag.gallery_count.toLocaleString()} 个图集`}
              className="inline-block rounded-lg px-2 py-0.5 text-foreground/90 transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              style={{
                fontSize: `${sizeForCount(tag.gallery_count, maxCount)}em`,
              }}
            >
              <span>{tag.name}</span>
              <span className="ml-1 text-[0.72em] tabular-nums text-subtle">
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
