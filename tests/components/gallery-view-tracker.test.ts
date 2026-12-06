import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import type { AuthContextValue } from "@/components/AuthProvider";

const mocks = vi.hoisted(() => ({
  useTestHarness: false,
  authContextValue: undefined as AuthContextValue | null | undefined,
  refs: [] as Array<{ current: unknown }>,
  refCursor: 0,
  effects: [] as Array<{ deps: unknown[] | undefined }>,
  effectCursor: 0,
  pendingEffects: [] as Array<() => void | (() => void)>,
}));

vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  (globalThis as Record<string, unknown>).React = original;

  return {
    ...original,
    useContext(context: Parameters<typeof original.useContext>[0]) {
      if (mocks.useTestHarness) {
        return mocks.authContextValue ?? null;
      }
      return original.useContext(context);
    },
    useRef<T>(initial: T) {
      if (!mocks.useTestHarness) {
        return original.useRef(initial);
      }
      const idx = mocks.refCursor++;
      if (!(idx in mocks.refs)) {
        mocks.refs[idx] = { current: initial };
      }
      return mocks.refs[idx] as { current: T };
    },
    useEffect(
      effect: () => void | (() => void),
      deps?: readonly unknown[]
    ) {
      if (!mocks.useTestHarness) {
        return original.useEffect(effect, deps);
      }
      const idx = mocks.effectCursor++;
      const prev = mocks.effects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed =
        !prev ||
        !nextDeps ||
        !prev.deps ||
        nextDeps.length !== prev.deps.length ||
        nextDeps.some((d, i) => !Object.is(d, prev.deps![i]));
      mocks.effects[idx] = { deps: nextDeps };
      if (changed) {
        mocks.pendingEffects.push(effect);
      }
    },
  };
});

import { AuthContext } from "@/components/AuthProvider";
import GalleryViewTracker from "@/components/GalleryViewTracker";

function makeMember(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "Reader_07",
    role: "member",
    mustChangePassword: false,
    hasEmail: false,
    emailMasked: null,
    historyPaused: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeAuthValue(
  overrides: Partial<AuthContextValue> = {}
): AuthContextValue {
  return {
    user: null,
    authenticated: false,
    loading: false,
    emailEnabled: false,
    registrationPaused: false,
    authModalOpen: false,
    authModalTab: "login",
    pendingAction: null,
    openAuthModal: () => {},
    closeAuthModal: () => {},
    setAuthModalTab: () => {},
    refreshSession: async () => null,
    setAuthenticatedUser: () => {},
    logout: async () => true,
    registerPendingActionHandler: () => () => {},
    completeAuthSuccess: async () => {},
    ...overrides,
  };
}

function createMemorySessionStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: vi.fn((key: string) => map.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      map.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      map.delete(key);
    }),
    clear: vi.fn(() => {
      map.clear();
    }),
    key: vi.fn(() => null),
    get length() {
      return map.size;
    },
  };
}

function resetMountedInstance() {
  mocks.refs = [];
  mocks.effects = [];
  mocks.refCursor = 0;
  mocks.effectCursor = 0;
  mocks.pendingEffects = [];
}

function renderWithEffects(
  props: {
    id: number;
    title: string;
    coverId: number;
    category: string | null;
    imageCount: number;
  },
  authValue: AuthContextValue | null
) {
  mocks.useTestHarness = true;
  mocks.authContextValue = authValue;
  mocks.refCursor = 0;
  mocks.effectCursor = 0;
  mocks.pendingEffects = [];

  try {
    const out = GalleryViewTracker(props);
    for (const effect of mocks.pendingEffects) {
      effect();
    }
    return out;
  } finally {
    mocks.useTestHarness = false;
  }
}

const DEFAULT_PROPS = {
  id: 447,
  title: "[XingYan] Vol.447 Model",
  coverId: 9001,
  category: "XingYan",
  imageCount: 70,
};

const ORIG_FETCH = globalThis.fetch;
const ORIG_SESSION_STORAGE = (globalThis as { sessionStorage?: unknown })
  .sessionStorage;

