import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
} from "@/lib/account-types";
import { createInteractionsStore } from "@/lib/interactions-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("interactions-client", () => {
  const originalWindow = globalThis.window;
  const originalBroadcastChannel = globalThis.BroadcastChannel;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalBroadcastChannel === undefined) {
      delete (globalThis as Record<string, unknown>).BroadcastChannel;
    } else {
      globalThis.BroadcastChannel = originalBroadcastChannel;
    }
  });

  it("keeps src/lib/interactions-client.ts free of server-only modules and Node builtins", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/lib/interactions-client.ts"),
      "utf8"
    );
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/from\s+["']next\/server["']/);
    expect(src).not.toMatch(/from\s+["']@\/lib\/(?:db|redis|auth-|account-schema|email-resend)/);
  });

  it("skips hydration fetches for Visitors and chunks/deduplicates up to 50 IDs per batch for Members", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const qs = new URL(url, "http://localhost:3000").searchParams.get("ids") ?? "";
      const ids = qs.split(",").map(Number);
      return jsonResponse({
        authenticated: true,
        bookmarks: ids.filter((id) => id % 2 === 0),
        likes: ids.filter((id) => id === 3 || id === 55),
      });
    });

    const snapshots: Array<Set<number>> = [];
    const store = createInteractionsStore({
      fetchImpl: fetchMock,
      onOpenAuthModal: vi.fn(),
      onChange: (snap) => snapshots.push(new Set(snap.bookmarkedIds)),
    });

    // Visitor: zero fetches
    await store.hydrateIds([1, 2, 3]);
    expect(fetchMock).not.toHaveBeenCalled();

    // Member login: chunks 120 IDs into 50 + 50 + 20
    store.setUser(7);
    const ids120 = Array.from({ length: 120 }, (_, i) => i + 1);
    await store.hydrateIds(ids120);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]![0]).toContain(
      `/api/me/interactions?ids=${Array.from({ length: 50 }, (_, i) => i + 1).join(",")}`
    );
    expect(fetchMock.mock.calls[1]![0]).toContain(
      `/api/me/interactions?ids=${Array.from({ length: 50 }, (_, i) => i + 51).join(",")}`
    );
    expect(fetchMock.mock.calls[2]![0]).toContain(
      `/api/me/interactions?ids=${Array.from({ length: 20 }, (_, i) => i + 101).join(",")}`
    );

    expect(store.getSnapshot().bookmarkedIds.has(2)).toBe(true);
    expect(store.getSnapshot().bookmarkedIds.has(120)).toBe(true);
    expect(store.getSnapshot().bookmarkedIds.has(1)).toBe(false);
    expect(store.getSnapshot().likedIds.has(3)).toBe(true);
    expect(store.getSnapshot().likedIds.has(55)).toBe(true);

    // Calling again with already-hydrated IDs performs 0 fetches
    await store.hydrateIds([1, 2, 50, 120]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("prompts AuthModal for Visitor bookmark clicks and replays pending bookmark after login", async () => {
    const openAuthModal = vi.fn();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ galleryId: 447, bookmarked: true })
    );
    const postedMessages: unknown[] = [];
    const dispatchedEvents: CustomEvent[] = [];

    class MockBroadcastChannel {
      name: string;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(msg: unknown) {
        postedMessages.push({ channel: this.name, msg });
      }
      close() {}
    }

    const store = createInteractionsStore({
      fetchImpl: fetchMock,
      onOpenAuthModal: openAuthModal,
      onChange: vi.fn(),
      createBroadcastChannel: (name) =>
        new MockBroadcastChannel(name) as unknown as BroadcastChannel,
      dispatchWindowEvent: (event) => {
        dispatchedEvents.push(event as CustomEvent);
      },
    });

    // Visitor click queues bookmark intent without fetching
    await store.toggleBookmark(447);
    expect(openAuthModal).toHaveBeenCalledWith("login", {
      type: "bookmark",
      galleryId: 447,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Pending action replay after login
    await store.handlePendingAction(
      { type: "bookmark", galleryId: 447 },
      {
        id: 9,
        username: "Member9",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      }
    );

    expect(fetchMock).toHaveBeenCalledWith("/api/me/bookmarks/447", {
      method: "PUT",
      credentials: "same-origin",
    });
    expect(store.getSnapshot().bookmarkedIds.has(447)).toBe(true);
    expect(postedMessages).toEqual([
      {
        channel: INTERACTIONS_BROADCAST_CHANNEL,
        msg: {
          type: "interaction-changed",
          userId: 9,
          galleryId: 447,
          bookmarked: true,
        },
      },
    ]);
    expect(dispatchedEvents).toHaveLength(1);
    expect(dispatchedEvents[0]!.type).toBe(INTERACTION_CHANGE_EVENT);
    expect(dispatchedEvents[0]!.detail).toEqual({
      galleryId: 447,
      bookmarked: true,
    });
  });

  it("performs optimistic toggleBookmark, rolls back on server failure, and resets cleanly on logout/user switch", async () => {
    let resolvePut!: (res: Response) => void;
    const putPromise = new Promise<Response>((resolve) => {
      resolvePut = resolve;
    });

    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(putPromise)
      .mockResolvedValueOnce(
        jsonResponse({ error: "账号服务暂时繁忙，请稍后再试" }, 503)
      );

    const store = createInteractionsStore({
      fetchImpl: fetchMock,
      onOpenAuthModal: vi.fn(),
      onChange: vi.fn(),
    });

    store.setUser(12);

    // Optimistically bookmarked before fetch settles
    const togglePromise = store.toggleBookmark(88);
    expect(store.getSnapshot().bookmarkedIds.has(88)).toBe(true);

    resolvePut(jsonResponse({ galleryId: 88, bookmarked: true }));
    await togglePromise;
    expect(store.getSnapshot().bookmarkedIds.has(88)).toBe(true);
    expect(store.getSnapshot().error).toBeNull();

    // Unbookmark fails with 503 -> rolls back to bookmarked=true
    await store.toggleBookmark(88);
    expect(store.getSnapshot().bookmarkedIds.has(88)).toBe(true);
    expect(store.getSnapshot().error).toBe("账号服务暂时繁忙，请稍后再试");

    // Incoming BroadcastChannel message from same user updates state + emits local event
    const localEvents: CustomEvent[] = [];
    const postedBroadcasts: unknown[] = [];
    class SyncBroadcastChannel {
      name: string;
      constructor(name: string) {
        this.name = name;
      }
      postMessage(msg: unknown) {
        postedBroadcasts.push(msg);
      }
      close() {}
    }
    const store2 = createInteractionsStore({
      fetchImpl: fetchMock,
      onOpenAuthModal: vi.fn(),
      onChange: vi.fn(),
      createBroadcastChannel: (name) =>
        new SyncBroadcastChannel(name) as unknown as BroadcastChannel,
      dispatchWindowEvent: (e) => localEvents.push(e as CustomEvent),
    });
    store2.setUser(12);
    store2.applyBroadcastMessage({
      type: "interaction-changed",
      userId: 12,
      galleryId: 77,
      bookmarked: true,
      liked: true,
      likeCount: 9,
    });
    expect(store2.getSnapshot().bookmarkedIds.has(77)).toBe(true);
    expect(store2.getSnapshot().likedIds.has(77)).toBe(true);
    expect(localEvents).toHaveLength(1);
    expect(localEvents[0]!.detail).toEqual({
      galleryId: 77,
      bookmarked: true,
      liked: true,
      likeCount: 9,
    });

    // External notifyInteractionChange syncs store + broadcasts + emits local event
    store2.notifyInteractionChange({
      galleryId: 78,
      liked: true,
      likeCount: 15,
    });
    expect(store2.getSnapshot().likedIds.has(78)).toBe(true);
    expect(postedBroadcasts).toEqual([
      {
        type: "interaction-changed",
        userId: 12,
        galleryId: 78,
        liked: true,
        likeCount: 15,
      },
    ]);
    expect(localEvents[1]!.detail).toEqual({
      galleryId: 78,
      liked: true,
      likeCount: 15,
    });

    // Different user broadcast is ignored
    store2.applyBroadcastMessage({
      type: "interaction-changed",
      userId: 999,
      galleryId: 55,
      bookmarked: true,
    });
    expect(store2.getSnapshot().bookmarkedIds.has(55)).toBe(false);

    // Logout clears state
    store.setUser(null);
    expect(store.getSnapshot().bookmarkedIds.size).toBe(0);
    expect(store.getSnapshot().likedIds.size).toBe(0);
    expect(store.getSnapshot().error).toBeNull();
  });
});
