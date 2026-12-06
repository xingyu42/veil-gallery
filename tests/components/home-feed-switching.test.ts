import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContextValue } from "@/components/AuthProvider";
import type { CategoryItem, GalleryListItem, Paginated } from "@/lib/types";

interface HookSlot<T = unknown> {
  value: T;
  setter?: (action: T | ((prev: T) => T)) => void;
}

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup?: (() => void) | void;
  create: () => (() => void) | void;
  dirty: boolean;
}

interface MemoSlot<T = unknown> {
  value: T;
  deps: readonly unknown[] | undefined;
}

const harness = vi.hoisted(() => ({
  enabled: false,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  memoSlots: [] as MemoSlot[],
  memoCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  needsRerender: false,
  transitionCalls: 0,
  authValue: null as AuthContextValue | null,
  seedBookmarkedIds: vi.fn(),
  savedCollection: {
    items: [] as GalleryListItem[],
    itemsRef: { current: [] as GalleryListItem[] },
    loading: false,
    loadingMore: false,
    error: null as string | null,
    loadMoreError: null as string | null,
    hasMore: false,
    sentinelRef: { current: null },
    removeItem: vi.fn(),
    reload: vi.fn(),
    loadMore: vi.fn(),
  },
}));

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  (globalThis as Record<string, unknown>).React = original;

  return {
    ...original,
    useState<S>(initial: S | (() => S)) {
      if (!harness.enabled) return original.useState(initial);
      const idx = harness.stateCursor++;
      if (!(idx in harness.stateSlots)) {
        const initialValue =
          typeof initial === "function" ? (initial as () => S)() : initial;
        const slot: HookSlot<S> = { value: initialValue };
        slot.setter = (action: S | ((prev: S) => S)) => {
          const nextValue =
            typeof action === "function"
              ? (action as (prev: S) => S)(slot.value)
              : action;
          if (!Object.is(nextValue, slot.value)) {
            slot.value = nextValue;
            harness.needsRerender = true;
          }
        };
        harness.stateSlots[idx] = slot as HookSlot;
      }
      const slot = harness.stateSlots[idx] as HookSlot<S>;
      return [slot.value, slot.setter!] as const;
    },
    useRef<T>(initial: T) {
      if (!harness.enabled) return original.useRef(initial);
      const idx = harness.refCursor++;
      if (!(idx in harness.refSlots)) {
        harness.refSlots[idx] = { current: initial };
      }
      return harness.refSlots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[]
    ): T {
      if (!harness.enabled) return original.useCallback(fn, deps);
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        harness.memoSlots[idx] = { value: fn, deps: [...deps] };
        return fn;
      }
      return prev.value;
    },
    useTransition() {
      if (!harness.enabled) return original.useTransition();
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<(cb: () => void) => void> | undefined;
      if (!prev) {
        const startTransition = (callback: () => void) => {
          harness.transitionCalls += 1;
          callback();
        };
        harness.memoSlots[idx] = { value: startTransition, deps: [] };
        return [false, startTransition] as const;
      }
      return [false, prev.value] as const;
    },
    useEffect(create: () => (() => void) | void, deps?: readonly unknown[]) {
      if (!harness.enabled) return original.useEffect(create, deps);
      const idx = harness.passiveCursor++;
      const prev = harness.passiveEffects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed = !prev || depsChanged(prev.deps, nextDeps);
      harness.passiveEffects[idx] = {
        deps: nextDeps,
        cleanup: prev?.cleanup,
        create,
        dirty: changed,
      };
    },
  };
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: () => harness.authValue,
}));

vi.mock("@/components/InteractionsProvider", () => ({
  useInteractions: () => ({
    seedBookmarkedIds: harness.seedBookmarkedIds,
  }),
}));

vi.mock("@/lib/use-me-collection", () => ({
  useMeCollection: () => harness.savedCollection,
}));

vi.mock("@/components/InfiniteGalleries", () => ({
  default: ({
    initial,
    category,
  }: {
    initial: Paginated<GalleryListItem>;
    category?: string;
  }) =>
    createElement("div", {
      "data-infinite-galleries": "true",
      "data-category": category ?? "__latest__",
      "data-ids": initial.items.map((item) => item.id).join(","),
    }),
}));

vi.mock("@/components/MasonryGrid", () => ({
  MASONRY_GRID_CLASS_BY_DENSITY: {
    default:
      "grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 min-[1360px]:grid-cols-5",
  },
  default: ({ items }: { items: GalleryListItem[] }) =>
    createElement("div", {
      "data-masonry-grid": "true",
      "data-count": String(items.length),
    }),
}));

vi.mock("@/components/HomeCategoryPicker", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("div", {
      "data-home-category-picker": "true",
      "data-mode": String(props.mode ?? ""),
      "data-active-category": String(props.activeCategory ?? ""),
    }),
}));

