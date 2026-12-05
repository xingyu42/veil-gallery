"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bookmark, ChevronDown } from "lucide-react";
import InfiniteGalleries from "./InfiniteGalleries";
import MasonryGrid from "./MasonryGrid";
import { useAuth } from "./AuthProvider";
import { useInteractions } from "./InteractionsProvider";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  INTERACTION_CHANGE_EVENT,
  type InteractionChangeEventDetail,
  type MeBookmarksResponse,
} from "@/lib/account-types";
import { safeAccountErrorCopy } from "@/lib/interactions-client";
import type {
  CategoryItem,
  FeaturedTag,
  GalleryListItem,
  Paginated,
} from "@/lib/types";
import { describeUpstreamError } from "@/lib/upstream-error-messages";

const INITIAL_VISIBLE_CATEGORIES = 8;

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

function MasonryLoadingSkeleton() {
  const heights = [320, 240, 360, 280, 300, 260, 340, 290, 310, 250];
  return (
    <div
      role="status"
      aria-label="正在加载图集"
      className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 lg:grid-cols-4 lg:gap-4 xl:grid-cols-5"
    >
      {heights.map((h, idx) => (
        <div
          key={idx}
          style={{ height: `${h}px` }}
          className="animate-pulse rounded-xl bg-placeholder"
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
  const [categoriesExpanded, setCategoriesExpanded] = useState(false);
  const [categoryPage, setCategoryPage] = useState<FeedPage | null>(
    initialCategory ? initialPage : null
  );
  const [loadingCategory, setLoadingCategory] = useState(false);
  const [categoryError, setCategoryError] = useState<string | null>(
    initialCategory ? initialError : null
  );
  const [retryPage, setRetryPage] = useState<FeedPage | null>(
    initialCategory ? null : initialPage
  );
  const [retryError, setRetryError] = useState<string | null>(
    initialCategory ? null : initialError
  );
  const abortRef = useRef<AbortController | null>(null);
  const { authenticated, loading: authLoading, user, openAuthModal } = useAuth();
  const { seedBookmarkedIds } = useInteractions();
  const activeUserId = authenticated && user ? user.id : null;

  const [savedItems, setSavedItems] = useState<GalleryListItem[]>([]);
  const [savedHasMore, setSavedHasMore] = useState(false);
  const [savedLoading, setSavedLoading] = useState(false);
  const [savedLoadingMore, setSavedLoadingMore] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [savedLoadMoreError, setSavedLoadMoreError] = useState<string | null>(
    null
  );
  const savedAbortRef = useRef<AbortController | null>(null);
  const savedOffsetRef = useRef(0);
  const savedHasMoreRef = useRef(false);
  const savedLoadingMoreRef = useRef(false);
  const savedSentinelRef = useRef<HTMLDivElement>(null);
  const savedEpochRef = useRef(0);
  const savedItemsRef = useRef<GalleryListItem[]>(savedItems);
  savedItemsRef.current = savedItems;

  useEffect(() => {
    abortRef.current?.abort();
    setLoadingCategory(false);
    setCategoriesExpanded(false);
    setActiveTab(initialTab);
    setActiveCategory(initialCategory);
    if (initialCategory) {
      setCategoryPage(initialPage);
      setCategoryError(initialError);
    } else {
      setRetryPage(initialPage);
      setRetryError(initialError);
      setCategoryPage(null);
      setCategoryError(null);
    }
  }, [initialTab, initialCategory, initialPage, initialError]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      savedAbortRef.current?.abort();
    };
  }, []);

  const loadSavedBookmarks = useCallback(
    async (reset: boolean) => {
      if (activeUserId === null) return;
      if (!reset && (savedLoadingMoreRef.current || !savedHasMoreRef.current)) {
        return;
      }

      if (reset) {
        savedAbortRef.current?.abort();
        savedEpochRef.current += 1;
        savedLoadingMoreRef.current = false;
        setSavedLoading(true);
        setSavedLoadingMore(false);
        setSavedError(null);
        setSavedLoadMoreError(null);
      } else {
        savedLoadingMoreRef.current = true;
        setSavedLoadingMore(true);
        setSavedLoadMoreError(null);
      }

      const epoch = savedEpochRef.current;
      const reqOffset = reset ? 0 : savedOffsetRef.current;
      const controller = new AbortController();
      savedAbortRef.current = controller;

      try {
        const res = await fetch(
          `/api/me/bookmarks?limit=24&offset=${reqOffset}`,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }
        );

        let data: Partial<MeBookmarksResponse> & { error?: string } = {};
        try {
          data = (await res.json()) as Partial<MeBookmarksResponse> & {
            error?: string;
          };
        } catch {
          data = {};
        }

        if (epoch !== savedEpochRef.current) return;

        if (!res.ok) {
          const message = safeAccountErrorCopy(data.error);
          if (reset) {
            setSavedError(message);
          } else {
            setSavedLoadMoreError(message);
          }
          return;
        }

        const nextItems = Array.isArray(data.items) ? data.items : [];
        seedBookmarkedIds(nextItems.map((item) => item.id));

        if (reset) {
          setSavedItems(nextItems);
          savedOffsetRef.current = data.next_offset ?? nextItems.length;
        } else {
          setSavedItems((prev) => {
            const seen = new Set(prev.map((item) => item.id));
            return [
              ...prev,
              ...nextItems.filter((item) => !seen.has(item.id)),
            ];
          });
          savedOffsetRef.current =
            data.next_offset ?? reqOffset + nextItems.length;
        }
        const nextHasMore = Boolean(data.has_next);
        savedHasMoreRef.current = nextHasMore;
        setSavedHasMore(nextHasMore);
      } catch {
        if (controller.signal.aborted || epoch !== savedEpochRef.current) {
          return;
        }
        if (reset) {
          setSavedError(ACCOUNT_UNAVAILABLE_MESSAGE);
        } else {
          setSavedLoadMoreError(ACCOUNT_UNAVAILABLE_MESSAGE);
        }
      } finally {
        if (epoch === savedEpochRef.current) {
          if (reset) {
            setSavedLoading(false);
          } else {
            setSavedLoadingMore(false);
            savedLoadingMoreRef.current = false;
          }
        }
      }
    },
    [activeUserId, seedBookmarkedIds]
  );

  useEffect(() => {
    if (activeUserId === null) {
      savedAbortRef.current?.abort();
      savedEpochRef.current += 1;
      savedLoadingMoreRef.current = false;
      savedOffsetRef.current = 0;
      savedHasMoreRef.current = false;
      setSavedItems([]);
      setSavedHasMore(false);
      setSavedLoading(false);
      setSavedLoadingMore(false);
      setSavedError(null);
      setSavedLoadMoreError(null);
      return;
    }

    if (activeTab === "saved") {
      void loadSavedBookmarks(true);
    }
  }, [activeTab, activeUserId, loadSavedBookmarks]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onInteractionChange = (event: Event) => {
      const detail = (event as CustomEvent<InteractionChangeEventDetail>)
        .detail;
      if (!detail || typeof detail.galleryId !== "number") return;

      if (detail.bookmarked === false) {
        setSavedItems((prev) => {
          const next = prev.filter((item) => item.id !== detail.galleryId);
          if (next.length !== prev.length) {
            savedOffsetRef.current = Math.max(0, savedOffsetRef.current - 1);
          }
          return next;
        });
      } else if (
        detail.bookmarked === true &&
        activeTab === "saved" &&
        authenticated &&
        !savedItemsRef.current.some((item) => item.id === detail.galleryId)
      ) {
        void loadSavedBookmarks(true);
      }
    };
    window.addEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    return () => {
      window.removeEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    };
  }, [activeTab, authenticated, loadSavedBookmarks]);

  useEffect(() => {
    const el = savedSentinelRef.current;
    if (
      !el ||
      activeTab !== "saved" ||
      !authenticated ||
      !savedHasMore ||
      savedLoading ||
      savedError ||
      savedLoadMoreError
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadSavedBookmarks(false);
        }
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    activeTab,
    authenticated,
    loadSavedBookmarks,
    savedError,
    savedHasMore,
    savedItems.length,
    savedLoadMoreError,
    savedLoading,
  ]);

  useEffect(() => {
    if (!categoriesExpanded) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCategoriesExpanded(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [categoriesExpanded]);

  const loadFeed = useCallback(async (category: string | null) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (category === null) {
      setCategoryError(null);
      setLoadingCategory(true);
    } else {
      setCategoryError(null);
      setLoadingCategory(true);
    }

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
      if (category === null) {
        setRetryPage(data);
        setRetryError(null);
      } else {
        setCategoryPage(data);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const msg = error instanceof Error ? error.message : "图集加载失败";
      const friendly = describeUpstreamError(msg, "当前访问较繁忙，请稍后再试");
      if (category === null) {
        setRetryError(friendly);
      } else {
        setCategoryError(friendly);
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoadingCategory(false);
      }
    }
  }, []);

  const syncUrl = useCallback((nextPath: string) => {
    if (typeof window === "undefined") return;
    if (window.location.pathname + window.location.search === nextPath) return;
    window.history.pushState(null, "", nextPath);
  }, []);

  const selectLatest = () => {
    abortRef.current?.abort();
    setLoadingCategory(false);
    setActiveTab("feed");
    setActiveCategory(null);
    setCategoriesExpanded(false);
    setCategoryError(null);
    syncUrl("/");
    if (!retryPage) {
      void loadFeed(null);
    }
  };

  const selectCategory = (name: string) => {
    setActiveTab("feed");
    setActiveCategory(name);
    setCategoriesExpanded(false);
    setCategoryPage(null);
    syncUrl(`/?category=${encodeURIComponent(name)}`);
    void loadFeed(name);
  };

  const selectSaved = () => {
    abortRef.current?.abort();
    setLoadingCategory(false);
    setActiveTab("saved");
    setCategoriesExpanded(false);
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
      setCategoriesExpanded(false);

      if (nextTab === "saved") {
        abortRef.current?.abort();
        setLoadingCategory(false);
        setActiveTab("saved");
        return;
      }

      if (nextCategory) {
        setActiveTab("feed");
        setActiveCategory(nextCategory);
        setCategoryPage(null);
        void loadFeed(nextCategory);
        return;
      }

      abortRef.current?.abort();
      setLoadingCategory(false);
      setActiveTab("feed");
      setActiveCategory(null);
      setCategoryError(null);
      if (!retryPage) {
        void loadFeed(null);
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [loadFeed, retryPage]);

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

  const currentFeedPage = activeCategory ? categoryPage : retryPage;
  const currentError = activeCategory ? categoryError : retryError;

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-3 sm:px-6 sm:pt-4">
      <h1 className="sr-only">发现写真图集</h1>
      <div className="mb-4 flex items-center justify-between gap-4 border-b border-border/70 pb-1">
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
            <button
              type="button"
              aria-expanded={categoriesExpanded}
              aria-controls="home-all-categories-panel"
              onClick={() => setCategoriesExpanded((prev) => !prev)}
              className={`inline-flex shrink-0 items-center gap-1 py-2 text-[13px] transition-colors duration-150 ease-[var(--ease-out)] ${
                categoriesExpanded
                  ? "font-medium text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              <span>全部分类</span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-150 ease-[var(--ease-out)] ${
                  categoriesExpanded ? "rotate-180" : ""
                }`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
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

      {hasMoreCategories && categoriesExpanded && (
        <div
          id="home-all-categories-panel"
          aria-label="全部分类"
          className="mb-4 rounded-xl border border-border bg-surface p-3 sm:p-4"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 text-xs text-subtle">
            <span className="tabular-nums">全部分类 {categories.length}</span>
            {activeCategory && (
              <button
                type="button"
                onClick={selectLatest}
                className="text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground"
              >
                回到最新
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {categories.map((cat) => {
              const active = activeTab === "feed" && activeCategory === cat.name;
              return (
                <button
                  key={cat.name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectCategory(cat.name)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 ${
                    active
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-muted hover:bg-surface-hover hover:text-foreground"
                  }`}
                >
                  <span>{cat.name}</span>
                  <span
                    className={`tabular-nums text-[11px] ${
                      active ? "text-accent-foreground/70" : "text-subtle"
                    }`}
                  >
                    {cat.gallery_count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === "saved" ? (
        !authenticated && authLoading ? (
          <MasonryLoadingSkeleton />
        ) : !authenticated ? (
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
        ) : savedLoading ? (
          <MasonryLoadingSkeleton />
        ) : savedError && savedItems.length === 0 ? (
          <div
            role="alert"
            className="rounded-xl border border-border bg-surface px-4 py-16 text-center"
          >
            <p className="text-sm text-muted">{savedError}</p>
            <button
              type="button"
              onClick={() => void loadSavedBookmarks(true)}
              className="mt-4 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
            >
              重试
            </button>
          </div>
        ) : savedItems.length > 0 ? (
          <div>
            <MasonryGrid items={savedItems} />
            <div
              ref={savedSentinelRef}
              className="flex min-h-24 items-center justify-center py-6"
            >
              {savedLoadingMore && (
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
            {savedLoadMoreError && (
              <div
                role="alert"
                className="py-4 text-center text-sm text-status-danger"
              >
                {savedLoadMoreError}
                <button
                  type="button"
                  onClick={() => void loadSavedBookmarks(false)}
                  className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
                >
                  重试
                </button>
              </div>
            )}
            {!savedLoadingMore && !savedHasMore && (
              <p className="py-6 text-center text-xs tabular-nums text-subtle">
                已加载全部 {savedItems.length} 套收藏图集
              </p>
            )}
          </div>
        ) : (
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
        )
      ) : loadingCategory ? (
        <MasonryLoadingSkeleton />
      ) : currentError && !currentFeedPage ? (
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
      ) : currentFeedPage && currentFeedPage.items.length > 0 ? (
        <InfiniteGalleries
          key={activeCategory || "__latest__"}
          initial={currentFeedPage}
          category={activeCategory || undefined}
          pageSize={24}
        />
      ) : (
        <div className="rounded-xl border border-border bg-surface px-4 py-16 text-center">
          <p className="text-sm text-subtle">
            {activeCategory
              ? `分类「${activeCategory}」暂无可展示图集`
              : "暂无可展示图集"}
          </p>
        </div>
      )}
    </div>
  );
}
