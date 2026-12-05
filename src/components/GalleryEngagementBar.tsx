"use client";

import { Bookmark, Heart } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
  type InteractionBroadcastMessage,
  type InteractionChangeEventDetail,
} from "@/lib/account-types";
import { useAuth } from "./AuthProvider";
import { InteractionsContext } from "./InteractionsProvider";

interface EngagementPayload {
  likeCount?: unknown;
  authenticated?: unknown;
  bookmarked?: unknown;
  liked?: unknown;
}

async function sendInteractionMutation(
  url: string,
  method: "PUT" | "DELETE"
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; unauthorized: boolean; error: string }
> {
  try {
    const res = await fetch(url, {
      method,
      credentials: "same-origin",
    });

    let data: Record<string, unknown> | null = null;
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = null;
    }

    if (res.status === 401) {
      return {
        ok: false,
        unauthorized: true,
        error: "请先登录",
      };
    }

    if (!res.ok) {
      const message =
        typeof data?.error === "string" && data.error.trim()
          ? data.error.trim()
          : ACCOUNT_UNAVAILABLE_MESSAGE;
      return {
        ok: false,
        unauthorized: false,
        error: message,
      };
    }

    return { ok: true, data: data ?? {} };
  } catch {
    return {
      ok: false,
      unauthorized: false,
      error: ACCOUNT_UNAVAILABLE_MESSAGE,
    };
  }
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
        } catch {
          // Ignore environments restricting custom events.
        }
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
        } catch {
          // Ignore environments restricting BroadcastChannel.
        }
      }
    },
    [instanceId, interactions]
  );

  const commitLikedState = useCallback(
    (nextLiked: boolean, nextCount: number | null) => {
      likedRef.current = nextLiked;
      likeCountRef.current = nextCount;
      setLiked(nextLiked);
      setLikeCount(nextCount);
    },
    []
  );

  const commitBookmarkedState = useCallback((nextBookmarked: boolean) => {
    bookmarkedRef.current = nextBookmarked;
    setBookmarked(nextBookmarked);
  }, []);

  useEffect(() => {
    if (!authenticated) {
      if (!likeBusyRef.current) {
        likedRef.current = false;
        setLiked(false);
      }
      if (!bookmarkBusyRef.current) {
        bookmarkedRef.current = false;
        setBookmarked(false);
      }
    }

    const controller = new AbortController();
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

        if (!likeBusyRef.current && startLikeSeq === likeSeqRef.current) {
          const parsedCount =
            typeof data.likeCount === "number" && Number.isFinite(data.likeCount)
              ? Math.max(0, Math.floor(data.likeCount))
              : 0;
          const nextLiked = Boolean(data.authenticated && data.liked);
          commitLikedState(nextLiked, parsedCount);
        }

        if (
          !bookmarkBusyRef.current &&
          startBookmarkSeq === bookmarkSeqRef.current
        ) {
          commitBookmarkedState(Boolean(data.authenticated && data.bookmarked));
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      }
    })();

    return () => {
      controller.abort();
    };
  }, [authenticated, commitBookmarkedState, commitLikedState, galleryId]);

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
      } catch {
        // Ignore close errors.
      }
    };
  }, [commitBookmarkedState, commitLikedState, galleryId, instanceId, interactions]);

  const executeLikeMutation = useCallback(
    async (nextLiked: boolean) => {
      if (likeBusyRef.current) return;

      const prevLiked = likedRef.current;
      const prevCount = likeCountRef.current;
      const optimisticCount =
        nextLiked === prevLiked
          ? prevCount
          : prevCount === null
            ? nextLiked
              ? 1
              : 0
            : Math.max(0, prevCount + (nextLiked ? 1 : -1));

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
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 ${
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
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 ${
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
        <p role="alert" className="text-right text-[11px] text-status-danger">
          {error}
        </p>
      )}
    </div>
  );
}