beforeEach(() => {
  vi.clearAllMocks();
  resetMountedInstance();
});

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  if (ORIG_SESSION_STORAGE === undefined) {
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  } else {
    (globalThis as { sessionStorage?: unknown }).sessionStorage =
      ORIG_SESSION_STORAGE;
  }
});

describe("GalleryViewTracker", () => {
  it("renders null cleanly during SSR both outside and inside AuthContext.Provider", () => {
    expect(renderToStaticMarkup(createElement(GalleryViewTracker, DEFAULT_PROPS))).toBe(
      ""
    );

    const memberHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            user: makeMember(),
          }),
        },
        createElement(GalleryViewTracker, DEFAULT_PROPS)
      )
    );
    expect(memberHtml).toBe("");
  });

  it("keeps sending only /api/view/gallery for Visitors without calling /api/me/history", () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const storage = createMemorySessionStorage();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = storage;

    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({ authenticated: false, user: null })
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith("/api/view/gallery", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(DEFAULT_PROPS),
    });
    expect(storage.map.has("vg:pv:447")).toBe(true);
    expect(
      [...storage.map.keys()].some((k) => k.startsWith("vg:hist:"))
    ).toBe(false);
  });

  it("skips /api/me/history when Member has historyPaused=true, and records once when unpaused", () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const storage = createMemorySessionStorage();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = storage;

    // 1. Mount as Member with historyPaused=true
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 9, historyPaused: true }),
      })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0]).toBe("/api/view/gallery");
    expect(storage.map.has("vg:hist:9:447")).toBe(false);

    // 2. User unpauses history -> records /api/me/history/447 once
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 9, historyPaused: false }),
      })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/api/me/history/447", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
    });
    expect(storage.map.get("vg:hist:9:447")).toBe("1");
  });

  it("records history when auth transitions Visitor -> Member, dedupes per (user.id, id) in sessionStorage, and allows another user in same tab", () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const storage = createMemorySessionStorage();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = storage;

    // Initially loading as Visitor
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({ authenticated: false, user: null, loading: true })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0]).toBe("/api/view/gallery");

    // Auth resolves to Member id=7
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 7, historyPaused: false }),
        loading: false,
      })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/api/me/history/447", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
    });
    expect(storage.map.get("vg:hist:7:447")).toBe("1");

    // Soft-navigate away and remount as same Member id=7 -> deduped by sessionStorage
    resetMountedInstance();
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 7, historyPaused: false }),
      })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Switch account in same tab to Member id=8 -> records for user 8 without duplicating PV
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 8, historyPaused: false }),
      })
    );
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(fetchSpy).toHaveBeenNthCalledWith(3, "/api/me/history/447", {
      method: "POST",
      keepalive: true,
      credentials: "same-origin",
    });
    expect(storage.map.get("vg:hist:8:447")).toBe("1");
  });

  it("dedupes via in-memory ref when sessionStorage throws and silently ignores network failures", async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new Error("network offline"));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("SecurityError");
      },
    };

    const memberAuth = makeAuthValue({
      authenticated: true,
      user: makeMember({ id: 12, historyPaused: false }),
    });

    renderWithEffects(DEFAULT_PROPS, memberAuth);
    // Re-render with fresh user object reference (same id & historyPaused=false) -> deduped via ref
    renderWithEffects(
      DEFAULT_PROPS,
      makeAuthValue({
        authenticated: true,
        user: makeMember({ id: 12, historyPaused: false }),
      })
    );

    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual([
      "/api/view/gallery",
      "/api/me/history/447",
    ]);
  });

  it("stays client-safe and strictly gallery-level with zero image index tracking", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/GalleryViewTracker.tsx"),
      "utf8"
    );
    expect(src.startsWith('"use client";')).toBe(true);
    expect(src).not.toMatch(
      /from\s+["'](?:@\/lib\/(?:db|redis|auth-|account-schema|email-resend)|next\/server|node:)/
    );
    expect(src).not.toMatch(/last_image_index|imageIndex|scrollY|lightbox/i);
    expect(src).not.toMatch(/Neon|Postgres|Redis|源站|数据库|索引|已上传图片|Cookie/);
  });
});
