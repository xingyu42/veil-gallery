"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ChevronRight,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import MasonryGrid from "./MasonryGrid";
import ModalDialog from "./ModalDialog";
import SearchHistoryDropdown, {
  useSearchHistoryListbox,
} from "./SearchHistoryDropdown";
import TagAutocompleteInput from "./TagAutocompleteInput";
import { parseGalleryTitle } from "@/lib/gallery-title";
import {
  buildSearchFeedCacheKey,
  canonicalizeRelativeUrl,
  deleteFeedScrollSnapshot,
  getCurrentRelativeUrl,
  notifyBeforeFeedLeave,
  useFeedScrollSnapshot,
} from "@/lib/feed-scroll-cache";
import { markInAppNavigation } from "@/lib/in-app-navigation";
import type { SearchGalleriesResult, SearchSort } from "@/lib/search-galleries";
import { useSearchHistory } from "@/lib/search-history";
import {
  parseDirectGalleryJump,
  shouldHandleSearchShortcut,
} from "@/lib/search-jump";
import { dedupeTags } from "@/lib/search-tag-utils";
import type { CategoryItem, GalleryListItem, TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const PAGE_SIZE = 24;
const FETCH_TIMEOUT_MS = 15_000;
const EMPTY_TAGS: string[] = [];
const EMPTY_CATEGORIES: CategoryItem[] = [];
const EMPTY_POPULAR_TAGS: TagItem[] = [];
const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);

const SORT_OPTIONS: Array<{ value: SearchSort; label: string }> = [
  { value: "relevance", label: "相关度" },
  { value: "latest", label: "最新更新" },
  { value: "images", label: "图片最多" },
];

type SearchPageData = SearchGalleriesResult & {
  matched_tags?: TagItem[];
  categories?: CategoryItem[];
  exact_gallery?: GalleryListItem;
};

interface SearchFeedSnapshot {
  items: GalleryListItem[];
  offset: number;
  hasMore: boolean;
  total: number;
  exactGallery: GalleryListItem | null;
  matchedTags: TagItem[];
  matchedCategories: CategoryItem[];
}