import HomeCategoryPicker from "@/components/HomeCategoryPicker";
import HomeFeed from "@/components/HomeFeed";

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

function makeGallery(id: number, category: string): GalleryListItem {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category,
    image_count: 20,
    uploaded_images: 20,
    status: "ready",
    updated_at: "2026-10-05T00:00:00.000Z",
    cover: { image_id: 1000 + id, width: 1200, height: 1600, orientation: "portrait" },
  };
}

function makePage(items: GalleryListItem[]): Paginated<GalleryListItem> {
  return {
    items,
    total: items.length,
    limit: 24,
    offset: 0,
    has_next: false,
  };
}

const TEN_CATEGORIES: CategoryItem[] = [
  { name: "Xiuren", gallery_count: 1420 },
  { name: "Cosplay", gallery_count: 380 },
  { name: "XingYan", gallery_count: 512 },
  { name: "YouMi", gallery_count: 295 },
  { name: "MyGirl", gallery_count: 210 },
  { name: "IMiss", gallery_count: 188 },
  { name: "XiaoYu", gallery_count: 164 },
  { name: "HuaYan", gallery_count: 140 },
  { name: "BoLoli", gallery_count: 112 },
  { name: "MFStar", gallery_count: 98 },
];

function resetHarness() {
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.memoSlots = [];
  harness.memoCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.needsRerender = false;
  harness.transitionCalls = 0;
  harness.authValue = makeAuthValue();
}

function renderHomeFeed(props: Parameters<typeof HomeFeed>[0]): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 8; pass += 1) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = HomeFeed(props) as ReactElement;

      for (const eff of harness.passiveEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }
      if (!harness.needsRerender) break;
    }
    return tree;
  } finally {
    harness.enabled = false;
  }
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<ReactElement<Record<string, unknown>>> = []
): Array<ReactElement<Record<string, unknown>>> {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, acc);
    }
    return acc;
  }
  if (!isValidElement(node)) return acc;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) {
    acc.push(el);
  }
  findElements(el.props.children as ReactNode, predicate, acc);
  return acc;
}

