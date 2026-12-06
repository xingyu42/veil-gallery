import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FEED_SCROLL_CACHE_MAX_ENTRIES,
  FEED_SCROLL_CACHE_STORAGE_KEY,
  FEED_SCROLL_CACHE_TTL_MS,
  buildDiscoverFeedCacheKey,
  buildPopularFeedCacheKey,
  buildSearchFeedCacheKey,
  canonicalizeRelativeUrl,
  clearFeedScrollCache,
  consumePopRestoreEligibility,
  deleteFeedScrollSnapshot,
  installFeedNavigationTracker,
  markPopNavigationExpected,
  readFeedScrollSnapshot,
  resetFeedNavigationTrackerForTests,
  saveFeedScrollSnapshot,
  type FeedStorageLike,
} from "@/lib/feed-scroll-cache";

function createMemoryStorage(): FeedStorageLike & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function createThrowingStorage(): FeedStorageLike {
  return {
    getItem() {
      throw new Error("SecurityError: storage unavailable");
    },
    setItem() {
      throw new Error("QuotaExceededError: storage full");
    },
    removeItem() {
      throw new Error("SecurityError: storage unavailable");
    },
  };
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;

function installFakeWindow(options?: {
  pathname?: string;
  search?: string;
  navType?: "navigate" | "reload" | "back_forward";
  sessionStorage?: FeedStorageLike;
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const loc = {
    pathname: options?.pathname ?? "/",
    search: options?.search ?? "",
  };
  const storage = options?.sessionStorage ?? createMemoryStorage();
  const fakeWindow = {
    location: loc,
    sessionStorage: storage,
    performance: {
      getEntriesByType(type: string) {
        if (type !== "navigation") return [];
        return [{ type: options?.navType ?? "navigate" }];
      },
    },
    addEventListener(type: string, cb: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: EventListener) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(event: Event) {
      for (const cb of Array.from(listeners.get(event.type) ?? [])) {
        cb(event);
      }
      return true;
    },
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;
  return {
    storage,
    setUrl(pathname: string, search = "") {
      loc.pathname = pathname;
      loc.search = search;
    },
    firePopState(pathname?: string, search?: string) {
      if (pathname !== undefined) loc.pathname = pathname;
      if (search !== undefined) loc.search = search;
      for (const cb of Array.from(listeners.get("popstate") ?? [])) {
        cb({ type: "popstate" } as Event);
      }
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetFeedNavigationTrackerForTests();
  clearFeedScrollCache();
});

afterEach(() => {
  resetFeedNavigationTrackerForTests();
  clearFeedScrollCache();
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("feed-scroll-cache", () => {
  it("builds deterministic keys for discovery and search routes/filters", () => {
    expect(buildDiscoverFeedCacheKey()).toBe("discover:");
    expect(buildDiscoverFeedCacheKey(null)).toBe("discover:");
    expect(buildDiscoverFeedCacheKey("  XingYan  ")).toBe("discover:XingYan");

    const k1 = buildSearchFeedCacheKey({
      q: "  优香 ",
      category: "星颜社",
      tags: ["黑丝", "Cosplay"],
      sort: "latest",
    });
    const k2 = buildSearchFeedCacheKey({
      q: "优香",
      category: "星颜社",
      tags: ["黑丝", "Cosplay"],
      sort: "latest",
    });
    const k3 = buildSearchFeedCacheKey({
      q: "优香",
      category: "星颜社",
      tags: ["黑丝"],
      sort: "latest",
    });
    const k4 = buildSearchFeedCacheKey({
      q: "优香",
      category: "星颜社",
      tags: ["黑丝", "Cosplay"],
      sort: "images",
    });

    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k1).not.toBe(k4);

    expect(buildPopularFeedCacheKey({ window: "day" })).toBe("popular:day:");
    expect(
      buildPopularFeedCacheKey({ window: "day", period: "2026-12-05" })
    ).toBe("popular:day:2026-12-05");
    expect(buildPopularFeedCacheKey({ window: "week" })).toBe("popular:week:");
  });

  it("canonicalizes %20 vs + query encoding and parameter ordering so multi-word POP restore matches reliably", () => {
    expect(canonicalizeRelativeUrl("/search?q=Yang%20Chenchen")).toBe(
      canonicalizeRelativeUrl("/search?q=Yang+Chenchen")
    );
    expect(
      canonicalizeRelativeUrl("/search?sort=latest&q=Yang%20Chenchen&tag=Cosplay")
    ).toBe(
      canonicalizeRelativeUrl("/search?q=Yang+Chenchen&tag=Cosplay&sort=latest")
    );
    expect(canonicalizeRelativeUrl("/?category=XingYan%20Studio")).toBe(
      canonicalizeRelativeUrl("/?category=XingYan+Studio")
    );

    const env = installFakeWindow({
      pathname: "/search",
      search: "?q=Yang%20Chenchen",
      navType: "navigate",
    });
    installFeedNavigationTracker();

    // Popstate has %20 while SearchClient expected URL uses URLSearchParams (+)
    env.firePopState("/search", "?q=Yang%20Chenchen");
    expect(consumePopRestoreEligibility("/search?q=Yang+Chenchen")).toBe("restore");

    // Reverse: markPopNavigationExpected with + and consume with %20
    markPopNavigationExpected("/search?q=Yang+Chenchen&sort=images");
    expect(
      consumePopRestoreEligibility("/search?sort=images&q=Yang%20Chenchen")
    ).toBe("restore");
  });

  it("is strictly SSR-safe when window is undefined and no storage is injected", () => {
    delete (globalThis as Record<string, unknown>).window;

    expect(
      saveFeedScrollSnapshot("discover:", {
        scrollY: 800,
        state: { items: [1, 2], offset: 2 },
      })
    ).toBe(false);
    expect(readFeedScrollSnapshot("discover:")).toBeNull();
    expect(() => deleteFeedScrollSnapshot("discover:")).not.toThrow();
    expect(() => clearFeedScrollCache()).not.toThrow();
    expect(consumePopRestoreEligibility("/")).toBe("discard");
  });

  it("enforces LRU capacity of 5 entries across memory and sessionStorage, refreshing recency on read", () => {
    expect(FEED_SCROLL_CACHE_MAX_ENTRIES).toBe(5);
    const storage = createMemoryStorage();
    const baseNow = 1_700_000_000_000;

    for (let i = 1; i <= 5; i++) {
      saveFeedScrollSnapshot(
        `discover:cat-${i}`,
        { scrollY: i * 100, state: { ids: [i] } },
        { storage, now: baseNow + i * 1000 }
      );
    }

    // Touch cat-1 so cat-2 becomes least-recently-used
    const hit1 = readFeedScrollSnapshot<{ ids: number[] }>("discover:cat-1", {
      storage,
      now: baseNow + 6000,
    });
    expect(hit1?.scrollY).toBe(100);
    expect(hit1?.state).toEqual({ ids: [1] });

    // Insert 6th entry -> should evict cat-2 (oldest untouched), keeping cat-1 and cat-3..6
    saveFeedScrollSnapshot(
      "discover:cat-6",
      { scrollY: 600, state: { ids: [6] } },
      { storage, now: baseNow + 7000 }
    );

    expect(
      readFeedScrollSnapshot("discover:cat-2", { storage, now: baseNow + 8000 })
    ).toBeNull();
    expect(
      readFeedScrollSnapshot("discover:cat-1", { storage, now: baseNow + 8000 })
        ?.scrollY
    ).toBe(100);
    expect(
      readFeedScrollSnapshot("discover:cat-6", { storage, now: baseNow + 8000 })
        ?.scrollY
    ).toBe(600);

    // Clear in-memory layer only and verify sessionStorage still hydrates the 5 surviving entries
    clearFeedScrollCache({ storage: null });
    expect(
      readFeedScrollSnapshot("discover:cat-2", { storage, now: baseNow + 8500 })
    ).toBeNull();
    expect(
      readFeedScrollSnapshot<{ ids: number[] }>("discover:cat-6", {
        storage,
        now: baseNow + 8500,
      })?.state
    ).toEqual({ ids: [6] });
  });

  it("expires entries after 10 minutes TTL and prunes them cleanly", () => {
    expect(FEED_SCROLL_CACHE_TTL_MS).toBe(10 * 60 * 1000);
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;

    saveFeedScrollSnapshot(
      "discover:",
      { scrollY: 1240, state: { offset: 48 } },
      { storage, now: t0 }
    );

    // Just before TTL -> still valid
    const beforeExpiry = readFeedScrollSnapshot<{ offset: number }>(
      "discover:",
      {
        storage,
        now: t0 + FEED_SCROLL_CACHE_TTL_MS - 1,
      }
    );
    expect(beforeExpiry).not.toBeNull();
    expect(beforeExpiry?.scrollY).toBe(1240);
    expect(beforeExpiry?.state.offset).toBe(48);

    // Past TTL -> expired and evicted
    const afterExpiry = readFeedScrollSnapshot("discover:", {
      storage,
      now: t0 + FEED_SCROLL_CACHE_TTL_MS + 1,
    });
    expect(afterExpiry).toBeNull();

    // Also evicted from sessionStorage
    clearFeedScrollCache({ storage: null });
    expect(
      readFeedScrollSnapshot("discover:", {
        storage,
        now: t0 + FEED_SCROLL_CACHE_TTL_MS + 2,
      })
    ).toBeNull();
  });

  it("degrades gracefully to memory when sessionStorage throws or holds corrupted JSON", () => {
    const throwing = createThrowingStorage();
    const now = 1_700_000_000_000;

    expect(() =>
      saveFeedScrollSnapshot(
        "discover:",
        { scrollY: 420, state: { page: 2 } },
        { storage: throwing, now }
      )
    ).not.toThrow();

    // Still readable from memory layer despite throwing storage
    const fromMem = readFeedScrollSnapshot<{ page: number }>("discover:", {
      storage: throwing,
      now: now + 1000,
    });
    expect(fromMem?.scrollY).toBe(420);
    expect(fromMem?.state).toEqual({ page: 2 });

    // Corrupted JSON in storage returns null instead of throwing
    clearFeedScrollCache({ storage: null });
    const corruptStorage = createMemoryStorage();
    corruptStorage.store.set(FEED_SCROLL_CACHE_STORAGE_KEY, "{not-valid-json");
    expect(
      readFeedScrollSnapshot("discover:", { storage: corruptStorage, now })
    ).toBeNull();
  });

  it("allows restore only on POP navigation matching the route, and discards on fresh navigate or reload", () => {
    // 1. Fresh navigate -> discard
    const env = installFakeWindow({ pathname: "/", search: "", navType: "navigate" });
    installFeedNavigationTracker();
    expect(consumePopRestoreEligibility("/")).toBe("discard");

    // 2. Popstate fires for "/" -> restore once, then consumed
    env.firePopState("/", "");
    expect(consumePopRestoreEligibility("/")).toBe("restore");
    expect(consumePopRestoreEligibility("/")).toBe("discard");

    // 3. Popstate fires for "/search?q=a", but checked against "/search?q=b" -> discard
    env.firePopState("/search", "?q=a");
    expect(consumePopRestoreEligibility("/search?q=b")).toBe("discard");

    // 4. Reload navigation ALWAYS discards even if pop was marked
    installFakeWindow({ pathname: "/", search: "", navType: "reload" });
    installFeedNavigationTracker();
    markPopNavigationExpected("/");
    expect(consumePopRestoreEligibility("/")).toBe("discard");

    // 5. Browser back_forward hard navigation allows restore once
    installFakeWindow({ pathname: "/search", search: "?q=447", navType: "back_forward" });
    installFeedNavigationTracker();
    expect(consumePopRestoreEligibility("/search?q=447")).toBe("restore");
    expect(consumePopRestoreEligibility("/search?q=447")).toBe("discard");

    // 6. After an initial reload is discarded, subsequent in-session POP navigation still restores
    const reloaded = installFakeWindow({ pathname: "/", search: "", navType: "reload" });
    installFeedNavigationTracker();
    expect(consumePopRestoreEligibility("/")).toBe("discard");
    reloaded.setUrl("/gallery/447", "");
    reloaded.firePopState("/", "");
    expect(consumePopRestoreEligibility("/")).toBe("restore");
    expect(consumePopRestoreEligibility("/")).toBe("discard");
  });
});
