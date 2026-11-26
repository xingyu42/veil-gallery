"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import GalleryCard from "./GalleryCard";
import type { SearchGalleriesResult, SearchSort } from "@/lib/search-galleries";
import { dedupeTags } from "@/lib/search-tag-utils";
import type { CategoryItem, GalleryListItem, TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 12;
const FETCH_TIMEOUT_MS = 15_000;
const EMPTY_TAGS: string[] = [];
const EMPTY_CATEGORIES: CategoryItem[] = [];
const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);

const SORT_OPTIONS: Array<{ value: SearchSort; label: string }> = [
  { value: "relevance", label: "相关度" },
  { value: "latest", label: "最新更新" },
  { value: "images", label: "图片最多" },
];

type SearchPageData = SearchGalleriesResult & {
  matched_tags?: TagItem[];
  categories?: CategoryItem[];
};

interface SearchClientProps {
  initialQuery: string;
  initialCategory?: string;
  initialTags?: string[];
  initialSort: SearchSort;
  initialData: SearchPageData | null;
  categories?: CategoryItem[];
  initialError: string | null;
}

function normalizeTagKey(tag: string): string {
  return tag.trim().normalize("NFKC").toLowerCase();
}

function buildSearchKey(
  qVal: string,
  categoryVal: string,
  tagsVal: readonly string[],
  sortVal: SearchSort
): string {
  return [qVal, categoryVal, tagsVal.join("\u0000"), sortVal].join("\u0001");
}

function buildSearchPageUrl(
  qVal: string,
  categoryVal: string,
  tagsVal: readonly string[],
  sortVal: SearchSort
): string {
  const params = new URLSearchParams();
  if (qVal.trim()) params.set("q", qVal.trim());
  if (categoryVal.trim()) params.set("category", categoryVal.trim());
  for (const tag of tagsVal) {
    if (tag.trim()) params.append("tag", tag.trim());
  }
  if (sortVal !== "relevance") params.set("sort", sortVal);
  const qs = params.toString();
  return qs ? `/search?${qs}` : "/search";
}

