"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { Bookmark } from "lucide-react";
import HomeCategoryPicker, {
  type CategoryPickerMode,
} from "./HomeCategoryPicker";
import InfiniteGalleries from "./InfiniteGalleries";
import MasonryGrid, { MASONRY_GRID_CLASS_BY_DENSITY } from "./MasonryGrid";
import { useAuth } from "./AuthProvider";
import { useInteractions } from "./InteractionsProvider";
import {
  INTERACTION_CHANGE_EVENT,
  type InteractionChangeEventDetail,
} from "@/lib/account-types";
import {
  buildDiscoverFeedCacheKey,
  deleteFeedScrollSnapshot,
  isPopRestorePendingForUrl,
  readFeedScrollSnapshot,
} from "@/lib/feed-scroll-cache";
import { useMeCollection } from "@/lib/use-me-collection";
import type {
  CategoryItem,
  FeaturedTag,
  GalleryListItem,
  Paginated,
} from "@/lib/types";
import { describeUpstreamError } from "@/lib/upstream-error-messages";

const INITIAL_VISIBLE_CATEGORIES = 8;
const CATEGORY_SWITCH_DEBOUNCE_MS = 150;

type FeedPage = Paginated<GalleryListItem> & {
  next_offset?: number;
  source?: "index" | "upstream";
};

interface Props {
  initialPage: FeedPage | null;
  initialError: string | null;
  categories: CategoryItem[];
  featuredTags: FeaturedTag[];
  initialCategory?: string | null;
  initialTab?: "feed" | "saved";
}

const SKELETON_ASPECT_RATIOS = [
  "3 / 4",
  "4 / 5",
  "2 / 3",
  "3 / 4",
  "4 / 5",
  "2 / 3",
  "3 / 4",
  "4 / 5",
  "3 / 4",
  "2 / 3",
] as const;

function MasonryLoadingSkeleton() {
  return (
    <div
      role="status"
      aria-label="正在加载图集"
      className={`${MASONRY_GRID_CLASS_BY_DENSITY.default} gap-y-3.5 sm:gap-y-5`}
    >
      {SKELETON_ASPECT_RATIOS.map((ratio, idx) => (
        <div
          key={idx}
          style={{ aspectRatio: ratio }}
          className="w-full animate-pulse rounded-xl bg-placeholder"
        />
      ))}
    </div>
  );
}

