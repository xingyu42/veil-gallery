"use client";

import { Bookmark, Heart } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
  type InteractionBroadcastMessage,
  type InteractionChangeEventDetail,
} from "@/lib/account-types";
import { type MeActionResult, sendMeRequest } from "@/lib/me-client";
import { useAuth } from "./AuthProvider";
import { InteractionsContext } from "./InteractionsProvider";

interface EngagementPayload {
  likeCount?: unknown;
  authenticated?: unknown;
  bookmarked?: unknown;
  liked?: unknown;
}

interface EngagementCacheEntry {
  likeCount: number;
  liked: boolean;
  bookmarked: boolean;
  userId: number | null;
}

const ENGAGEMENT_CACHE_KEY = "vg:engagement-cache";
const ENGAGEMENT_CACHE_MAX = 50;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function readEngagementCache(galleryId: number): EngagementCacheEntry | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(ENGAGEMENT_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, unknown> | null;
    const entry = map?.[String(galleryId)] as Partial<EngagementCacheEntry> | null;
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.likeCount !== "number" ||
      !Number.isFinite(entry.likeCount)
    ) {
      return null;
    }
    return {
      likeCount: Math.max(0, Math.floor(entry.likeCount)),
      liked: Boolean(entry.liked),
      bookmarked: Boolean(entry.bookmarked),
      userId:
        typeof entry.userId === "number" && Number.isSafeInteger(entry.userId)
          ? entry.userId
          : null,
    };
  } catch {
    return null;
  }
}

function writeEngagementCache(
  galleryId: number,
  entry: EngagementCacheEntry
): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.sessionStorage.getItem(ENGAGEMENT_CACHE_KEY);
    const map =
      raw && typeof raw === "string"
        ? (JSON.parse(raw) as Record<string, EngagementCacheEntry>)
        : {};
    const key = String(galleryId);
    delete map[key];
    map[key] = entry;
    const keys = Object.keys(map);
    if (keys.length > ENGAGEMENT_CACHE_MAX) {
      for (const staleKey of keys.slice(0, keys.length - ENGAGEMENT_CACHE_MAX)) {
        delete map[staleKey];
      }
    }
    window.sessionStorage.setItem(ENGAGEMENT_CACHE_KEY, JSON.stringify(map));
  } catch {}
}

function computeOptimisticLikeCount(
  prevLiked: boolean,
  nextLiked: boolean,
  prevCount: number | null
): number | null {
  if (nextLiked === prevLiked) return prevCount;
  if (prevCount === null) return nextLiked ? 1 : 0;
  return Math.max(0, prevCount + (nextLiked ? 1 : -1));
}

export async function sendInteractionMutation(
  url: string,
  method: "PUT" | "DELETE"
): Promise<MeActionResult<Record<string, unknown>>> {
  const result = await sendMeRequest<Record<string, unknown>>(url, { method });
  if (!result.ok && result.unauthorized) {
    return {
      ok: false,
      unauthorized: true,
      error: "请先登录",
    };
  }
  return result;
}

