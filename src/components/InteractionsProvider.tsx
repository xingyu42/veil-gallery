"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
  type InteractionChangeEventDetail,
} from "@/lib/account-types";
import {
  createInteractionsStore,
  type InteractionsSnapshot,
} from "@/lib/interactions-client";
import { useAuth } from "./AuthProvider";

export interface InteractionsContextValue {
  bookmarkedIds: ReadonlySet<number>;
  likedIds: ReadonlySet<number>;
  hydrateIds: (ids: readonly number[]) => Promise<void>;
  seedBookmarkedIds: (ids: readonly number[]) => void;
  isBookmarked: (galleryId: number) => boolean;
  isLiked: (galleryId: number) => boolean;
  toggleBookmark: (galleryId: number) => Promise<boolean | null>;
  notifyInteractionChange: (detail: InteractionChangeEventDetail) => void;
  interactionError: string | null;
}

export const InteractionsContext =
  createContext<InteractionsContextValue | null>(null);

const EMPTY_SET: ReadonlySet<number> = new Set<number>();

const VISITOR_INTERACTIONS_FALLBACK: InteractionsContextValue = {
  bookmarkedIds: EMPTY_SET,
  likedIds: EMPTY_SET,
  hydrateIds: async () => {},
  seedBookmarkedIds: () => {},
  isBookmarked: () => false,
  isLiked: () => false,
  toggleBookmark: async () => null,
  notifyInteractionChange: () => {},
  interactionError: null,
};

export function InteractionsProvider({ children }: { children: ReactNode }) {
  const {
    authenticated,
    user,
    openAuthModal,
    registerPendingActionHandler,
  } = useAuth();

  const activeUserId = authenticated && user ? user.id : null;
  const activeUserIdRef = useRef<number | null>(activeUserId);
  activeUserIdRef.current = activeUserId;

  const openAuthModalRef = useRef(openAuthModal);
  openAuthModalRef.current = openAuthModal;

  const [snapshot, setSnapshot] = useState<InteractionsSnapshot>(() => ({
    bookmarkedIds: EMPTY_SET,
    likedIds: EMPTY_SET,
    error: null,
  }));

  const storeRef = useRef<ReturnType<typeof createInteractionsStore> | null>(
    null
  );
  if (!storeRef.current) {
    storeRef.current = createInteractionsStore({
      onOpenAuthModal: (tab, pending) =>
        openAuthModalRef.current(tab, pending),
      onChange: (next) => setSnapshot(next),
    });
  }
  const store = storeRef.current;

  useEffect(() => {
    store.setUser(activeUserId, false);
    setSnapshot(store.getSnapshot());
  }, [activeUserId, store]);

  useEffect(() => {
    return registerPendingActionHandler((action, loggedInUser) =>
      store.handlePendingAction(action, loggedInUser)
    );
  }, [registerPendingActionHandler, store]);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(INTERACTIONS_BROADCAST_CHANNEL);
      channel.onmessage = (event: MessageEvent) => {
        store.applyBroadcastMessage(event.data);
      };
    } catch {
      return;
    }
    return () => {
      try {
        channel?.close();
      } catch {
        // Ignore close errors.
      }
    };
  }, [store]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onInteractionChange = (event: Event) => {
      const detail = (event as CustomEvent<InteractionChangeEventDetail>)
        .detail;
      store.applyWindowEvent(detail);
    };
    window.addEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    return () => {
      window.removeEventListener(INTERACTION_CHANGE_EVENT, onInteractionChange);
    };
  }, [store]);

  const hydrateIds = useCallback(
    async (ids: readonly number[]) => {
      store.setUser(activeUserIdRef.current, false);
      await store.hydrateIds(ids);
    },
    [store]
  );

  const seedBookmarkedIds = useCallback(
    (ids: readonly number[]) => {
      store.setUser(activeUserIdRef.current, false);
      store.seedBookmarkedIds(ids);
    },
    [store]
  );

  const toggleBookmark = useCallback(
    async (galleryId: number) => {
      store.setUser(activeUserIdRef.current, false);
      return store.toggleBookmark(galleryId);
    },
    [store]
  );

  const notifyInteractionChange = useCallback(
    (detail: InteractionChangeEventDetail) => {
      store.setUser(activeUserIdRef.current, false);
      store.notifyInteractionChange(detail);
    },
    [store]
  );

  const isBookmarked = useCallback(
    (galleryId: number) => snapshot.bookmarkedIds.has(galleryId),
    [snapshot.bookmarkedIds]
  );

  const isLiked = useCallback(
    (galleryId: number) => snapshot.likedIds.has(galleryId),
    [snapshot.likedIds]
  );

  const value = useMemo<InteractionsContextValue>(
    () => ({
      bookmarkedIds: snapshot.bookmarkedIds,
      likedIds: snapshot.likedIds,
      hydrateIds,
      seedBookmarkedIds,
      isBookmarked,
      isLiked,
      toggleBookmark,
      notifyInteractionChange,
      interactionError: snapshot.error,
    }),
    [
      snapshot.bookmarkedIds,
      snapshot.likedIds,
      snapshot.error,
      hydrateIds,
      seedBookmarkedIds,
      isBookmarked,
      isLiked,
      toggleBookmark,
      notifyInteractionChange,
    ]
  );

  return (
    <InteractionsContext.Provider value={value}>
      {children}
    </InteractionsContext.Provider>
  );
}

/**
 * Access batch-hydrated Bookmark & Like state and mutation actions.
 * Returns safe Visitor defaults when rendered outside `InteractionsProvider` (e.g. SSR/isolated tests).
 */
export function useInteractions(): InteractionsContextValue {
  return useContext(InteractionsContext) ?? VISITOR_INTERACTIONS_FALLBACK;
}
