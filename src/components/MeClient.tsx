"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import * as Tabs from "@radix-ui/react-tabs";
import { Bookmark, Heart, History, Loader2, Trash2, User, X } from "lucide-react";
import Link from "next/link";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  INTERACTION_CHANGE_EVENT,
  type InteractionChangeEventDetail,
  ME_TABS,
  type MeTab,
  normalizeMeTab,
} from "@/lib/account-types";
import {
  clearMeHistory,
  fetchMeCollectionPage,
  type MeCollectionKind,
  type MeCollectionResponse,
  removeMeHistoryItem,
  unlikeMeGallery,
  updateHistoryPaused,
} from "@/lib/me-client";
import type { GalleryListItem } from "@/lib/types";
import { useAuth } from "./AuthProvider";
import type { GalleryCardAction } from "./GalleryCard";
import { useInteractions } from "./InteractionsProvider";
import MasonryGrid from "./MasonryGrid";
import MeSettingsPanel from "./MeSettingsPanel";

const PAGE_SIZE = 24;

const TAB_LABELS: Record<MeTab, string> = {
  bookmarks: "我的收藏",
  likes: "赞过的图集",
  history: "观看历史",
  settings: "账号设置",
};

function GridLoadingSkeleton({ label }: { label: string }) {
  const heights = [220, 180, 250, 200, 230, 190, 240, 210, 220, 195, 235, 185];
  return (
    <div
      role="status"
      aria-label={label}
      className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 md:grid-cols-4 lg:grid-cols-5 lg:gap-3.5 min-[1360px]:grid-cols-6"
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

function MeLoadingSkeleton() {
  return (
    <div role="status" aria-label="正在加载个人中心">
      <div className="mb-5 flex items-center gap-5 border-b border-border/70 pb-3">
        <div className="h-5 w-20 animate-pulse rounded-md bg-surface" />
        <div className="h-4 w-16 animate-pulse rounded-md bg-surface" />
        <div className="h-4 w-20 animate-pulse rounded-md bg-surface" />
        <div className="h-4 w-16 animate-pulse rounded-md bg-surface" />
      </div>
      <GridLoadingSkeleton label="正在加载个人中心图集" />
    </div>
  );
}

interface UseMeCollectionOptions<K extends MeCollectionKind> {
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
    reload: () => loadPage(true),
    loadMore: () => loadPage(false),
    removeItem,
    clearAll,
  };
}

export function CollectionSection({
  collection,
  emptyIcon,
  emptyTitle,
  emptyDescription,
  endLabel,
  itemAction,
  actionError,
}: {
  collection: ReturnType<typeof useMeCollection>;
  emptyIcon: ReactNode;
  emptyTitle: string;
  emptyDescription: string;
  endLabel: (count: number) => string;
  itemAction?: GalleryCardAction;
  actionError?: string | null;
}) {
  if (collection.loading || (!collection.hasLoaded && !collection.error)) {
    return <GridLoadingSkeleton label="正在加载图集" />;
  }

  if (collection.error && collection.items.length === 0) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-border bg-surface px-4 py-14 text-center"
      >
        <p className="text-sm text-muted">{collection.error}</p>
        <button
          type="button"
          onClick={() => void collection.reload()}
          className="mt-4 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
        >
          重试
        </button>
      </div>
    );
  }

  if (collection.items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-14 text-center">
        {emptyIcon}
        <p className="text-sm text-foreground">{emptyTitle}</p>
        <p className="mt-1 text-xs text-subtle">{emptyDescription}</p>
        <Link
          href="/"
          className="mt-5 inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
        >
          去发现图集
        </Link>
      </div>
    );
  }

  return (
    <div>
      {actionError && (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        >
          {actionError}
        </div>
      )}
      <MasonryGrid
        items={collection.items}
        itemAction={itemAction}
        density="compact"
      />
      {(collection.hasMore || collection.loadingMore) && (
        <div
          ref={collection.sentinelRef}
          className="flex min-h-16 items-center justify-center py-4"
        >
          {collection.loadingMore && (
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
      )}
      {collection.loadMoreError && (
        <div
          role="alert"
          className="py-4 text-center text-sm text-status-danger"
        >
          {collection.loadMoreError}
          <button
            type="button"
            onClick={() => void collection.loadMore()}
            className="ml-3 text-foreground underline underline-offset-4 transition-colors duration-150 hover:text-muted"
          >
            重试
          </button>
        </div>
      )}
      {!collection.loadingMore && !collection.hasMore && (
        <p className="py-5 text-center text-xs tabular-nums text-subtle">
          {endLabel(collection.items.length)}
        </p>
      )}
    </div>
  );
}

export function ClearHistoryDialog({
  open,
  onOpenChange,
  clearing,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clearing: boolean;
  error: string | null;
  onConfirm: () => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                清空观看历史
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                确认清空全部观看历史记录？清空后无法恢复。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭窗口"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          {error && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
            >
              {error}
            </div>
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={clearing}
                className="rounded-full bg-surface px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
              >
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              disabled={clearing}
              onClick={onConfirm}
              className="inline-flex items-center gap-1.5 rounded-full bg-status-danger/15 px-4 py-2 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
            >
              {clearing && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>确认清空</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export default function MeClient({
  initialTab = "bookmarks",
}: {
  initialTab?: MeTab;
}) {
  const {
    user,
    authenticated,
    loading: authLoading,
    openAuthModal,
    refreshSession,
    setAuthenticatedUser,
  } = useAuth();
  const { seedBookmarkedIds, notifyInteractionChange } = useInteractions();
  const activeUserId = authenticated && user ? user.id : null;

  const [activeTab, setActiveTab] = useState<MeTab>(initialTab);
  const [likeActionError, setLikeActionError] = useState<string | null>(null);
  const [pendingUnlikeIds, setPendingUnlikeIds] = useState<Set<number>>(
    () => new Set()
  );
  const pendingUnlikeIdsRef = useRef<Set<number>>(new Set());

  const historySwitchId = useId();
  const [historyPaused, setHistoryPaused] = useState<boolean>(
    user?.historyPaused ?? false
  );
  const [historyTogglePending, setHistoryTogglePending] = useState(false);
  const [historyActionError, setHistoryActionError] = useState<string | null>(
    null
  );
  const [pendingRemoveHistoryIds, setPendingRemoveHistoryIds] = useState<
    Set<number>
  >(() => new Set());
  const pendingRemoveHistoryIdsRef = useRef<Set<number>>(new Set());
  const [clearHistoryOpen, setClearHistoryOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [clearHistoryError, setClearHistoryError] = useState<string | null>(
    null
  );

  useEffect(() => {
    setHistoryPaused(user?.historyPaused ?? false);
  }, [user?.historyPaused]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      if (window.location.pathname !== "/me") return;
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      setActiveTab(normalizeMeTab(tabParam));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleTabChange = useCallback((value: string) => {
    const nextTab = normalizeMeTab(value);
    if (typeof window !== "undefined" && window.location.pathname === "/me") {
      const target = `/me?tab=${nextTab}`;
      if (window.location.pathname + window.location.search !== target) {
        window.history.pushState(null, "", target);
      }
    }
    setActiveTab(nextTab);
  }, []);

  const bookmarksCollection = useMeCollection({
    kind: "bookmarks",
    active: activeTab === "bookmarks",
    userId: activeUserId,
    onPageData: (data) => {
      seedBookmarkedIds(data.items.map((item) => item.id));
    },
    onUnauthorized: () => {
      void refreshSession();
    },
  });

  const likesCollection = useMeCollection({
    kind: "likes",
    active: activeTab === "likes",
    userId: activeUserId,
    onUnauthorized: () => {
      void refreshSession();
    },
  });

  const historyCollection = useMeCollection({
    kind: "history",
    active: activeTab === "history",
    userId: activeUserId,
    onPageData: (data) => {
      if (typeof data.paused === "boolean") {
        setHistoryPaused(data.paused);
      }
    },
    onUnauthorized: () => {
      void refreshSession();
    },
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onInteractionChange = (event: Event) => {
      const detail = (event as CustomEvent<InteractionChangeEventDetail>)
        .detail;
      if (!detail || typeof detail.galleryId !== "number") return;

      if (detail.bookmarked === false) {
        bookmarksCollection.removeItem(detail.galleryId);
      } else if (
        detail.bookmarked === true &&
        activeTab === "bookmarks" &&
        activeUserId !== null &&
        !bookmarksCollection.itemsRef.current.some(
          (item) => item.id === detail.galleryId
        )
      ) {
        void bookmarksCollection.reload();
      }

      if (detail.liked === false) {
        likesCollection.removeItem(detail.galleryId);
      } else if (
        detail.liked === true &&
        activeTab === "likes" &&
        activeUserId !== null &&
        !likesCollection.itemsRef.current.some(
          (item) => item.id === detail.galleryId
        )
      ) {
        void likesCollection.reload();
      }
    };
    window.addEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    return () => {
      window.removeEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    };
  }, [activeTab, activeUserId, bookmarksCollection, likesCollection]);

  const handleUnlike = useCallback(
    async (galleryId: number) => {
      if (pendingUnlikeIdsRef.current.has(galleryId)) return;
      pendingUnlikeIdsRef.current.add(galleryId);
      setPendingUnlikeIds(new Set(pendingUnlikeIdsRef.current));
      setLikeActionError(null);

      try {
        const res = await unlikeMeGallery(galleryId);
        if (!res.ok) {
          if (res.unauthorized) {
            void refreshSession();
          } else {
            setLikeActionError(res.error);
          }
          return;
        }
        likesCollection.removeItem(galleryId);
        notifyInteractionChange({
          galleryId,
          liked: false,
          ...(typeof res.data.likeCount === "number"
            ? { likeCount: res.data.likeCount }
            : {}),
        });
      } finally {
        pendingUnlikeIdsRef.current.delete(galleryId);
        setPendingUnlikeIds(new Set(pendingUnlikeIdsRef.current));
      }
    },
    [likesCollection, notifyInteractionChange, refreshSession]
  );

  const unlikeAction = useMemo<GalleryCardAction>(
    () => ({
      kind: "unlike",
      label: "取消喜欢",
      onTrigger: (galleryId) => {
        void handleUnlike(galleryId);
      },
      isPending: (galleryId) => pendingUnlikeIds.has(galleryId),
    }),
    [handleUnlike, pendingUnlikeIds]
  );

  const handleToggleHistoryPaused = useCallback(
    async (nextPaused: boolean) => {
      if (historyTogglePending) return;
      const previous = historyPaused;
      setHistoryPaused(nextPaused);
      setHistoryTogglePending(true);
      setHistoryActionError(null);

      try {
        const res = await updateHistoryPaused(nextPaused);
        if (!res.ok) {
          setHistoryPaused(previous);
          if (res.unauthorized) {
            void refreshSession();
          } else {
            setHistoryActionError(res.error);
          }
          return;
        }
        if (res.data?.user) {
          setAuthenticatedUser(res.data.user);
        } else {
          void refreshSession();
        }
      } finally {
        setHistoryTogglePending(false);
      }
    },
    [
      historyPaused,
      historyTogglePending,
      refreshSession,
      setAuthenticatedUser,
    ]
  );

  const handleRemoveHistory = useCallback(
    async (galleryId: number) => {
      if (pendingRemoveHistoryIdsRef.current.has(galleryId)) return;
      pendingRemoveHistoryIdsRef.current.add(galleryId);
      setPendingRemoveHistoryIds(new Set(pendingRemoveHistoryIdsRef.current));
      setHistoryActionError(null);

      try {
        const res = await removeMeHistoryItem(galleryId);
        if (!res.ok) {
          if (res.unauthorized) {
            void refreshSession();
          } else {
            setHistoryActionError(res.error);
          }
          return;
        }
        historyCollection.removeItem(galleryId);
      } finally {
        pendingRemoveHistoryIdsRef.current.delete(galleryId);
        setPendingRemoveHistoryIds(new Set(pendingRemoveHistoryIdsRef.current));
      }
    },
    [historyCollection, refreshSession]
  );

  const handleClearHistory = useCallback(async () => {
    if (clearingHistory) return;
    setClearingHistory(true);
    setClearHistoryError(null);

    try {
      const res = await clearMeHistory();
      if (!res.ok) {
        if (res.unauthorized) {
          setClearHistoryOpen(false);
          void refreshSession();
        } else {
          setClearHistoryError(res.error);
        }
        return;
      }
      historyCollection.clearAll();
      setClearHistoryOpen(false);
    } finally {
      setClearingHistory(false);
    }
  }, [clearingHistory, historyCollection, refreshSession]);

  const removeHistoryAction = useMemo<GalleryCardAction>(
    () => ({
      kind: "remove",
      label: "移除记录",
      onTrigger: (galleryId) => {
        void handleRemoveHistory(galleryId);
      },
      isPending: (galleryId) => pendingRemoveHistoryIds.has(galleryId),
    }),
    [handleRemoveHistory, pendingRemoveHistoryIds]
  );

  if (!authenticated && authLoading) {
    return (
      <>
        <h1 className="sr-only">个人中心</h1>
        <MeLoadingSkeleton />
      </>
    );
  }

  if (!authenticated || !user) {
    return (
      <div>
        <h1 className="sr-only">个人中心</h1>
        <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-surface px-4 py-14 text-center">
          <User
            className="mb-3 h-5 w-5 text-subtle"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <p className="text-sm text-foreground">
            登录后查看个人收藏、喜欢与观看历史
          </p>
          <p className="mt-1 text-xs text-subtle">
            登录或注册后即可跨设备同步你的收藏、喜欢与观看记录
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
              onClick={() => openAuthModal("register")}
              className="rounded-full bg-background px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
            >
              注册
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeCountBadge =
    activeTab === "bookmarks" && bookmarksCollection.hasLoaded
      ? `${bookmarksCollection.total.toLocaleString()} 套收藏`
      : activeTab === "likes" && likesCollection.hasLoaded
        ? `${likesCollection.total.toLocaleString()} 套喜欢`
        : activeTab === "history" && historyCollection.hasLoaded
          ? `${historyCollection.total.toLocaleString()} 条观看记录`
          : null;

  return (
    <Tabs.Root value={activeTab} onValueChange={handleTabChange}>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-border/70 pb-1 sm:flex-nowrap sm:gap-5">
        <h1 className="order-1 shrink-0 text-lg font-semibold tracking-tight text-foreground sm:text-xl">
          个人中心
        </h1>

        <Tabs.List
          aria-label="个人中心栏目"
          className="order-3 grid w-full grid-cols-4 gap-1 py-0.5 text-[13px] sm:order-2 sm:flex sm:w-auto sm:flex-1 sm:items-center sm:gap-5"
        >
          {ME_TABS.map((tab) => (
            <Tabs.Trigger
              key={tab}
              value={tab}
              className="relative whitespace-nowrap rounded-sm px-1 py-2 text-center text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground focus-visible:outline-offset-[-2px] data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[1.5px] data-[state=active]:after:bg-foreground sm:px-0.5 sm:text-left"
            >
              {TAB_LABELS[tab]}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        {activeCountBadge && (
          <span className="order-2 shrink-0 text-xs tabular-nums text-subtle sm:order-3">
            {activeCountBadge}
          </span>
        )}
      </div>

      <Tabs.Content value="bookmarks" className="outline-none">
        {activeTab === "bookmarks" && (
          <CollectionSection
            collection={bookmarksCollection}
            emptyIcon={
              <Bookmark
                className="mb-3 h-5 w-5 text-subtle"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            }
            emptyTitle="还没有收藏图集"
            emptyDescription="浏览时点击任意封面右上角的书签按钮即可加入收藏"
            endLabel={(count) => `已加载全部 ${count} 套收藏图集`}
          />
        )}
      </Tabs.Content>

      <Tabs.Content value="likes" className="outline-none">
        {activeTab === "likes" && (
          <CollectionSection
            collection={likesCollection}
            emptyIcon={
              <Heart
                className="mb-3 h-5 w-5 text-subtle"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            }
            emptyTitle="还没有赞过的图集"
            emptyDescription="在图集详情页点击「喜欢」按钮即可表达支持"
            endLabel={(count) => `已加载全部 ${count} 套赞过的图集`}
            itemAction={unlikeAction}
            actionError={likeActionError}
          />
        )}
      </Tabs.Content>

      <Tabs.Content value="history" className="outline-none">
        {activeTab === "history" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2.5">
                  <Switch.Root
                    id={historySwitchId}
                    checked={historyPaused}
                    disabled={historyTogglePending}
                    onCheckedChange={(checked) => {
                      void handleToggleHistoryPaused(checked);
                    }}
                    className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-border bg-surface transition-colors duration-150 ease-[var(--ease-out)] data-[state=checked]:border-transparent data-[state=checked]:bg-accent disabled:opacity-60"
                  >
                    <Switch.Thumb className="pointer-events-none block h-4 w-4 translate-x-0.5 rounded-full bg-foreground transition-transform duration-150 ease-[var(--ease-out)] data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-accent-foreground" />
                  </Switch.Root>
                  <label
                    htmlFor={historySwitchId}
                    className="cursor-pointer select-none text-xs font-medium text-foreground"
                  >
                    暂停记录观看历史
                  </label>
                </div>

                {historyPaused && (
                  <span className="text-xs text-status-warning">
                    已暂停记录新打开的图集
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={
                  clearingHistory ||
                  (historyCollection.total === 0 &&
                    historyCollection.items.length === 0)
                }
                onClick={() => {
                  setClearHistoryError(null);
                  setClearHistoryOpen(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 disabled:opacity-50"
              >
                <Trash2
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>清空历史</span>
              </button>

              <ClearHistoryDialog
                open={clearHistoryOpen}
                onOpenChange={(open) => {
                  setClearHistoryOpen(open);
                  if (!open) setClearHistoryError(null);
                }}
                clearing={clearingHistory}
                error={clearHistoryError}
                onConfirm={() => {
                  void handleClearHistory();
                }}
              />
            </div>

            {historyActionError && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
              >
                {historyActionError}
              </div>
            )}

            <CollectionSection
              collection={historyCollection}
              emptyIcon={
                <History
                  className="mb-3 h-5 w-5 text-subtle"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              }
              emptyTitle="暂无观看历史"
              emptyDescription="打开图集详情后将按最近浏览顺序记录在此"
              endLabel={(count) => `已加载全部 ${count} 条观看记录`}
              itemAction={removeHistoryAction}
            />
          </div>
        )}
      </Tabs.Content>

      <Tabs.Content value="settings" className="outline-none">
        {activeTab === "settings" && <MeSettingsPanel />}
      </Tabs.Content>
    </Tabs.Root>
  );
}