export default function GalleryEngagementBar({
  galleryId,
  galleryTitle,
}: {
  galleryId: number;
  galleryTitle: string;
}) {
  const {
    user,
    authenticated,
    loading: authLoading,
    openAuthModal,
    refreshSession,
    registerPendingActionHandler,
  } = useAuth();
  const interactions = useContext(InteractionsContext);

  const instanceId = useId();
  const [liked, setLiked] = useState(false);
  const [bookmarked, setBookmarked] = useState(false);
  const [likeCount, setLikeCount] = useState<number | null>(null);
  const [likePending, setLikePending] = useState(false);
  const [bookmarkPending, setBookmarkPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const likedRef = useRef(false);
  const bookmarkedRef = useRef(false);
  const likeCountRef = useRef<number | null>(null);
  const likeBusyRef = useRef(false);
  const bookmarkBusyRef = useRef(false);
  const likeSeqRef = useRef(0);
  const bookmarkSeqRef = useRef(0);
  const activeUserIdRef = useRef<number | null>(user?.id ?? null);
  activeUserIdRef.current = user?.id ?? null;
  const hasInteractionsProviderRef = useRef(false);
  hasInteractionsProviderRef.current = interactions !== null;
  const lastFetchedAuthRef = useRef<boolean | null>(null);
  const lastFetchedUserIdRef = useRef<number | null>(null);
  const engagementAbortRef = useRef<AbortController | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const emitInteractionChange = useCallback(
    (detail: InteractionChangeEventDetail) => {
      if (interactions) {
        interactions.notifyInteractionChange(detail);
        return;
      }
      if (typeof window !== "undefined") {
        try {
          window.dispatchEvent(
            new CustomEvent(INTERACTION_CHANGE_EVENT, {
              detail: { ...detail, sourceId: instanceId },
            })
          );
        } catch {}
      }
      if (typeof BroadcastChannel !== "undefined" && activeUserIdRef.current) {
        try {
          const channel = new BroadcastChannel(INTERACTIONS_BROADCAST_CHANNEL);
          const msg: InteractionBroadcastMessage = {
            type: "interaction-changed",
            userId: activeUserIdRef.current,
            galleryId: detail.galleryId,
            ...(typeof detail.bookmarked === "boolean"
              ? { bookmarked: detail.bookmarked }
              : {}),
            ...(typeof detail.liked === "boolean"
              ? { liked: detail.liked }
              : {}),
            ...(typeof detail.likeCount === "number"
              ? { likeCount: detail.likeCount }
              : {}),
          };
          channel.postMessage(msg);
          channel.close();
        } catch {}
      }
    },
    [instanceId, interactions]
  );

  const persistCacheSnapshot = useCallback(
    (nextLiked: boolean, nextBookmarked: boolean, nextCount: number | null) => {
      if (nextCount === null) return;
      writeEngagementCache(galleryId, {
        likeCount: nextCount,
        liked: nextLiked,
        bookmarked: nextBookmarked,
        userId: activeUserIdRef.current,
      });
    },
    [galleryId]
  );

  const commitLikedState = useCallback(
    (nextLiked: boolean, nextCount: number | null) => {
      likedRef.current = nextLiked;
      likeCountRef.current = nextCount;
      setLiked(nextLiked);
      setLikeCount(nextCount);
      persistCacheSnapshot(nextLiked, bookmarkedRef.current, nextCount);
    },
    [persistCacheSnapshot]
  );

  const commitBookmarkedState = useCallback(
    (nextBookmarked: boolean) => {
      bookmarkedRef.current = nextBookmarked;
      setBookmarked(nextBookmarked);
      persistCacheSnapshot(likedRef.current, nextBookmarked, likeCountRef.current);
    },
    [persistCacheSnapshot]
  );

  useIsomorphicLayoutEffect(() => {
    if (lastFetchedAuthRef.current !== null) return;
    const cached = readEngagementCache(galleryId);
    if (!cached) return;
    if (likeCountRef.current === null) {
      likeCountRef.current = cached.likeCount;
      setLikeCount(cached.likeCount);
    }
    const currentUserId = user?.id ?? null;
    if (currentUserId !== null && cached.userId === currentUserId) {
      if (!likeBusyRef.current) {
        likedRef.current = cached.liked;
        setLiked(cached.liked);
      }
      if (!bookmarkBusyRef.current) {
        bookmarkedRef.current = cached.bookmarked;
        setBookmarked(cached.bookmarked);
      }
    }
  }, [galleryId, user?.id]);

  useEffect(() => {
    const controller = new AbortController();
    engagementAbortRef.current?.abort();
    engagementAbortRef.current = controller;
    const startLikeSeq = likeSeqRef.current;
    const startBookmarkSeq = bookmarkSeqRef.current;

    void (async () => {
      try {
        const res = await fetch(`/api/galleries/${galleryId}/engagement`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok || controller.signal.aborted) return;

        const data = (await res.json()) as EngagementPayload;
        if (controller.signal.aborted) return;

        const serverAuthenticated = Boolean(data.authenticated);
        lastFetchedAuthRef.current = serverAuthenticated;
        lastFetchedUserIdRef.current = serverAuthenticated
          ? activeUserIdRef.current
          : null;

        if (!likeBusyRef.current && startLikeSeq === likeSeqRef.current) {
          const parsedCount =
            typeof data.likeCount === "number" && Number.isFinite(data.likeCount)
              ? Math.max(0, Math.floor(data.likeCount))
              : 0;
          const nextLiked = Boolean(serverAuthenticated && data.liked);
          commitLikedState(nextLiked, parsedCount);
        }

        if (
          !bookmarkBusyRef.current &&
          startBookmarkSeq === bookmarkSeqRef.current
        ) {
          commitBookmarkedState(Boolean(serverAuthenticated && data.bookmarked));
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      }
    })();

    return () => {
      controller.abort();
    };
  }, [commitBookmarkedState, commitLikedState, galleryId, reloadNonce]);

  useEffect(() => {
    if (authLoading) return;
    if (!authenticated) {
      if (!likeBusyRef.current && likedRef.current) {
        commitLikedState(false, likeCountRef.current);
      }
      if (!bookmarkBusyRef.current && bookmarkedRef.current) {
        commitBookmarkedState(false);
      }
    }
    const currentUserId = authenticated && user ? user.id : null;
    if (lastFetchedAuthRef.current === null) return;
    if (
      authenticated &&
      lastFetchedAuthRef.current === true &&
      lastFetchedUserIdRef.current === null &&
      currentUserId !== null
    ) {
      lastFetchedUserIdRef.current = currentUserId;
      persistCacheSnapshot(
        likedRef.current,
        bookmarkedRef.current,
        likeCountRef.current
      );
      return;
    }
    if (
      lastFetchedAuthRef.current !== authenticated ||
      (authenticated &&
        lastFetchedUserIdRef.current !== null &&
        lastFetchedUserIdRef.current !== currentUserId)
    ) {
      lastFetchedAuthRef.current = authenticated;
      lastFetchedUserIdRef.current = currentUserId;
      setReloadNonce((n) => n + 1);
    }
  }, [
    authLoading,
    authenticated,
    commitBookmarkedState,
    commitLikedState,
    persistCacheSnapshot,
    user,
  ]);

  useEffect(() => {
    const applyExternalChange = (raw: unknown) => {
      if (!raw || typeof raw !== "object") return;
      const payload = raw as Record<string, unknown>;
      if (payload.sourceId === instanceId) return;
      if (payload.galleryId !== galleryId) return;

      if (typeof payload.bookmarked === "boolean" && !bookmarkBusyRef.current) {
        bookmarkSeqRef.current += 1;
        commitBookmarkedState(payload.bookmarked);
      }

      if (
        (typeof payload.liked === "boolean" ||
          typeof payload.likeCount === "number") &&
        !likeBusyRef.current
      ) {
        likeSeqRef.current += 1;
        const nextLiked =
          typeof payload.liked === "boolean" ? payload.liked : likedRef.current;
        const nextCount =
          typeof payload.likeCount === "number" &&
          Number.isFinite(payload.likeCount)
            ? Math.max(0, Math.floor(payload.likeCount))
            : typeof payload.liked === "boolean" &&
                payload.liked !== likedRef.current &&
                likeCountRef.current !== null
              ? Math.max(0, likeCountRef.current + (payload.liked ? 1 : -1))
              : likeCountRef.current;
        commitLikedState(nextLiked, nextCount);
      }
    };

    const onCustomEvent = (event: Event) => {
      applyExternalChange((event as CustomEvent<unknown>).detail);
    };

    if (typeof window !== "undefined") {
      window.addEventListener(INTERACTION_CHANGE_EVENT, onCustomEvent);
    }

    let channel: BroadcastChannel | null = null;
    if (!interactions && typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(INTERACTIONS_BROADCAST_CHANNEL);
        channel.onmessage = (event: MessageEvent<unknown>) => {
          const msg = event.data as Partial<InteractionBroadcastMessage> | null;
          if (!msg || typeof msg !== "object") return;
          if (msg.type !== "interaction-changed") return;
          if (
            activeUserIdRef.current !== null &&
            msg.userId !== activeUserIdRef.current
          ) {
            return;
          }
          applyExternalChange(msg);
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener(INTERACTION_CHANGE_EVENT, onCustomEvent);
      }
      try {
        channel?.close();
      } catch {}
    };
  }, [commitBookmarkedState, commitLikedState, galleryId, instanceId, interactions]);

  const executeLikeMutation = useCallback(
    async (nextLiked: boolean) => {
      if (likeBusyRef.current) return;

      const prevLiked = likedRef.current;
      const prevCount = likeCountRef.current;
      const optimisticCount = computeOptimisticLikeCount(
        prevLiked,
        nextLiked,
        prevCount
      );

      likeBusyRef.current = true;
      likeSeqRef.current += 1;
      setLikePending(true);
      setError(null);
      commitLikedState(nextLiked, optimisticCount);

      try {
        const result = await sendInteractionMutation(
          `/api/me/likes/${galleryId}`,
          nextLiked ? "PUT" : "DELETE"
        );

        if (!result.ok) {
          commitLikedState(prevLiked, prevCount);
          if (result.unauthorized) {
            void refreshSession();
            openAuthModal("login", { type: "like", galleryId });
          } else {
            setError(result.error);
          }
          return;
        }

        const confirmedLiked =
          typeof result.data.liked === "boolean" ? result.data.liked : nextLiked;
        const confirmedCount =
          typeof result.data.likeCount === "number" &&
          Number.isFinite(result.data.likeCount)
            ? Math.max(0, Math.floor(result.data.likeCount))
            : optimisticCount ?? 0;

        commitLikedState(confirmedLiked, confirmedCount);
        emitInteractionChange({
          galleryId,
          liked: confirmedLiked,
          likeCount: confirmedCount,
        });
      } finally {
        likeSeqRef.current += 1;
        likeBusyRef.current = false;
        setLikePending(false);
      }
    },
    [
      commitLikedState,
      emitInteractionChange,
      galleryId,
      openAuthModal,
      refreshSession,
    ]
  );

  const executeBookmarkMutation = useCallback(
    async (nextBookmarked: boolean) => {
      if (bookmarkBusyRef.current) return;

      const prevBookmarked = bookmarkedRef.current;
      bookmarkBusyRef.current = true;
      bookmarkSeqRef.current += 1;
      setBookmarkPending(true);
      setError(null);
      commitBookmarkedState(nextBookmarked);

      try {
        const result = await sendInteractionMutation(
          `/api/me/bookmarks/${galleryId}`,
          nextBookmarked ? "PUT" : "DELETE"
        );

        if (!result.ok) {
          commitBookmarkedState(prevBookmarked);
          if (result.unauthorized) {
            void refreshSession();
            openAuthModal("login", { type: "bookmark", galleryId });
          } else {
            setError(result.error);
          }
          return;
        }

        const confirmedBookmarked =
          typeof result.data.bookmarked === "boolean"
            ? result.data.bookmarked
            : nextBookmarked;

        commitBookmarkedState(confirmedBookmarked);
        emitInteractionChange({
          galleryId,
          bookmarked: confirmedBookmarked,
        });
      } finally {
        bookmarkSeqRef.current += 1;
        bookmarkBusyRef.current = false;
        setBookmarkPending(false);
      }
    },
    [
      commitBookmarkedState,
      emitInteractionChange,
      galleryId,
      openAuthModal,
      refreshSession,
    ]
  );

  useEffect(() => {
    return registerPendingActionHandler(async (action) => {
      if (action.galleryId !== galleryId) return;
      if (action.type === "like") {
        await executeLikeMutation(true);
      } else if (
        action.type === "bookmark" &&
        !hasInteractionsProviderRef.current
      ) {
        await executeBookmarkMutation(true);
      }
    });
  }, [
    executeBookmarkMutation,
    executeLikeMutation,
    galleryId,
    registerPendingActionHandler,
  ]);

  const handleLikeClick = () => {
    if (!authenticated) {
      openAuthModal("login", { type: "like", galleryId });
      return;
    }
    void executeLikeMutation(!likedRef.current);
  };

  const handleBookmarkClick = () => {
    if (!authenticated) {
      openAuthModal("login", { type: "bookmark", galleryId });
      return;
    }
    void executeBookmarkMutation(!bookmarkedRef.current);
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={handleLikeClick}
          aria-busy={likePending}
          aria-pressed={liked}
          aria-label={liked ? `取消喜欢 ${galleryTitle}` : `喜欢 ${galleryTitle}`}
          className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 sm:h-8 ${
            liked
              ? "bg-saved/15 text-foreground ring-1 ring-saved/30"
              : "bg-surface text-foreground hover:bg-surface-hover"
          }`}
        >
          <Heart
            className={`h-3.5 w-3.5 ${liked ? "fill-saved text-saved" : "text-muted"}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{liked ? "已喜欢" : "喜欢"}</span>
          <span
            className={`tabular-nums ${
              liked ? "text-foreground/85" : "text-muted"
            }`}
          >
            {likeCount === null ? "–" : likeCount.toLocaleString()}
          </span>
        </button>

        <button
          type="button"
          onClick={handleBookmarkClick}
          aria-busy={bookmarkPending}
          aria-pressed={bookmarked}
          aria-label={
            bookmarked ? `取消收藏 ${galleryTitle}` : `收藏 ${galleryTitle}`
          }
          className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 sm:h-8 ${
            bookmarked
              ? "bg-saved/15 text-foreground ring-1 ring-saved/30"
              : "bg-surface text-foreground hover:bg-surface-hover"
          }`}
        >
          <Bookmark
            className={`h-3.5 w-3.5 ${bookmarked ? "fill-saved text-saved" : "text-muted"}`}
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{bookmarked ? "已收藏" : "收藏"}</span>
        </button>
      </div>

      {error && (
        <p role="alert" className="text-right text-xs text-status-danger">
          {error}
        </p>
      )}
    </div>
  );
}