interface SearchClientProps {
  initialQuery: string;
  initialCategory?: string;
  initialTags?: string[];
  initialSort: SearchSort;
  initialFilterOpen?: boolean;
  initialData: SearchPageData | null;
  categories?: CategoryItem[];
  popularTags?: TagItem[];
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

function parseSearchUrl(search: string): {
  q: string;
  category: string;
  tags: string[];
  sort: SearchSort;
} {
  const params = new URLSearchParams(search);
  const nextQ = params.get("q")?.trim() ?? "";
  const nextCategory = params.get("category")?.trim() ?? "";
  const nextTags = dedupeTags(params.getAll("tag"));
  const rawSort = params.get("sort")?.trim() as SearchSort | undefined;
  const nextSort: SearchSort =
    rawSort && VALID_SORTS.has(rawSort) ? rawSort : "relevance";
  return { q: nextQ, category: nextCategory, tags: nextTags, sort: nextSort };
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
  initialFilterOpen = false,
  initialData,
  categories = EMPTY_CATEGORIES,
  popularTags = EMPTY_POPULAR_TAGS,
  initialError,
}: SearchClientProps) {
  const router = useRouter();
  const { history, addTerm, removeTerm, clearAll } = useSearchHistory();
  const [filterSheetOpen, setFilterSheetOpen] = useState(initialFilterOpen);
  const [isDesktopViewport, setIsDesktopViewport] = useState(false);
  const [showAllSheetCategories, setShowAllSheetCategories] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(initialCategory);
  const [tags, setTags] = useState<string[]>(initialTags);
  const [sort, setSort] = useState<SearchSort>(initialSort);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<GalleryListItem[]>(
    initialData?.items ?? []
  );
  const [exactGallery, setExactGallery] = useState<GalleryListItem | null>(
    initialData?.exact_gallery ?? null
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
  const initialCountRef = useRef(initialData?.items.length ?? 0);
  const pendingMountParamsRef = useRef<{
    q: string;
    category: string;
    tags: string[];
    sort: SearchSort;
  } | null>(null);
  const runSearchRef = useRef<
    | ((
        qVal: string,
        categoryVal: string,
        tagsVal: readonly string[],
        sortVal: SearchSort,
        options?: { updateHistory?: boolean }
      ) => Promise<void>)
    | null
  >(null);

  const initialCacheKey = buildSearchFeedCacheKey({
    q: initialQuery,
    category: initialCategory,
    tags: initialTags,
    sort: initialSort,
  });
  const initialExpectedUrl = buildSearchPageUrl(
    initialQuery,
    initialCategory,
    initialTags,
    initialSort
  );

  useFeedScrollSnapshot<SearchFeedSnapshot>({
    restoreKey: initialCacheKey,
    expectedUrl: initialExpectedUrl,
    resolveRestoreTarget: () => {
      if (
        typeof window !== "undefined" &&
        window.location.pathname === "/search"
      ) {
        const actual = parseSearchUrl(window.location.search);
        pendingMountParamsRef.current = actual;
        return {
          restoreKey: buildSearchFeedCacheKey(actual),
          expectedUrl: buildSearchPageUrl(
            actual.q,
            actual.category,
            actual.tags,
            actual.sort
          ),
        };
      }
      pendingMountParamsRef.current = null;
      return {
        restoreKey: initialCacheKey,
        expectedUrl: initialExpectedUrl,
      };
    },
    getPersistKey: () => buildSearchFeedCacheKey(committedParamsRef.current),
    getSnapshotState: () =>
      items.length > 0
        ? {
            items,
            offset,
            hasMore,
            total,
            exactGallery,
            matchedTags,
            matchedCategories,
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
      const actual = pendingMountParamsRef.current;
      if (actual) {
        const actualKey = buildSearchKey(
          actual.q,
          actual.category,
          actual.tags,
          actual.sort
        );
        if (actualKey !== lastFetchedKeyRef.current) {
          setQuery(actual.q);
          setCategory(actual.category);
          setTags(actual.tags);
          setSort(actual.sort);
          lastFetchedKeyRef.current = actualKey;
          committedParamsRef.current = {
            q: actual.q,
            category: actual.category,
            tags: [...actual.tags],
            sort: actual.sort,
          };
        }
      }
      setItems(snapshotState.items);
      setOffset(snapshotState.offset);
      setHasMore(Boolean(snapshotState.hasMore));
      setTotal(snapshotState.total);
      setExactGallery(snapshotState.exactGallery ?? null);
      setMatchedTags(snapshotState.matchedTags ?? []);
      setMatchedCategories(snapshotState.matchedCategories ?? []);
      setError(null);
      setLoadMoreError(null);
      return true;
    },
    onRestoreMiss: () => {
      const actual = pendingMountParamsRef.current;
      if (!actual) return;
      const actualKey = buildSearchKey(
        actual.q,
        actual.category,
        actual.tags,
        actual.sort
      );
      if (actualKey === lastFetchedKeyRef.current) return;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      setQuery(actual.q);
      setCategory(actual.category);
      setTags(actual.tags);
      setSort(actual.sort);
      void runSearchRef.current?.(
        actual.q,
        actual.category,
        actual.tags,
        actual.sort,
        { updateHistory: false }
      );
    },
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
      if (getCurrentRelativeUrl() !== canonicalizeRelativeUrl(nextUrl)) {
        window.history.replaceState(null, "", nextUrl);
      }
      window.dispatchEvent(
        new CustomEvent("veil:search-query-sync", { detail: { q: qVal.trim() } })
      );
    },
    []
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(min-width: 768px)");
    const sync = () => setIsDesktopViewport(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const input = searchInputRef.current;
      if (!input || input.offsetParent === null) return;
      const hasOpenOverlay =
        filterSheetOpen ||
        Boolean(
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
  }, [filterSheetOpen]);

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
        deleteFeedScrollSnapshot(
          buildSearchFeedCacheKey(committedParamsRef.current)
        );
        deleteFeedScrollSnapshot(
          buildSearchFeedCacheKey({
            q: qVal,
            category: categoryVal,
            tags: tagsVal,
            sort: sortVal,
          })
        );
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
        setExactGallery(data.exact_gallery ?? null);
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
        setExactGallery(null);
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

  runSearchRef.current = runSearch;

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

  const prevInitialPropsRef = useRef({
    categories,
    initialCategory,
    initialData,
    initialError,
    initialQuery,
    initialSort,
    initialTags,
  });

  useEffect(() => {
    const prev = prevInitialPropsRef.current;
    if (
      prev.categories === categories &&
      prev.initialCategory === initialCategory &&
      prev.initialData === initialData &&
      prev.initialError === initialError &&
      prev.initialQuery === initialQuery &&
      prev.initialSort === initialSort &&
      prev.initialTags === initialTags
    ) {
      return;
    }
    prevInitialPropsRef.current = {
      categories,
      initialCategory,
      initialData,
      initialError,
      initialQuery,
      initialSort,
      initialTags,
    };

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
    setExactGallery(initialData?.exact_gallery ?? null);
    setMatchedTags(initialData?.matched_tags ?? []);
    setMatchedCategories(initialData?.matched_categories ?? []);
    setCategoryList(categories);
    setTotal(initialData?.total ?? 0);
    setOffset(initialData?.next_offset ?? initialData?.items.length ?? 0);
    setHasMore(initialData?.has_next ?? false);
    setError(initialError);
    setLoadMoreError(null);
    initialCountRef.current = initialData?.items.length ?? 0;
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

  useEffect(() => {
    const onHeaderNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail;
      const nextQ = detail?.q ?? "";
      if (debounceRef.current) clearTimeout(debounceRef.current);
      const current = committedParamsRef.current;
      setQuery(nextQ);
      void runSearch(nextQ, current.category, current.tags, current.sort);
    };

    const onHeaderInput = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail;
      setQuery(detail?.q ?? "");
    };

    const onPopState = () => {
      if (window.location.pathname !== "/search") return;
      const { q: nextQ, category: nextCategory, tags: nextTags, sort: nextSort } =
        parseSearchUrl(window.location.search);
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
    window.addEventListener("veil:search-input", onHeaderInput);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("veil:search-navigate", onHeaderNavigate);
      window.removeEventListener("veil:search-input", onHeaderInput);
      window.removeEventListener("popstate", onPopState);
    };
  }, [runSearch]);

  useEffect(() => {
    const key = buildSearchKey(query, category, tags, sort);
    if (key === lastFetchedKeyRef.current) return;
    if (
      parseDirectGalleryJump(query, {
        currentOrigin:
          typeof window !== "undefined" ? window.location.origin : undefined,
      })
    ) {
      return;
    }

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
    if (!el || !hasMore || error || loadMoreError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMore();
      },
      { rootMargin: "800px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [error, hasMore, items.length, loadMore, loadMoreError]);

  const submitCurrentSearch = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSearchFocused(false);
    const trimmed = query.trim();
    const directJump = parseDirectGalleryJump(trimmed, {
      currentOrigin:
        typeof window !== "undefined" ? window.location.origin : undefined,
    });
    if (directJump) {
      notifyBeforeFeedLeave();
      markInAppNavigation();
      router.push(`/gallery/${directJump.galleryId}`);
      return;
    }
    if (trimmed) {
      addTerm(trimmed);
    }
    void runSearch(query, category, tags, sort);
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    submitCurrentSearch();
  };

  const handleSelectHistory = (term: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setSearchFocused(false);
    setQuery(term);
    addTerm(term);
    void runSearch(term, category, tags, sort);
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

  const handleRemoveLastTag = () => {
    const last = tags[tags.length - 1];
    if (last) {
      handleRemoveTag(last);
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
    setSort("relevance");
    void runSearch("", "", [], "relevance");
  };

  const selectedTagKeys = new Set(tags.map(normalizeTagKey));
  const hasFilters = Boolean(
    query.trim() || category.trim() || tags.length > 0 || sort !== "relevance"
  );
  const categoryOptions =
    category && !categoryList.some((item) => item.name === category)
      ? [{ name: category, gallery_count: 0 }, ...categoryList]
      : categoryList;

  const conciseSummaryLabel = (() => {
    if (loading) return "正在搜索...";
    if (query.trim()) return `找到 ${total.toLocaleString()} 套`;
    return `共 ${total.toLocaleString()} 套`;
  })();

  const emptyLabel = (() => {
    const scopeParts: string[] = [];
    if (category.trim()) scopeParts.push(`分类 ${category.trim()}`);
    if (tags.length > 0) {
      scopeParts.push(`标签 ${tags.map((t) => `#${t}`).join(" ")}`);
    }
    const scopeSuffix =
      scopeParts.length > 0 ? `（${scopeParts.join("，")}）` : "";
    if (query.trim()) {
      return `未找到与「${query.trim()}」${scopeSuffix}匹配的图集`;
    }
    if (scopeParts.length > 0) {
      return `${scopeParts.join("，")} 下暂无可展示的图集`;
    }
    return "暂无可展示的图集";
  })();

  const historyOpen = searchFocused && !query.trim() && history.length > 0;
  const historyListbox = useSearchHistoryListbox({
    open: historyOpen,
    items: history,
    onSelect: handleSelectHistory,
    onRemove: removeTerm,
    onClose: () => setSearchFocused(false),
    onOpen: () => {
      if (!query.trim() && history.length > 0) {
        setSearchFocused(true);
      }
    },
  });

  const drawerFilterCount = (category.trim() ? 1 : 0) + tags.length;

  const unselectedPopularTags = popularTags
    .filter((tag) => !selectedTagKeys.has(normalizeTagKey(tag.name)))
    .slice(0, 12);

  const baseSheetCategories = categoryOptions.slice(0, 9);
  const activeExtraCategory =
    category && !baseSheetCategories.some((item) => item.name === category)
      ? categoryOptions.find((item) => item.name === category)
      : undefined;
  const visibleSheetCategories = showAllSheetCategories
    ? categoryOptions
    : activeExtraCategory
      ? [...baseSheetCategories, activeExtraCategory]
      : baseSheetCategories;
  const hiddenCategoryCount =
    categoryOptions.length - visibleSheetCategories.length;

  const renderFilterTriggerButton = (extraClassName: string) => (
    <button
      type="button"
      onClick={() => setFilterSheetOpen(true)}
      aria-label="打开筛选面板"
      aria-expanded={filterSheetOpen}
      className={` shrink-0 items-center gap-1.5 rounded-full text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 ${
        drawerFilterCount > 0
          ? "bg-accent text-accent-foreground"
          : "bg-surface text-foreground hover:bg-surface-hover"
      } ${extraClassName}`}
    >
      <SlidersHorizontal
        className="h-3.5 w-3.5"
        strokeWidth={1.85}
        aria-hidden="true"
      />
      <span>筛选</span>
      {drawerFilterCount > 0 && (
        <span className="tabular-nums">{drawerFilterCount}</span>
      )}
    </button>
  );

  return (
    <div>
      <div className="sticky top-0 z-40 -mx-3 mb-1.5 flex items-center gap-2 border-b border-border/70 bg-header px-3 py-2 pt-[calc(0.5rem+env(safe-area-inset-top))] backdrop-blur-xl sm:-mx-6 sm:px-6 md:static md:mx-auto md:mb-4 md:max-w-xl md:gap-2.5 md:border-b-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
        <form
          onSubmit={handleSubmit}
          role="search"
          className="min-w-0 flex-1"
        >
          <SearchHistoryDropdown
            open={historyOpen}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setSearchFocused(false);
            }}
            anchorClassName="relative flex flex-1 items-center"
            items={history}
            listboxId={historyListbox.listboxId}
            activeIndex={historyListbox.activeIndex}
            onActiveIndexChange={historyListbox.setActiveIndex}
            onSelect={handleSelectHistory}
            onRemove={removeTerm}
            onClearAll={clearAll}
          >
            <Search
              className="pointer-events-none absolute left-3.5 h-4 w-4 text-subtle"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              {...historyListbox.inputAriaProps}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              onKeyDown={historyListbox.handleKeyDown}
              placeholder="搜索模特、厂牌、期号…"
              aria-label="搜索图集关键词"
              aria-keyshortcuts="/ Control+K Meta+K"
              className="h-10 w-full rounded-full bg-surface pl-10 pr-10 text-sm text-foreground placeholder:text-[14px] placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover md:placeholder:text-sm"
            />
            {query ? (
              <button
                type="button"
                onClick={handleClear}
                aria-label="清空搜索"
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
          </SearchHistoryDropdown>
        </form>

        {renderFilterTriggerButton("inline-flex h-10 px-3.5")}
      </div>

      <div className="mb-3.5 flex items-center justify-between gap-2 border-b border-border/70">
        <div
          role="tablist"
          aria-label="排序方式"
          className="flex shrink-0 items-center gap-4 text-[13px] sm:gap-5"
        >
          {SORT_OPTIONS.map((option) => {
            const active = sort === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSortChange(option.value)}
                className={`relative shrink-0 whitespace-nowrap py-2 transition-colors duration-150 ease-[var(--ease-out)] md:py-1.5 ${
                  active
                    ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-2 pr-1 md:py-1 md:pr-0">
          {!error && (
            <p className="whitespace-nowrap text-xs tabular-nums text-subtle">
              {conciseSummaryLabel}
            </p>
          )}
          {drawerFilterCount === 0 && hasFilters && (
            <button
              type="button"
              onClick={handleClearAll}
              className="shrink-0 whitespace-nowrap rounded-full bg-surface px-2.5 py-1 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
            >
              清空筛选
            </button>
          )}
        </div>
      </div>

      {drawerFilterCount > 0 && (
        <div className="-mt-1 mb-3.5 flex items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {category && (
            <button
              type="button"
              onClick={() => handleCategoryChange("")}
              aria-label={`移除分类 ${category}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground transition-opacity duration-150 hover:opacity-90 active:scale-95"
            >
              <span>分类 {category}</span>
              <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </button>
          )}
          {tags.map((tag) => (
            <button
              key={`chip-${tag}`}
              type="button"
              onClick={() => handleRemoveTag(tag)}
              aria-label={`移除标签 ${tag}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground transition-opacity duration-150 hover:opacity-90 active:scale-95"
            >
              <span>#{tag}</span>
              <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
            </button>
          ))}
          <button
            type="button"
            onClick={handleClearAll}
            className="inline-flex shrink-0 items-center rounded-full bg-surface px-2.5 py-1 text-xs text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground"
          >
            清空筛选
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-status-warning/30 bg-status-warning/10 px-4 py-4 text-center text-sm text-status-warning"
        >
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void runSearch(query, category, tags, sort)}
            className="mt-2 text-xs text-foreground underline underline-offset-4"
          >
            重试搜索
          </button>
        </div>
      )}

      <ModalDialog
        open={filterSheetOpen}
        onOpenChange={setFilterSheetOpen}
        placement={isDesktopViewport ? "center" : "bottom"}
        contentClassName={
          isDesktopViewport ? "max-w-lg! bg-surface! p-5!" : ""
        }
        title="筛选图集"
        closeLabel="关闭筛选面板"
      >
        <div className="mt-4 space-y-5">
          <section aria-label="分类筛选">
            <h3 className="mb-2 text-xs font-medium text-muted">分类</h3>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => handleCategoryChange("")}
                aria-pressed={!category}
                className={`rounded-full px-3 py-1.5 text-xs transition-colors duration-150 ${
                  !category
                    ? "bg-accent font-medium text-accent-foreground"
                    : "bg-background text-muted hover:bg-surface-hover hover:text-foreground"
                }`}
              >
                全部分类
              </button>
              {visibleSheetCategories.map((cat) => {
                const active = category === cat.name;
                return (
                  <button
                    key={cat.name}
                    type="button"
                    onClick={() =>
                      handleCategoryChange(active ? "" : cat.name)
                    }
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors duration-150 ${
                      active
                        ? "bg-accent font-medium text-accent-foreground"
                        : "bg-background text-muted hover:bg-surface-hover hover:text-foreground"
                    }`}
                  >
                    <span>{cat.name}</span>
                    {cat.gallery_count > 0 && (
                      <span
                        className={`tabular-nums text-[11px] ${
                          active ? "text-accent-foreground/70" : "text-subtle"
                        }`}
                      >
                        {cat.gallery_count}
                      </span>
                    )}
                  </button>
                );
              })}
              {hiddenCategoryCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllSheetCategories(true)}
                  className="rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
                >
                  更多分类 +{hiddenCategoryCount}
                </button>
              )}
              {showAllSheetCategories && categoryOptions.length > 9 && (
                <button
                  type="button"
                  onClick={() => setShowAllSheetCategories(false)}
                  className="rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
                >
                  收起
                </button>
              )}
            </div>
          </section>

          <section aria-label="标签筛选">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-medium text-muted">标签</h3>
              <Link
                href="/tags"
                onClick={(e) => {
                  if (
                    e.metaKey ||
                    e.ctrlKey ||
                    e.shiftKey ||
                    e.altKey ||
                    e.button !== 0
                  ) {
                    return;
                  }
                  setFilterSheetOpen(false);
                  markInAppNavigation();
                }}
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full px-2 py-1 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-background hover:text-foreground"
              >
                <span>全部标签</span>
                <ChevronRight
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
            </div>

            <TagAutocompleteInput
              selectedTags={tags}
              popularTags={popularTags}
              onSelectTag={handleAddTag}
              onRemoveLastTag={handleRemoveLastTag}
              onSubmitSearch={() => setFilterSheetOpen(false)}
              portal={false}
              className="w-full"
              inputClassName="w-full! h-10! bg-background!"
            />

            {tags.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <button
                    key={`sheet-selected-${tag}`}
                    type="button"
                    onClick={() => handleRemoveTag(tag)}
                    aria-label={`移除标签 ${tag}`}
                    className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground"
                  >
                    <span>#{tag}</span>
                    <X className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}

            {unselectedPopularTags.length > 0 && (
              <div className="mt-3">
                <p className="mb-1.5 text-[11px] text-subtle">热门标签</p>
                <div className="flex flex-wrap gap-1.5">
                  {unselectedPopularTags.map((tag) => (
                    <button
                      key={`sheet-rec-${tag.id}`}
                      type="button"
                      onClick={() => handleAddTag(tag.name)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
                    >
                      <span>#{tag.name}</span>
                      <span className="tabular-nums text-[11px] text-subtle">
                        {tag.gallery_count}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <div className="flex items-center gap-2.5 border-t border-border pt-3.5">
            <button
              type="button"
              disabled={!hasFilters}
              onClick={handleClearAll}
              className="h-10 rounded-full border border-border px-4 text-xs font-medium text-muted transition-colors hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              清空筛选
            </button>
            <button
              type="button"
              onClick={() => setFilterSheetOpen(false)}
              className="h-10 flex-1 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity hover:opacity-90 active:scale-[0.98]"
            >
              查看 {total.toLocaleString()} 套图集
            </button>
          </div>
        </div>
      </ModalDialog>

      {!error && exactGallery && query.trim() && (() => {
        const parsed = parseGalleryTitle(
          exactGallery.title,
          exactGallery.series_number
        );
        const pageCount =
          exactGallery.uploaded_images && exactGallery.uploaded_images > 0
            ? exactGallery.uploaded_images
            : exactGallery.image_count;
        return (
          <section
            aria-label="图集直达"
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="shrink-0 font-mono text-xs tabular-nums text-subtle">
                #{exactGallery.id}
              </span>
              <span className="min-w-0 truncate text-sm font-medium text-foreground">
                {parsed.primaryTitle}
              </span>
              {exactGallery.category && (
                <span className="hidden shrink-0 text-xs text-muted sm:inline">
                  {exactGallery.category}
                </span>
              )}
              {pageCount > 0 && (
                <span className="shrink-0 font-mono text-xs tabular-nums text-subtle">
                  {pageCount}P
                </span>
              )}
            </div>
            <Link
              href={`/gallery/${exactGallery.id}`}
              onClick={(e) => {
                if (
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
              className="inline-flex shrink-0 items-center rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
            >
              查看图集
            </Link>
          </section>
        );
      })()}

      {!error && items.length > 0 && <MasonryGrid items={items} />}

      {!error && !loading && items.length === 0 && (
        <div className="rounded-xl border border-border bg-surface px-6 py-16 text-center">
          <p className="text-sm text-muted">{emptyLabel}</p>
          {hasFilters && (
            <button
              type="button"
              onClick={handleClearAll}
              className="mt-4 inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
            >
              清空筛选查看全部图集
            </button>
          )}
        </div>
      )}

      <div
        ref={sentinelRef}
        className="flex min-h-20 items-center justify-center py-6"
      >
        {(loading || loadingMore) && (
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

      {!error && loadMoreError && items.length > 0 && (
        <div
          role="alert"
          className="mb-6 rounded-xl border border-status-warning/30 bg-status-warning/10 px-4 py-3 text-center text-sm text-status-warning"
        >
          <p>{loadMoreError}</p>
          <button
            type="button"
            onClick={() => void loadMore(true)}
            className="mt-2 text-xs text-foreground underline underline-offset-4"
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
        <p className="pb-6 text-center text-xs tabular-nums text-subtle">
          已加载全部 {items.length} 套图集
        </p>
      )}
    </div>
  );
}