export default function SearchClient({
  initialQuery,
  initialCategory = "",
  initialTags = EMPTY_TAGS,
  initialSort,
  initialData,
  categories = EMPTY_CATEGORIES,
  initialError,
}: SearchClientProps) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory);
  const [tags, setTags] = useState<string[]>(initialTags);
  const [tagInput, setTagInput] = useState("");
  const [sort, setSort] = useState<SearchSort>(initialSort);
  const [items, setItems] = useState<GalleryListItem[]>(
    initialData?.items ?? []
  );
  const [matchedTags, setMatchedTags] = useState<TagItem[]>(
    initialData?.matched_tags ?? []
  );
  const [matchedCategories, setMatchedCategories] = useState<CategoryItem[]>(
    initialData?.matched_categories ?? []
  );
  const [categoryList, setCategoryList] = useState<CategoryItem[]>(categories);
  const [total, setTotal] = useState(initialData?.total ?? 0);
  const [offset, setOffset] = useState(
    initialData?.next_offset ?? initialData?.items.length ?? 0
  );
  const [hasMore, setHasMore] = useState(initialData?.has_next ?? false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFetchedKeyRef = useRef(
    buildSearchKey(initialQuery, initialCategory, initialTags, initialSort)
  );
  const committedParamsRef = useRef({
    q: initialQuery,
    category: initialCategory,
    tags: initialTags,
    sort: initialSort,
  });

  const buildApiUrl = useCallback(
    (
      qVal: string,
      categoryVal: string,
      tagsVal: readonly string[],
      sortVal: SearchSort,
      off: number
    ) => {
      const params = new URLSearchParams({
        sort: sortVal,
        limit: String(PAGE_SIZE),
        offset: String(off),
      });
      if (qVal.trim()) params.set("q", qVal.trim());
      if (categoryVal.trim()) params.set("category", categoryVal.trim());
      for (const tag of tagsVal) {
        if (tag.trim()) params.append("tag", tag.trim());
      }
      if (off > 0) {
        params.set("include_meta", "0");
      } else if (categoryList.length === 0) {
        params.set("include_categories", "1");
      }
      return `/api/search?${params.toString()}`;
    },
    [categoryList.length]
  );

  const syncBrowserUrl = useCallback(
    (
      qVal: string,
      categoryVal: string,
      tagsVal: readonly string[],
      sortVal: SearchSort
    ) => {
      if (typeof window === "undefined") return;
      const nextUrl = buildSearchPageUrl(qVal, categoryVal, tagsVal, sortVal);
      if (window.location.pathname + window.location.search === nextUrl) return;
      window.history.replaceState(null, "", nextUrl);
    },
    []
  );

  const runSearch = useCallback(
    async (
      qVal: string,
      categoryVal: string,
      tagsVal: readonly string[],
      sortVal: SearchSort,
      options?: { updateHistory?: boolean }
    ) => {
      searchSeqRef.current += 1;
      const seq = searchSeqRef.current;

      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadingMoreRef.current = false;
      setLoadingMore(false);

      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      setLoadMoreError(null);
      if (options?.updateHistory !== false) {
        syncBrowserUrl(qVal, categoryVal, tagsVal, sortVal);
      }
      lastFetchedKeyRef.current = buildSearchKey(
        qVal,
        categoryVal,
        tagsVal,
        sortVal
      );
      committedParamsRef.current = {
        q: qVal,
        category: categoryVal,
        tags: [...tagsVal],
        sort: sortVal,
      };

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, FETCH_TIMEOUT_MS);

      try {
        const res = await fetch(
          buildApiUrl(qVal, categoryVal, tagsVal, sortVal, 0),
          {
            signal: controller.signal,
          }
        );

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          if (seq !== searchSeqRef.current) return;
          throw new Error(
            (errBody as { message?: string; error?: string }).message ||
              (errBody as { error?: string }).error ||
              "搜索服务暂不可用，请稍后再试"
          );
        }

        const data = (await res.json()) as SearchPageData;
        if (seq !== searchSeqRef.current) return;
        if (!Array.isArray(data.items)) {
          throw new Error("搜索服务返回格式异常，请稍后再试");
        }
        setItems(data.items);
        setMatchedTags(qVal.trim() ? (data.matched_tags ?? []) : []);
        setMatchedCategories(data.matched_categories ?? []);
        if (Array.isArray(data.categories) && data.categories.length > 0) {
          setCategoryList(data.categories);
        }
        setTotal(data.total);
        setOffset(data.next_offset ?? data.items.length);
        setHasMore(Boolean(data.has_next));
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        if (controller.signal.aborted && !timedOut) return;
        setItems([]);
        setMatchedTags([]);
        setMatchedCategories([]);
        setTotal(0);
        setOffset(0);
        setHasMore(false);
        setError(
          timedOut
            ? "搜索请求超时，请稍后重试"
            : err instanceof Error
              ? err.message
              : "搜索服务暂不可用，请稍后再试"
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

  const loadMore = useCallback(
    async (forceRetry = false) => {
      const committed = committedParamsRef.current;
      const draftKey = buildSearchKey(query, category, tags, sort);
      const committedKey = buildSearchKey(
        committed.q,
        committed.category,
        committed.tags,
        committed.sort
      );
      if (
        loadingMoreRef.current ||
        loading ||
        !hasMore ||
        error ||
        draftKey !== committedKey ||
        (!forceRetry && loadMoreError)
      ) {
        return;
      }
      loadingMoreRef.current = true;
      setLoadingMore(true);
      setLoadMoreError(null);

      const seq = searchSeqRef.current;
      loadMoreAbortRef.current?.abort();
      const controller = new AbortController();
      loadMoreAbortRef.current = controller;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, FETCH_TIMEOUT_MS);

      try {
        const res = await fetch(
          buildApiUrl(
            committed.q,
            committed.category,
            committed.tags,
            committed.sort,
            offset
          ),
          {
            signal: controller.signal,
          }
        );
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          if (seq !== searchSeqRef.current) return;
          throw new Error(
            (errBody as { message?: string; error?: string }).message ||
              "加载更多失败，请稍后重试"
          );
        }
        const data = (await res.json()) as SearchGalleriesResult;
        if (seq !== searchSeqRef.current) return;
        if (!Array.isArray(data.items)) {
          throw new Error("加载更多失败，请稍后重试");
        }
        setItems((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...data.items.filter((item) => !seen.has(item.id))];
        });
        setTotal(data.total);
        setOffset(data.next_offset ?? offset + data.items.length);
        setHasMore(Boolean(data.has_next));
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        if (controller.signal.aborted && !timedOut) return;
        setLoadMoreError(
          timedOut
            ? "加载更多超时，请稍后重试"
            : err instanceof Error
              ? err.message
              : "加载更多失败，请稍后重试"
        );
      } finally {
        clearTimeout(timer);
        if (
          seq === searchSeqRef.current &&
          loadMoreAbortRef.current === controller
        ) {
          setLoadingMore(false);
          loadingMoreRef.current = false;
        }
      }
    },
    [
      buildApiUrl,
      category,
      error,
      hasMore,
      loadMoreError,
      loading,
      offset,
      query,
      sort,
      tags,
    ]
  );

  // Sync props when user navigates from another route to /search with new searchParams
  useEffect(() => {
    searchSeqRef.current += 1;
    abortRef.current?.abort();
    loadMoreAbortRef.current?.abort();
    loadingMoreRef.current = false;
    setLoading(false);
    setLoadingMore(false);

    setQuery(initialQuery);
    setCategory(initialCategory);
    setTags(initialTags);
    setSort(initialSort);
    setItems(initialData?.items ?? []);
    setMatchedTags(initialData?.matched_tags ?? []);
    setMatchedCategories(initialData?.matched_categories ?? []);
    setCategoryList(categories);
    setTotal(initialData?.total ?? 0);
    setOffset(initialData?.next_offset ?? initialData?.items.length ?? 0);
    setHasMore(initialData?.has_next ?? false);
    setError(initialError);
    setLoadMoreError(null);
    lastFetchedKeyRef.current = buildSearchKey(
      initialQuery,
      initialCategory,
      initialTags,
      initialSort
    );
    committedParamsRef.current = {
      q: initialQuery,
      category: initialCategory,
      tags: initialTags,
      sort: initialSort,
    };
  }, [
    categories,
    initialCategory,
    initialData,
    initialError,
    initialQuery,
    initialSort,
    initialTags,
  ]);

  // Handle Header form submits & browser history navigation while already on /search
  useEffect(() => {
    const onHeaderNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail;
      const nextQ = detail?.q ?? "";
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setQuery(nextQ);
      setCategory("");
      setTags([]);
      setSort("relevance");
      void runSearch(nextQ, "", [], "relevance", { updateHistory: false });
    };

    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const nextQ = params.get("q")?.trim() ?? "";
      const nextCategory = params.get("category")?.trim() ?? "";
      const nextTags = dedupeTags(params.getAll("tag"));
      const rawSort = params.get("sort")?.trim() as SearchSort | undefined;
      const nextSort: SearchSort =
        rawSort && VALID_SORTS.has(rawSort) ? rawSort : "relevance";
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setQuery(nextQ);
      setCategory(nextCategory);
      setTags(nextTags);
      setSort(nextSort);
      void runSearch(nextQ, nextCategory, nextTags, nextSort, {
        updateHistory: false,
      });
    };

    window.addEventListener("veil:search-navigate", onHeaderNavigate);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("veil:search-navigate", onHeaderNavigate);
      window.removeEventListener("popstate", onPopState);
    };
  }, [runSearch]);

  // 300ms debounced search on query changes
  useEffect(() => {
    const key = buildSearchKey(query, category, tags, sort);
    if (key === lastFetchedKeyRef.current) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void runSearch(query, category, tags, sort);
    }, DEBOUNCE_MS);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [category, query, sort, tags, runSearch]);

  useEffect(() => {
    return () => {
      searchSeqRef.current += 1;
      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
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
    void runSearch(query, category, tags, sort);
  };

  const handleSortChange = (nextSort: SearchSort) => {
    if (nextSort === sort) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSort(nextSort);
    void runSearch(query, category, tags, nextSort);
  };

  const handleCategoryChange = (nextCategory: string) => {
    if (nextCategory === category) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setCategory(nextCategory);
    void runSearch(query, nextCategory, tags, sort);
  };

  const handleAddTag = (rawTag: string) => {
    const nextTags = dedupeTags([...tags, rawTag]);
    setTagInput("");
    if (nextTags.length === tags.length) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setTags(nextTags);
    void runSearch(query, category, nextTags, sort);
  };

  const handleRemoveTag = (tagToRemove: string) => {
    const targetKey = normalizeTagKey(tagToRemove);
    const nextTags = tags.filter((tag) => normalizeTagKey(tag) !== targetKey);
    if (nextTags.length === tags.length) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setTags(nextTags);
    void runSearch(query, category, nextTags, sort);
  };

  const handleToggleTag = (rawTag: string) => {
    const targetKey = normalizeTagKey(rawTag);
    const exists = tags.some((tag) => normalizeTagKey(tag) === targetKey);
    if (exists) {
      handleRemoveTag(rawTag);
    } else {
      handleAddTag(rawTag);
    }
  };

  const handleTagInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (tagInput.trim()) {
        handleAddTag(tagInput);
      }
    }
  };

  const handleClear = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setQuery("");
    void runSearch("", category, tags, sort);
  };

  const handleClearAll = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setQuery("");
    setCategory("");
    setTags([]);
    setTagInput("");
    void runSearch("", "", [], sort);
  };

  const selectedTagKeys = new Set(tags.map(normalizeTagKey));
  const hasFilters = Boolean(
    query.trim() || category.trim() || tags.length > 0
  );
  const categoryOptions =
    category && !categoryList.some((item) => item.name === category)
      ? [{ name: category, gallery_count: 0 }, ...categoryList]
      : categoryList;

  const summaryLabel = (() => {
    if (loading) return "正在搜索...";
    if (query.trim()) return `找到 ${total} 个相关图集`;
    const parts: string[] = [];
    if (category.trim()) parts.push(`分类“${category.trim()}”`);
    if (tags.length > 0) {
      parts.push(`标签 ${tags.map((t) => `#${t}`).join(" + ")}`);
    }
    if (parts.length > 0) return `${parts.join(" · ")} · 共 ${total} 个图集`;
    return `共 ${total} 个可展示图集`;
  })();

  const emptyLabel = (() => {
    const scopeParts: string[] = [];
    if (category.trim()) scopeParts.push(`分类：${category.trim()}`);
    if (tags.length > 0) {
      scopeParts.push(`标签：${tags.map((t) => `#${t}`).join(" + ")}`);
    }
    const scopeSuffix =
      scopeParts.length > 0 ? `（${scopeParts.join("，")}）` : "";
    if (query.trim()) {
      return `未找到与“${query.trim()}”${scopeSuffix}匹配的图集`;
    }
    if (scopeParts.length > 0) {
      return `${scopeParts.join(" · ")} 下暂无可展示的图集`;
    }
    return "索引中暂无可展示的图集";
  })();

  return (
    <div>
      <form
        onSubmit={handleSubmit}
        role="search"
        className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center"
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

        <div className="sm:w-56">
          <select
            value={category}
            onChange={(e) => handleCategoryChange(e.target.value)}
            aria-label="按分类筛选"
            className="h-11 w-full rounded-xl border border-border bg-card px-3 text-sm text-foreground transition focus:border-accent/60 focus:outline-none"
          >
            <option value="">全部分类</option>
            {categoryOptions.map((c) => (
              <option key={c.name} value={c.name}>
                {c.gallery_count > 0
                  ? `${c.name} (${c.gallery_count})`
                  : c.name}
              </option>
            ))}
          </select>
        </div>
      </form>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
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

          {category && (
            <button
              type="button"
              onClick={() => handleCategoryChange("")}
              aria-label={`移除分类 ${category}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-3 py-1 text-xs text-accent ring-1 ring-accent/40 transition hover:bg-accent/20"
            >
              <span>分类: {category}</span>
              <span aria-hidden="true">×</span>
            </button>
          )}

          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => handleRemoveTag(tag)}
              aria-label={`移除标签 ${tag}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-3 py-1 text-xs text-accent ring-1 ring-accent/40 transition hover:bg-accent/20"
            >
              <span>#{tag}</span>
              <span aria-hidden="true">×</span>
            </button>
          ))}

          <div className="relative flex items-center">
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={handleTagInputKeyDown}
              placeholder="+ 添加标签筛选..."
              aria-label="添加标签筛选"
              className="h-8 w-36 rounded-full border border-border bg-card pl-3 pr-7 text-xs text-foreground placeholder:text-subtle transition focus:w-44 focus:border-accent/60 focus:outline-none"
            />
            {tagInput.trim() && (
              <button
                type="button"
                onClick={() => handleAddTag(tagInput)}
                aria-label="确认添加标签"
                className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full text-xs text-accent transition hover:bg-accent/15"
              >
                +
              </button>
            )}
          </div>
        </div>

        {!error && <p className="text-xs text-subtle">{summaryLabel}</p>}
      </div>

      {!error && query.trim() && matchedCategories.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/60 px-4 py-3">
          <span className="text-xs text-subtle">命中分类</span>
          {matchedCategories.slice(0, 6).map((cat) => {
            const active = category === cat.name;
            return (
              <button
                key={cat.name}
                type="button"
                onClick={() =>
                  handleCategoryChange(active ? "" : cat.name)
                }
                className={`rounded-full px-3 py-1 text-xs transition ${
                  active
                    ? "bg-accent text-accent-foreground"
                    : "border border-border bg-card text-muted hover:border-accent/50 hover:text-accent"
                }`}
              >
                {cat.name}
                <span className="ml-1.5 opacity-60">{cat.gallery_count}</span>
              </button>
            );
          })}
        </div>
      )}

      {error && (
        <div className="mb-8 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-4 text-center text-sm text-status-warning">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void runSearch(query, category, tags, sort)}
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
            <h2 className="text-xs font-medium text-subtle">
              相关标签（点击加入或移除交集筛选）
            </h2>
          </div>
          <div className="flex flex-wrap gap-2">
            {matchedTags.slice(0, 12).map((tag) => {
              const active = selectedTagKeys.has(normalizeTagKey(tag.name));
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => handleToggleTag(tag.name)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs transition ${
                    active
                      ? "bg-accent text-accent-foreground"
                      : "border border-border bg-card text-muted hover:border-accent/60 hover:bg-accent/10 hover:text-accent"
                  }`}
                >
                  <span>#{tag.name}</span>
                  <span className={active ? "opacity-80" : "text-subtle"}>
                    {tag.gallery_count}
                  </span>
                </button>
              );
            })}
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
          <p className="text-sm text-muted">{emptyLabel}</p>
          {hasFilters && (
            <button
              type="button"
              onClick={handleClearAll}
              className="mt-4 inline-flex items-center rounded-full border border-border px-4 py-1.5 text-xs text-foreground transition hover:border-accent/50 hover:text-accent"
            >
              清空筛选条件查看全部图集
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

      {!error && loadMoreError && items.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-center text-sm text-status-warning">
          <p>{loadMoreError}</p>
          <button
            type="button"
            onClick={() => void loadMore(true)}
            className="mt-2 text-xs text-accent underline"
          >
            重试加载更多
          </button>
        </div>
      )}

      {!error &&
        !loadMoreError &&
        !loading &&
        !loadingMore &&
        !hasMore &&
        items.length > 0 && (
        <p className="pb-6 text-center text-sm text-subtle">
          已经到底了 · 共 {items.length} 个图集
        </p>
      )}
    </div>
  );
}