function getNavButtonByText(tree: ReactElement, label: string) {
  const buttons = findElements(tree, (el) => {
    if (el.type !== "button") return false;
    const html = renderToStaticMarkup(el);
    return html.includes(`>${label}<`);
  });
  expect(buttons.length, `expected button "${label}"`).toBeGreaterThanOrEqual(1);
  return buttons[0]!;
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_FETCH = globalThis.fetch;

function installFakeWindow(initialPath = "/") {
  const listeners = new Map<string, Set<EventListener>>();
  const pushedPaths: string[] = [];
  const loc = { pathname: "/", search: "" };

  const applyUrl = (url: string) => {
    const qIdx = url.indexOf("?");
    if (qIdx >= 0) {
      loc.pathname = url.slice(0, qIdx);
      loc.search = url.slice(qIdx);
    } else {
      loc.pathname = url;
      loc.search = "";
    }
  };
  applyUrl(initialPath);

  const fakeWindow = {
    location: loc,
    history: {
      pushState(_state: unknown, _title: string, url: string) {
        pushedPaths.push(url);
        applyUrl(url);
      },
    },
    addEventListener(type: string, cb: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: EventListener) {
      listeners.get(type)?.delete(cb);
    },
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    pushedPaths,
    triggerPopState(url: string) {
      applyUrl(url);
      for (const cb of Array.from(listeners.get("popstate") ?? [])) {
        cb({} as Event);
      }
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
  vi.useRealTimers();
  globalThis.fetch = ORIG_FETCH;
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("HomeFeed in-place category picker & smooth debounced switching", () => {
  it("delegates extra categories to HomeCategoryPicker and never renders the legacy in-flow #home-all-categories-panel", () => {
    installFakeWindow("/");
    const props = {
      initialPage: makePage([makeGallery(1, "Xiuren")]),
      initialError: null,
      categories: TEN_CATEGORIES,
      featuredTags: [],
    };

    const tree = renderHomeFeed(props);
    const picker = findElements(tree, (el) => el.type === HomeCategoryPicker);
    expect(picker).toHaveLength(1);

    const html = renderToStaticMarkup(tree);
    expect(html).not.toContain('id="home-all-categories-panel"');
  });

  it("debounces rapid category switches by 150ms, keeps the previous feed mounted (no skeleton flash) while fetching, and commits via startTransition", async () => {
    const win = installFakeWindow("/");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => makePage([makeGallery(202, "Cosplay")]),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      initialPage: makePage([makeGallery(101, "Xiuren")]),
      initialError: null,
      categories: TEN_CATEGORIES,
      featuredTags: [],
    };

    let tree = renderHomeFeed(props);

    // Click Xiuren then 60ms later click Cosplay -> Xiuren fetch must be debounced away
    (getNavButtonByText(tree, "Xiuren").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    expect(win.pushedPaths).toEqual(["/?category=Xiuren"]);
    expect(fetchMock).not.toHaveBeenCalled();

    // During pending switch, previous feed stays mounted (NO skeleton flash!)
    const pendingHtml1 = renderToStaticMarkup(tree);
    expect(pendingHtml1).toContain('data-infinite-galleries="true"');
    expect(pendingHtml1).toContain('data-ids="101"');
    expect(pendingHtml1).toContain('aria-busy="true"');
    expect(pendingHtml1).not.toContain('aria-label="正在加载图集"');

    vi.advanceTimersByTime(60);
    expect(fetchMock).not.toHaveBeenCalled();

    (getNavButtonByText(tree, "Cosplay").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    expect(win.pushedPaths).toEqual(["/?category=Xiuren", "/?category=Cosplay"]);

    vi.advanceTimersByTime(149);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "/api/galleries?limit=24&offset=0&category=Cosplay"
    );

    tree = renderHomeFeed(props);
    expect(harness.transitionCalls).toBeGreaterThanOrEqual(1);
    const settledHtml = renderToStaticMarkup(tree);
    expect(settledHtml).toContain('data-category="Cosplay"');
    expect(settledHtml).toContain('data-ids="202"');
    expect(settledHtml).not.toContain('aria-busy="true"');

    // Switching back to 最新 uses cached retryPage immediately via startTransition with zero fetch
    const prevTransitions = harness.transitionCalls;
    (getNavButtonByText(tree, "最新").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(harness.transitionCalls).toBeGreaterThan(prevTransitions);
    expect(win.pushedPaths[win.pushedPaths.length - 1]).toBe("/");
    expect(renderToStaticMarkup(tree)).toContain('data-ids="101"');
  });

  it("cancels pending category debounce & aborts in-flight requests when switching to 已收藏, and shows friendly error on failed switch", async () => {
    const win = installFakeWindow("/");
    harness.authValue = makeAuthValue({
      authenticated: true,
      user: {
        id: 7,
        username: "Member07",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });

    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return Promise.resolve({
        ok: false,
        json: async () => ({ error: "Too Many Requests" }),
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      initialPage: makePage([makeGallery(101, "Xiuren")]),
      initialError: null,
      categories: TEN_CATEGORIES,
      featuredTags: [],
    };

    let tree = renderHomeFeed(props);

    // Click category, then immediately switch to 已收藏 before 150ms debounce fires
    (getNavButtonByText(tree, "Xiuren").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    (getNavButtonByText(tree, "已收藏").props.onClick as () => void)();
    tree = renderHomeFeed(props);

    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(win.pushedPaths[win.pushedPaths.length - 1]).toBe("/?tab=saved");
    expect(renderToStaticMarkup(tree)).toContain("还没有收藏图集");

    // Select Cosplay -> after 150ms fails -> shows friendly error alert (never stale Xiuren items)
    (getNavButtonByText(tree, "Cosplay").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    await vi.advanceTimersByTimeAsync(150);
    tree = renderHomeFeed(props);
    const errHtml = renderToStaticMarkup(tree);
    expect(errHtml).toContain('role="alert"');
    expect(errHtml).toContain("重新加载");
    expect(errHtml).not.toContain('data-ids="101"');

    // Browser popstate back to "/" restores Latest without fetching
    win.triggerPopState("/");
    tree = renderHomeFeed(props);
    expect(renderToStaticMarkup(tree)).toContain('data-ids="101"');
  });

  it("ignores clicking the already-active category and aborts an in-flight category fetch when another category is chosen", async () => {
    installFakeWindow("/?category=Cosplay");
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: unknown) => void> = [];
    const fetchMock = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      initialPage: makePage([makeGallery(301, "Cosplay")]),
      initialError: null,
      categories: TEN_CATEGORIES,
      featuredTags: [],
      initialCategory: "Cosplay",
    };

    let tree = renderHomeFeed(props);

    // Clicking already-active Cosplay is a no-op
    (getNavButtonByText(tree, "Cosplay").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    await vi.advanceTimersByTimeAsync(200);
    expect(fetchMock).not.toHaveBeenCalled();

    // Switch to Xiuren -> fires after 150ms and stays in flight
    (getNavButtonByText(tree, "Xiuren").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    vi.advanceTimersByTime(150);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Switch to XingYan while Xiuren is still in flight -> aborts Xiuren request
    (getNavButtonByText(tree, "XingYan").props.onClick as () => void)();
    tree = renderHomeFeed(props);
    expect(signals[0]?.aborted).toBe(true);

    vi.advanceTimersByTime(150);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);

    // Resolve XingYan
    resolvers[1]!({
      ok: true,
      json: async () => makePage([makeGallery(404, "XingYan")]),
    });
    await vi.advanceTimersByTimeAsync(0);
    tree = renderHomeFeed(props);
    expect(renderToStaticMarkup(tree)).toContain('data-ids="404"');
  });
});