export default function HomeFeed({
  initialPage,
  initialError,
  categories,
  featuredTags,
  initialCategory = null,
  initialTab = "feed",
}: Props) {
  const [activeTab, setActiveTab] = useState<"feed" | "saved">(initialTab);
  const [activeCategory, setActiveCategory] = useState<string | null>(
    initialCategory
  );
  const [categoryPickerMode, setCategoryPickerMode] =
    useState<CategoryPickerMode>("closed");
  const [displayedFeed, setDisplayedFeed] = useState<{
    category: string | null;
    page: FeedPage;
  } | null>(
    initialPage ? { category: initialCategory, page: initialPage } : null
  );
  const [loadingCategory, setLoadingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(
    initialCategory ? initialError : null
  );
  const [latestPage, setLatestPage] = useState<FeedPage | null>(
    initialCategory ? null : initialPage
  );
  const [retryError, setRetryError] = useState<string | null>(
    initialCategory ? null : initialError
  );
  const [isTransitionPending, startTransition] = useTransition();
  const abortRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { authenticated, loading: authLoading, user, openAuthModal } = useAuth();
  const { seedBookmarkedIds } = useInteractions();
  const activeUserId = authenticated && user ? user.id : null;

  const cancelPendingSwitch = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const savedCollection = useMeCollection({
    kind: "bookmarks",
    active: activeTab === "saved",
    userId: activeUserId,
    onPageData: (data) => {
      seedBookmarkedIds(data.items.map((item) => item.id));
    },
  });
  const {
    itemsRef: savedItemsRef,
    removeItem: removeSavedItem,
    reload: reloadSaved,
  } = savedCollection;

  const loadFeedRef = useRef<((category: string | null) => Promise<void>) | null>(
    null
  );

  useEffect(() => {
    cancelPendingSwitch();
    setLoadingCategory(false);
    setCategoryPickerMode("closed");

    if (typeof window !== "undefined" && window.location.pathname === "/") {
      const params = new URLSearchParams(window.location.search);
      const urlTab: "feed" | "saved" =
        params.get("tab") === "saved" ? "saved" : "feed";
      const urlCategory = params.get("category")?.trim() || null;

      if (urlTab !== initialTab || urlCategory !== initialCategory) {
        if (!initialCategory && initialPage) {
          setLatestPage(initialPage);
        }
        if (urlTab === "saved") {
          setActiveTab("saved");
          setActiveCategory(null);
          return;
        }
        setActiveTab("feed");
        setActiveCategory(urlCategory);
        setCategoryError(null);
        setRetryError(null);

        const urlExpected = urlCategory
          ? `/?category=${encodeURIComponent(urlCategory)}`
          : "/";
        const snapshot = isPopRestorePendingForUrl(urlExpected)
          ? readFeedScrollSnapshot<{
              items: GalleryListItem[];
              offset: number;
              source: "index" | "upstream";
              hasMore: boolean;
            }>(buildDiscoverFeedCacheKey(urlCategory))
          : null;

        if (snapshot && Array.isArray(snapshot.state?.items) && snapshot.state.items.length > 0) {
          setDisplayedFeed({
            category: urlCategory,
            page: {
              items: snapshot.state.items,
              total: snapshot.state.items.length,
              limit: 24,
              offset: 0,
              next_offset: snapshot.state.offset,
              has_next: Boolean(snapshot.state.hasMore),
              source: snapshot.state.source ?? "index",
            },
          });
          return;
        }

        if (urlCategory === null && initialCategory === null && initialPage) {
          setDisplayedFeed({ category: null, page: initialPage });
          return;
        }

        setDisplayedFeed(null);
        void loadFeedRef.current?.(urlCategory);
        return;
      }
    }

    setActiveTab(initialTab);
    setActiveCategory(initialCategory);
    setDisplayedFeed(
      initialPage ? { category: initialCategory, page: initialPage } : null
    );
    if (initialCategory) {
      setCategoryError(initialError);
    } else {
      setLatestPage(initialPage);
      setRetryError(initialError);
      setCategoryError(null);
    }
  }, [
    cancelPendingSwitch,
    initialTab,
    initialCategory,
    initialPage,
    initialError,
  ]);

  useEffect(() => {
    return () => {
      cancelPendingSwitch();
    };
  }, [cancelPendingSwitch]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onInteractionChange = (event: Event) => {
      const detail = (event as CustomEvent<InteractionChangeEventDetail>)
        .detail;
      if (!detail || typeof detail.galleryId !== "number") return;

      if (detail.bookmarked === false) {
        removeSavedItem(detail.galleryId);
      } else if (
        detail.bookmarked === true &&
        activeTab === "saved" &&
        authenticated &&
        !savedItemsRef.current.some((item) => item.id === detail.galleryId)
      ) {
        void reloadSaved();
      }
    };
    window.addEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    return () => {
      window.removeEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    };
  }, [activeTab, authenticated, reloadSaved, removeSavedItem, savedItemsRef]);

  const loadFeed = useCallback(
    async (category: string | null) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      if (category === null) {
        setRetryError(null);
      } else {
        setCategoryError(null);
      }
      setLoadingCategory(true);

      try {
        const params = new URLSearchParams({ limit: "24", offset: "0" });
        if (category) params.set("category", category);
        const response = await fetch(`/api/galleries?${params.toString()}`, {
          signal: controller.signal,
        });
        const data = (await response.json()) as FeedPage & { error?: string };
        if (!response.ok) {
          throw new Error(data.error || "图集加载失败");
        }
        if (controller.signal.aborted) return;
        startTransition(() => {
          if (category === null) {
            setLatestPage(data);
            setRetryError(null);
          } else {
            setCategoryError(null);
          }
          setDisplayedFeed({ category, page: data });
          setLoadingCategory(false);
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const msg = error instanceof Error ? error.message : "图集加载失败";
        const friendly = describeUpstreamError(
          msg,
          "当前访问较繁忙，请稍后再试"
        );
        setDisplayedFeed((prev) =>
          prev && prev.category === category ? prev : null
        );
        if (category === null) {
          setRetryError(friendly);
        } else {
          setCategoryError(friendly);
        }
        setLoadingCategory(false);
      }
    },
    [startTransition]
  );

  loadFeedRef.current = loadFeed;

  const scheduleLoadFeed = useCallback(
    (category: string | null) => {
      cancelPendingSwitch();
      if (category === null) {
        setRetryError(null);
      } else {
        setCategoryError(null);
      }
      setLoadingCategory(true);
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void loadFeed(category);
      }, CATEGORY_SWITCH_DEBOUNCE_MS);
    },
    [cancelPendingSwitch, loadFeed]
  );

  const syncUrl = useCallback((nextPath: string) => {
    if (typeof window === "undefined") return;
    if (window.location.pathname + window.location.search === nextPath) return;
    window.history.pushState(null, "", nextPath);
  }, []);

  const selectLatest = () => {
    cancelPendingSwitch();
    deleteFeedScrollSnapshot(buildDiscoverFeedCacheKey(activeCategory));
    deleteFeedScrollSnapshot(buildDiscoverFeedCacheKey(null));
    setCategoryPickerMode("closed");
    syncUrl("/");
    if (latestPage) {
      startTransition(() => {
        setLoadingCategory(false);
        setActiveTab("feed");
        setActiveCategory(null);
        setCategoryError(null);
        setRetryError(null);
        setDisplayedFeed({ category: null, page: latestPage });
      });
      return;
    }
    setActiveTab("feed");
    setActiveCategory(null);
    setCategoryError(null);
    scheduleLoadFeed(null);
  };

  const selectCategory = (name: string) => {
    setCategoryPickerMode("closed");
    if (
      activeTab === "feed" &&
      activeCategory === name &&
      !categoryError &&
      displayedFeed?.category === name
    ) {
      return;
    }
    deleteFeedScrollSnapshot(buildDiscoverFeedCacheKey(activeCategory));
    deleteFeedScrollSnapshot(buildDiscoverFeedCacheKey(name));
    setActiveTab("feed");
    setActiveCategory(name);
    syncUrl(`/?category=${encodeURIComponent(name)}`);
    scheduleLoadFeed(name);
  };

  const selectSaved = () => {
    cancelPendingSwitch();
    setLoadingCategory(false);
    setActiveTab("saved");
    setCategoryPickerMode("closed");
    syncUrl("/?tab=saved");
  };

  useEffect(() => {
    const handlePopState = () => {
      if (typeof window === "undefined" || window.location.pathname !== "/") {
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const nextTab = params.get("tab") === "saved" ? "saved" : "feed";
      const nextCategory = params.get("category")?.trim() || null;
      cancelPendingSwitch();
      setCategoryPickerMode("closed");

      if (nextTab === "saved") {
        setLoadingCategory(false);
        setActiveTab("saved");
        return;
      }

      if (nextCategory) {
        setActiveTab("feed");
        setActiveCategory(nextCategory);
        void loadFeed(nextCategory);
        return;
      }

      if (latestPage) {
        startTransition(() => {
          setLoadingCategory(false);
          setActiveTab("feed");
          setActiveCategory(null);
          setCategoryError(null);
          setRetryError(null);
          setDisplayedFeed({ category: null, page: latestPage });
        });
        return;
      }

      setActiveTab("feed");
      setActiveCategory(null);
      setCategoryError(null);
      void loadFeed(null);
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [cancelPendingSwitch, loadFeed, latestPage, startTransition]);

  const hasMoreCategories = categories.length > INITIAL_VISIBLE_CATEGORIES;
  const baseCategories = categories.slice(0, INITIAL_VISIBLE_CATEGORIES);
  const activeExtraCategory =
    activeCategory && !baseCategories.some((cat) => cat.name === activeCategory)
      ? categories.find((cat) => cat.name === activeCategory)
      : undefined;
  const visibleCategories = activeExtraCategory
    ? [...baseCategories, activeExtraCategory]
    : baseCategories;
  const visibleTags = featuredTags.slice(0, 4);

  const currentError = activeCategory ? categoryError : retryError;
  const activeMatchedPage =
    displayedFeed && displayedFeed.category === activeCategory
      ? displayedFeed.page
      : null;
  const isPendingSwitch = loadingCategory || isTransitionPending;

  const renderSavedTab = () => {
    if (!authenticated && authLoading) {
      return <MasonryLoadingSkeleton />;
    }
    if (!authenticated) {
      return (
        <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-20 text-center">
          <Bookmark
            className="mb-3 h-5 w-5 text-subtle"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <p className="text-sm text-foreground">登录后查看收藏的图集</p>
          <p className="mt-1 text-xs text-subtle">
            登录或注册后即可在各设备间同步你收藏的图集
          </p>
          <div className="mt-5 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => openAuthModal("login")}
              className="rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
            >
              登录
            </button>
            <button
              type="button"
              onClick={selectLatest}
              className="rounded-full bg-background px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
            >
              回到最新图流
            </button>
          </div>
        </div>
      );
    }
    if (savedCollection.loading) {
      return <MasonryLoadingSkeleton />;
    }
    if (savedCollection.error && savedCollection.items.length === 0) {
      return (
        <div
          role="alert"
          className="rounded-xl border border-border bg-surface px-4 py-16 text-center"
        >
          <p className="text-sm text-muted">{savedCollection.error}</p>
          <button
            type="button"
            onClick={() => void savedCollection.reload()}
            className="mt-4 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
          >
            重试
          </button>
        </div>
      );
    }
    if (savedCollection.items.length > 0) {
      return (
        <div>
          <MasonryGrid items={savedCollection.items} />
          <div
            ref={savedCollection.sentinelRef}
            className="flex min-h-24 items-center justify-center py-6"
          >
            {savedCollection.loadingMore && (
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
          {savedCollection.loadMoreError && (
            <div
              role="alert"
              className="py-4 text-center text-sm text-status-danger"
            >
              {savedCollection.loadMoreError}
              <button
                type="button"
                onClick={() => void savedCollection.loadMore()}
                className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
              >
                重试
              </button>
            </div>
          )}
          {!savedCollection.loadingMore && !savedCollection.hasMore && (
            <p className="py-6 text-center text-xs tabular-nums text-subtle">
              已加载全部 {savedCollection.items.length} 套收藏图集
            </p>
          )}
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-20 text-center">
        <Bookmark
          className="mb-3 h-5 w-5 text-subtle"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <p className="text-sm text-foreground">还没有收藏图集</p>
        <p className="mt-1 text-xs text-subtle">
          浏览时点击任意封面右上角的书签按钮即可加入收藏
        </p>
        <button
          type="button"
          onClick={selectLatest}
          className="mt-5 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
        >
          回到最新图流
        </button>
      </div>
    );
  };

  const renderFeedTab = () => {
    if (!loadingCategory && currentError && !activeMatchedPage) {
      return (
        <div
          role="alert"
          className="rounded-xl border border-border bg-surface px-4 py-16 text-center"
        >
          <p className="text-sm text-muted">{currentError}</p>
          <button
            type="button"
            onClick={() => void loadFeed(activeCategory)}
            className="mt-4 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
          >
            重新加载
          </button>
        </div>
      );
    }
    if (
      displayedFeed &&
      displayedFeed.page.items.length > 0 &&
      (displayedFeed.category === activeCategory || isPendingSwitch)
    ) {
      return (
        <div
          aria-busy={isPendingSwitch ? "true" : undefined}
          className={`transition-opacity duration-150 ease-[var(--ease-out)] ${
            isPendingSwitch ? "opacity-60" : "opacity-100"
          }`}
        >
          <InfiniteGalleries
            key={displayedFeed.category || "__latest__"}
            initial={displayedFeed.page}
            category={displayedFeed.category || undefined}
            pageSize={24}
          />
        </div>
      );
    }
    if (loadingCategory) {
      return <MasonryLoadingSkeleton />;
    }
    return (
      <div className="rounded-xl border border-border bg-surface px-4 py-16 text-center">
        <p className="text-sm text-subtle">
          {activeCategory
            ? `分类「${activeCategory}」暂无可展示图集`
            : "暂无可展示图集"}
        </p>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-0 sm:px-6 md:pt-4">
      <h1 className="sr-only">发现写真图集</h1>
      <div className="sticky top-0 z-40 -mx-3 mb-3 flex items-center justify-between gap-4 border-b border-border/70 bg-header px-3 pb-1 pt-[calc(0.25rem+env(safe-area-inset-top))] backdrop-blur-xl sm:-mx-6 sm:px-6 md:static md:mx-0 md:mb-4 md:bg-transparent md:px-0 md:pt-0 md:backdrop-blur-none">
        <div className="flex min-w-0 flex-1 items-center gap-4 sm:gap-5">
          <nav
            aria-label="浏览频道"
            className="flex min-w-0 items-center gap-4 overflow-x-auto whitespace-nowrap text-[13px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-5"
          >
            <button
              type="button"
              aria-pressed={activeTab === "feed" && activeCategory === null}
              onClick={selectLatest}
              className={`relative py-2 transition-colors duration-150 ease-[var(--ease-out)] ${
                activeTab === "feed" && activeCategory === null
                  ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              最新
            </button>

            {authenticated && (
              <button
                type="button"
                aria-pressed={activeTab === "saved"}
                onClick={selectSaved}
                className={`relative inline-flex items-center gap-1.5 py-2 transition-colors duration-150 ease-[var(--ease-out)] ${
                  activeTab === "saved"
                    ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                <span>已收藏</span>
              </button>
            )}

            {visibleCategories.map((cat) => {
              const active = activeTab === "feed" && activeCategory === cat.name;
              return (
                <button
                  key={cat.name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectCategory(cat.name)}
                  className={`relative py-2 transition-colors duration-150 ease-[var(--ease-out)] ${
                    active
                      ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {cat.name}
                </button>
              );
            })}
          </nav>

          {hasMoreCategories && (
            <HomeCategoryPicker
              categories={categories}
              activeCategory={activeCategory}
              isFeedTab={activeTab === "feed"}
              mode={categoryPickerMode}
              onModeChange={setCategoryPickerMode}
              onSelectCategory={selectCategory}
              onSelectLatest={selectLatest}
            />
          )}
        </div>

        {visibleTags.length > 0 && (
          <div className="hidden shrink-0 items-center gap-3 text-xs text-subtle lg:flex">
            {visibleTags.map((tag) => (
              <Link
                key={tag.id}
                href={`/search?tag=${encodeURIComponent(tag.name)}`}
                className="transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground"
              >
                #{tag.name}
              </Link>
            ))}
          </div>
        )}
      </div>

      {activeTab === "saved" ? renderSavedTab() : renderFeedTab()}
    </div>
  );
}
