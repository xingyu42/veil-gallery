import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type AuthUser,
  type InteractionBroadcastMessage,
  type InteractionChangeEventDetail,
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
  ME_INTERACTIONS_MAX_IDS,
  type MeBookmarkMutationResponse,
  type MeInteractionsResponse,
  type PendingInteractionAction,
  parsePositiveIntId,
} from "./account-types";
import type { AuthModalTab } from "@/components/AuthProvider";

export interface InteractionsSnapshot {
  bookmarkedIds: ReadonlySet<number>;
  likedIds: ReadonlySet<number>;
  error: string | null;
}

export interface InteractionsStoreDeps {
  onOpenAuthModal: (
    tab?: AuthModalTab,
    pending?: PendingInteractionAction | null
  ) => void;
  onChange: (snapshot: InteractionsSnapshot) => void;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  createBroadcastChannel?: (name: string) => BroadcastChannel | null;
  dispatchWindowEvent?: (event: Event) => void;
}

const BACKEND_JARGON_RE = /Neon|Postgres|Redis|SQL|API|Cookie|源站|数据库|索引/i;

export function safeAccountErrorCopy(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed && !BACKEND_JARGON_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return ACCOUNT_UNAVAILABLE_MESSAGE;
}

function defaultCreateBroadcastChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

function defaultDispatchWindowEvent(event: Event): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(event);
  } catch {
    // Ignore restricted event environments.
  }
}

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function chunkIds(ids: readonly number[], size: number): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size));
  }
  return chunks;
}

/**
 * Create a self-contained client interaction store handling batch hydration (<=50 IDs),
 * optimistic Bookmark toggling with rollback, pending action replay, and cross-tab sync.
 */
export function createInteractionsStore(deps: InteractionsStoreDeps) {
  let userId: number | null = null;
  let epoch = 0;
  let bookmarkedIds = new Set<number>();
  let likedIds = new Set<number>();
  let error: string | null = null;

  const hydratedIds = new Set<number>();
  const pendingHydrateIds = new Set<number>();
  const inFlightBookmarks = new Set<number>();

  const fetchImpl = deps.fetchImpl ?? defaultFetch;
  const createChannel =
    deps.createBroadcastChannel ?? defaultCreateBroadcastChannel;
  const dispatchWindowEvent =
    deps.dispatchWindowEvent ?? defaultDispatchWindowEvent;

  function emitSnapshot(): void {
    deps.onChange({
      bookmarkedIds,
      likedIds,
      error,
    });
  }

  function updateBookmarkedSet(galleryId: number, active: boolean): boolean {
    const has = bookmarkedIds.has(galleryId);
    if (has === active) return false;
    const next = new Set(bookmarkedIds);
    if (active) next.add(galleryId);
    else next.delete(galleryId);
    bookmarkedIds = next;
    return true;
  }

  function updateLikedSet(galleryId: number, active: boolean): boolean {
    const has = likedIds.has(galleryId);
    if (has === active) return false;
    const next = new Set(likedIds);
    if (active) next.add(galleryId);
    else next.delete(galleryId);
    likedIds = next;
    return true;
  }

  function dispatchLocalChangeEvent(detail: InteractionChangeEventDetail): void {
    if (typeof CustomEvent === "undefined") return;
    dispatchWindowEvent(
      new CustomEvent<InteractionChangeEventDetail>(INTERACTION_CHANGE_EVENT, {
        detail,
      })
    );
  }

  function postBroadcastChange(
    activeUserId: number,
    detail: InteractionChangeEventDetail
  ): void {
    const channel = createChannel(INTERACTIONS_BROADCAST_CHANNEL);
    if (!channel) return;
    try {
      const payload: InteractionBroadcastMessage = {
        type: "interaction-changed",
        userId: activeUserId,
        galleryId: detail.galleryId,
        ...(typeof detail.bookmarked === "boolean"
          ? { bookmarked: detail.bookmarked }
          : {}),
        ...(typeof detail.liked === "boolean" ? { liked: detail.liked } : {}),
        ...(typeof detail.likeCount === "number" &&
        Number.isFinite(detail.likeCount)
          ? { likeCount: Math.max(0, Math.floor(detail.likeCount)) }
          : {}),
      };
      channel.postMessage(payload);
    } catch {
      // Ignore BroadcastChannel post errors.
    } finally {
      try {
        channel.close();
      } catch {
        // Ignore close errors.
      }
    }
  }

  function applyDelta(detail: InteractionChangeEventDetail): boolean {
    const galleryId = parsePositiveIntId(detail.galleryId);
    if (galleryId === null || userId === null) return false;
    let changed = false;
    if (
      typeof detail.bookmarked === "boolean" &&
      !inFlightBookmarks.has(galleryId)
    ) {
      if (updateBookmarkedSet(galleryId, detail.bookmarked)) {
        changed = true;
      }
    }
    if (typeof detail.liked === "boolean") {
      if (updateLikedSet(galleryId, detail.liked)) {
        changed = true;
      }
    }
    hydratedIds.add(galleryId);
    if (changed) {
      emitSnapshot();
    }
    return changed;
  }

  function setUser(nextUserId: number | null, notify = true): void {
    const normalized =
      nextUserId !== null && Number.isSafeInteger(nextUserId) && nextUserId > 0
        ? nextUserId
        : null;
    if (normalized === userId) return;

    userId = normalized;
    epoch += 1;
    hydratedIds.clear();
    pendingHydrateIds.clear();
    inFlightBookmarks.clear();
    bookmarkedIds = new Set<number>();
    likedIds = new Set<number>();
    error = null;
    if (notify) {
      emitSnapshot();
    }
  }

  async function hydrateChunk(
    chunk: number[],
    activeUserId: number,
    activeEpoch: number
  ): Promise<void> {
    try {
      const res = await fetchImpl(
        `/api/me/interactions?ids=${chunk.join(",")}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }
      );
      if (activeEpoch !== epoch || userId !== activeUserId) return;

      if (!res.ok) {
        for (const id of chunk) pendingHydrateIds.delete(id);
        return;
      }

      const data = (await res.json()) as Partial<MeInteractionsResponse>;
      if (activeEpoch !== epoch || userId !== activeUserId) return;

      if (!data.authenticated) {
        for (const id of chunk) pendingHydrateIds.delete(id);
        return;
      }

      const remoteBookmarks = new Set(
        Array.isArray(data.bookmarks) ? data.bookmarks : []
      );
      const remoteLikes = new Set(Array.isArray(data.likes) ? data.likes : []);

      let bookmarksChanged = false;
      let likesChanged = false;
      const nextBookmarks = new Set(bookmarkedIds);
      const nextLikes = new Set(likedIds);

      for (const id of chunk) {
        pendingHydrateIds.delete(id);
        hydratedIds.add(id);

        if (!inFlightBookmarks.has(id)) {
          const shouldBookmark = remoteBookmarks.has(id);
          if (shouldBookmark && !nextBookmarks.has(id)) {
            nextBookmarks.add(id);
            bookmarksChanged = true;
          } else if (!shouldBookmark && nextBookmarks.has(id)) {
            nextBookmarks.delete(id);
            bookmarksChanged = true;
          }
        }

        const shouldLike = remoteLikes.has(id);
        if (shouldLike && !nextLikes.has(id)) {
          nextLikes.add(id);
          likesChanged = true;
        } else if (!shouldLike && nextLikes.has(id)) {
          nextLikes.delete(id);
          likesChanged = true;
        }
      }

      if (bookmarksChanged || likesChanged) {
        if (bookmarksChanged) bookmarkedIds = nextBookmarks;
        if (likesChanged) likedIds = nextLikes;
        emitSnapshot();
      }
    } catch {
      if (activeEpoch === epoch) {
        for (const id of chunk) pendingHydrateIds.delete(id);
      }
    }
  }

  async function hydrateIds(rawIds: readonly number[]): Promise<void> {
    if (userId === null) return;
    const activeUserId = userId;
    const activeEpoch = epoch;

    const unseen: number[] = [];
    const seenInput = new Set<number>();
    for (const raw of rawIds) {
      const id = parsePositiveIntId(raw);
      if (
        id === null ||
        seenInput.has(id) ||
        hydratedIds.has(id) ||
        pendingHydrateIds.has(id)
      ) {
        continue;
      }
      seenInput.add(id);
      pendingHydrateIds.add(id);
      unseen.push(id);
    }

    if (unseen.length === 0) return;

    const chunks = chunkIds(unseen, ME_INTERACTIONS_MAX_IDS);
    await Promise.all(
      chunks.map((chunk) => hydrateChunk(chunk, activeUserId, activeEpoch))
    );
  }

  function seedBookmarkedIds(rawIds: readonly number[]): void {
    if (userId === null) return;
    let changed = false;
    const next = new Set(bookmarkedIds);
    for (const raw of rawIds) {
      const id = parsePositiveIntId(raw);
      if (id === null || inFlightBookmarks.has(id) || next.has(id)) continue;
      next.add(id);
      changed = true;
    }
    if (changed) {
      bookmarkedIds = next;
      emitSnapshot();
    }
  }

  async function applyBookmarkMutation(
    galleryId: number,
    targetBookmarked: boolean,
    previousBookmarked: boolean
  ): Promise<boolean | null> {
    if (userId === null) return null;
    const activeUserId = userId;
    const activeEpoch = epoch;

    inFlightBookmarks.add(galleryId);
    error = null;
    updateBookmarkedSet(galleryId, targetBookmarked);
    emitSnapshot();

    try {
      const res = await fetchImpl(`/api/me/bookmarks/${galleryId}`, {
        method: targetBookmarked ? "PUT" : "DELETE",
        credentials: "same-origin",
      });

      let payload: Partial<MeBookmarkMutationResponse> & { error?: string } = {};
      try {
        payload = (await res.json()) as Partial<MeBookmarkMutationResponse> & {
          error?: string;
        };
      } catch {
        payload = {};
      }

      if (activeEpoch !== epoch || userId !== activeUserId) {
        return null;
      }

      if (!res.ok) {
        updateBookmarkedSet(galleryId, previousBookmarked);
        error = safeAccountErrorCopy(payload.error);
        emitSnapshot();
        return null;
      }

      const confirmed =
        typeof payload.bookmarked === "boolean"
          ? payload.bookmarked
          : targetBookmarked;
      hydratedIds.add(galleryId);
      updateBookmarkedSet(galleryId, confirmed);
      emitSnapshot();

      const detail: InteractionChangeEventDetail = {
        galleryId,
        bookmarked: confirmed,
      };
      postBroadcastChange(activeUserId, detail);
      dispatchLocalChangeEvent(detail);
      return confirmed;
    } catch {
      if (activeEpoch === epoch && userId === activeUserId) {
        updateBookmarkedSet(galleryId, previousBookmarked);
        error = ACCOUNT_UNAVAILABLE_MESSAGE;
        emitSnapshot();
      }
      return null;
    } finally {
      inFlightBookmarks.delete(galleryId);
    }
  }

  async function toggleBookmark(rawGalleryId: number): Promise<boolean | null> {
    const galleryId = parsePositiveIntId(rawGalleryId);
    if (galleryId === null) return null;

    if (userId === null) {
      deps.onOpenAuthModal("login", { type: "bookmark", galleryId });
      return null;
    }

    if (inFlightBookmarks.has(galleryId)) {
      return null;
    }

    const previous = bookmarkedIds.has(galleryId);
    return applyBookmarkMutation(galleryId, !previous, previous);
  }

  async function handlePendingAction(
    action: PendingInteractionAction,
    loggedInUser: AuthUser
  ): Promise<void> {
    if (action.type !== "bookmark") return;
    const galleryId = parsePositiveIntId(action.galleryId);
    if (galleryId === null) return;

    setUser(loggedInUser.id, true);
    if (inFlightBookmarks.has(galleryId)) return;

    const previous = bookmarkedIds.has(galleryId);
    await applyBookmarkMutation(galleryId, true, previous);
  }

  function notifyInteractionChange(detail: InteractionChangeEventDetail): void {
    const galleryId = parsePositiveIntId(detail.galleryId);
    if (galleryId === null) return;
    const cleanDetail: InteractionChangeEventDetail = {
      galleryId,
      ...(typeof detail.bookmarked === "boolean"
        ? { bookmarked: detail.bookmarked }
        : {}),
      ...(typeof detail.liked === "boolean" ? { liked: detail.liked } : {}),
      ...(typeof detail.likeCount === "number" &&
      Number.isFinite(detail.likeCount)
        ? { likeCount: Math.max(0, Math.floor(detail.likeCount)) }
        : {}),
    };

    if (userId !== null) {
      applyDelta(cleanDetail);
      postBroadcastChange(userId, cleanDetail);
    }
    dispatchLocalChangeEvent(cleanDetail);
  }

  function applyBroadcastMessage(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Partial<InteractionBroadcastMessage>;
    if (msg.type !== "interaction-changed") return;
    if (userId === null || msg.userId !== userId) return;

    const galleryId = parsePositiveIntId(msg.galleryId);
    if (galleryId === null) return;

    const detail: InteractionChangeEventDetail = {
      galleryId,
      ...(typeof msg.bookmarked === "boolean"
        ? { bookmarked: msg.bookmarked }
        : {}),
      ...(typeof msg.liked === "boolean" ? { liked: msg.liked } : {}),
      ...(typeof msg.likeCount === "number" && Number.isFinite(msg.likeCount)
        ? { likeCount: Math.max(0, Math.floor(msg.likeCount)) }
        : {}),
    };
    applyDelta(detail);
    dispatchLocalChangeEvent(detail);
  }

  function applyWindowEvent(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    applyDelta(raw as InteractionChangeEventDetail);
  }

  return {
    getSnapshot(): InteractionsSnapshot {
      return { bookmarkedIds, likedIds, error };
    },
    setUser,
    hydrateIds,
    seedBookmarkedIds,
    toggleBookmark,
    handlePendingAction,
    notifyInteractionChange,
    applyBroadcastMessage,
    applyWindowEvent,
  };
}
