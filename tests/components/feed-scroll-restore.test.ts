import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryListItem } from "@/lib/types";
import {
  FEED_BEFORE_LEAVE_EVENT,
  buildDiscoverFeedCacheKey,
  buildPopularFeedCacheKey,
  buildSearchFeedCacheKey,
  clearFeedScrollCache,
  notifyBeforeFeedLeave,
  readFeedScrollSnapshot,
  resetFeedNavigationTrackerForTests,
  saveFeedScrollSnapshot,
} from "@/lib/feed-scroll-cache";
import {
  canNavigateBackInSite,
  resetInAppNavigationForTests,
} from "@/lib/in-app-navigation";

interface HookSlot<T = unknown> {
  value: T;
  setter?: (action: T | ((prev: T) => T)) => void;
}

interface MemoSlot<T = unknown> {
  value: T;
  deps: readonly unknown[] | undefined;
}

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup?: (() => void) | void;
  create: () => (() => void) | void;
  dirty: boolean;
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
  idCursor: 0,
  needsRerender: false,
  push: vi.fn(),
}));

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  (globalThis as Record<string, unknown>).React = original;

  return {
    ...original,
    useId() {
      if (!harness.enabled) return original.useId();
      return `feed-restore-${harness.idCursor++}`;
    },
    useRef<T>(initial: T) {
      if (!harness.enabled) return original.useRef(initial);
      const idx = harness.refCursor++;
      if (!(idx in harness.refSlots)) {
        harness.refSlots[idx] = { current: initial };
      }
      return harness.refSlots[idx] as { current: T };
    },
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
    useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
      if (!harness.enabled) return original.useMemo(factory, deps);
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory();
        harness.memoSlots[idx] = { value, deps: [...deps] };
        return value;
      }
      return prev.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(
      callback: T,
      deps: readonly unknown[]
    ): T {
      if (!harness.enabled) return original.useCallback(callback, deps);
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        harness.memoSlots[idx] = { value: callback, deps: [...deps] };
        return callback;
      }
      return prev.value;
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: harness.push }),
}));

vi.mock("@/components/MasonryGrid", () => ({
  default: ({ items }: { items: GalleryListItem[] }) =>
    createElement("div", {
      "data-testid": "masonry-grid",
      "data-ids": items.map((i) => i.id).join(","),
    }),
}));

vi.mock("@/components/SelectDropdown", () => ({
  default: () => createElement("div", { "data-select": "true" }),
}));

vi.mock("@/components/TagAutocompleteInput", () => ({
  default: () => createElement("div", { "data-tag-auto": "true" }),
}));

vi.mock("@radix-ui/react-popover", () => ({
  Root: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-root": "true" }, children),
  Anchor: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) => createElement("div", { "data-popover-anchor": "true", className }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-portal": "true" }, children),
  Content: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-content": "true" }, children),
}));

import InfiniteGalleries from "@/components/InfiniteGalleries";
import InfinitePopular from "@/components/InfinitePopular";
import MasonryGrid from "@/components/MasonryGrid";
import SearchClient from "@/components/SearchClient";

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
  harness.idCursor = 0;
  harness.needsRerender = false;
}

function makeGallery(id: number): GalleryListItem {
  return {
    id,
    title: `[Brand] Vol.${id} Model ${id}`,
    series_number: `Vol.${id}`,
    category: "Brand",
    image_count: 24,
    uploaded_images: 24,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: 5000 + id,
      width: 1000,
      height: 1500,
      orientation: "portrait",
    },
  };
}

function renderComponent<P>(
  Comp: (props: P) => ReactNode,
  props: P
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 8; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = Comp(props) as ReactElement;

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

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findElement(item, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) return el;
  if (el.props.children) {
    return findElement(el.props.children as ReactNode, predicate);
  }
  return null;
}

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (isValidElement(node)) {
    return collectText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_FETCH = globalThis.fetch;

function installFakeBrowser(options?: {
  pathname?: string;
  search?: string;
  navType?: "navigate" | "reload" | "back_forward";
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const storageMap = new Map<string, string>();
  const state = { scrollY: 0 };
  const scrollToSpy = vi.fn();
  const rafQueue: FrameRequestCallback[] = [];
  let rafId = 1;

  const fakeWindow = {
    get scrollY() {
      return state.scrollY;
    },
    location: {
      origin: "https://veil.example",
      pathname: options?.pathname ?? "/",
      search: options?.search ?? "",
    },
    history: {
      length: 2,
      replaceState: vi.fn(),
      pushState: vi.fn(),
    },
    performance: {
      getEntriesByType(type: string) {
        if (type !== "navigation") return [];
        return [{ type: options?.navType ?? "navigate" }];
      },
    },
    sessionStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storageMap.set(k, v);
      },
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    scrollTo: scrollToSpy,
    setTimeout: (cb: () => void) => {
      void cb;
      return 1;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafId++;
    },
    cancelAnimationFrame: () => {},
    addEventListener: (type: string, cb: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener: (type: string, cb: EventListener) => {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent: (event: Event) => {
      for (const cb of Array.from(listeners.get(event.type) ?? [])) {
        cb(event);
      }
      return true;
    },
  };

  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    scrollToSpy,
    setScrollY(y: number) {
      state.scrollY = y;
      fakeWindow.dispatchEvent({ type: "scroll" } as Event);
    },
    flushRaf() {
      let guard = 0;
      while (rafQueue.length > 0 && guard++ < 10) {
        const cb = rafQueue.shift()!;
        cb(16);
      }
    },
    firePopState(pathname: string, search = "") {
      fakeWindow.location.pathname = pathname;
      fakeWindow.location.search = search;
      fakeWindow.dispatchEvent({ type: "popstate" } as Event);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
  resetInAppNavigationForTests();
  resetFeedNavigationTrackerForTests();
  clearFeedScrollCache();
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ items: [], has_next: false, total: 0, next_offset: 0 }),
  }) as unknown as typeof fetch;
});

afterEach(() => {
  resetHarness();
  resetInAppNavigationForTests();
  resetFeedNavigationTrackerForTests();
  clearFeedScrollCache();
  globalThis.fetch = ORIG_FETCH;
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("Discovery feed (InfiniteGalleries) POP-only snapshot restore", () => {
  it("saves snapshot on before-leave, restores items/cursor/scrollY on POP, and discards snapshot on fresh visit or reload", () => {
    const page1 = [makeGallery(1), makeGallery(2)];
    const page1And2 = [makeGallery(1), makeGallery(2), makeGallery(3), makeGallery(4)];
    const initial = {
      items: page1,
      total: 10,
      limit: 2,
      offset: 0,
      has_next: true,
      next_offset: 2,
      source: "index" as const,
    };

    // 1. Mount normally, scroll down, trigger before-leave -> saves snapshot
    const env = installFakeBrowser({ pathname: "/", search: "", navType: "navigate" });
    renderComponent(InfiniteGalleries, { initial, pageSize: 2 });
    env.setScrollY(940);
    notifyBeforeFeedLeave();

    const saved = readFeedScrollSnapshot<{ items: GalleryListItem[]; offset: number }>(
      buildDiscoverFeedCacheKey(undefined)
    );
    expect(saved).not.toBeNull();
    expect(saved!.scrollY).toBe(940);
    expect(saved!.state.items.map((g) => g.id)).toEqual([1, 2]);

    // Seed a richer 2-page snapshot and simulate browser POP back to "/"
    saveFeedScrollSnapshot(buildDiscoverFeedCacheKey(undefined), {
      scrollY: 1620,
      state: {
        items: page1And2,
        offset: 4,
        source: "index",
        hasMore: false,
      },
    });
    resetHarness();
    env.firePopState("/", "");

    const restoredTree = renderComponent(InfiniteGalleries, { initial, pageSize: 2 });
    env.flushRaf();

    const grid = findElement(restoredTree, (el) => el.props.items !== undefined);
    expect(
      (grid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([1, 2, 3, 4]);
    expect(env.scrollToSpy).toHaveBeenCalledWith({
      top: 1620,
      behavior: "auto",
    });

    // 2. Reload navigation must discard the snapshot and NOT restore
    saveFeedScrollSnapshot(buildDiscoverFeedCacheKey(undefined), {
      scrollY: 1620,
      state: {
        items: page1And2,
        offset: 4,
        source: "index",
        hasMore: false,
      },
    });
    resetHarness();
    const reloadEnv = installFakeBrowser({
      pathname: "/",
      search: "",
      navType: "reload",
    });
    const reloadTree = renderComponent(InfiniteGalleries, { initial, pageSize: 2 });
    reloadEnv.flushRaf();

    const reloadGrid = findElement(reloadTree, (el) => el.props.items !== undefined);
    expect(
      (reloadGrid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([1, 2]);
    expect(reloadEnv.scrollToSpy).not.toHaveBeenCalled();
    expect(
      readFeedScrollSnapshot(buildDiscoverFeedCacheKey(undefined))
    ).toBeNull();
  });
});

describe("Search feed (SearchClient) POP-only snapshot restore & filter-change invalidation", () => {
  it("restores loaded search items and scroll position on POP with matching filters, and discards snapshot on active filter change", () => {
    const initialItems = [makeGallery(10), makeGallery(11)];
    const expandedItems = [
      makeGallery(10),
      makeGallery(11),
      makeGallery(12),
      makeGallery(13),
    ];

    const searchProps = {
      initialQuery: "星颜社",
      initialCategory: "",
      initialTags: [] as string[],
      initialSort: "relevance" as const,
      initialData: {
        items: initialItems,
        total: 4,
        limit: 2,
        offset: 0,
        has_next: true,
        next_offset: 2,
        sort: "relevance" as const,
        q: "星颜社",
        category: null,
        tags: [],
      },
      initialError: null,
    };

    const cacheKey = buildSearchFeedCacheKey({
      q: "星颜社",
      category: "",
      tags: [],
      sort: "relevance",
    });

    const env = installFakeBrowser({
      pathname: "/search",
      search: `?q=${encodeURIComponent("星颜社")}`,
      navType: "navigate",
    });

    // Seed snapshot and fire POP for matching search URL
    saveFeedScrollSnapshot(cacheKey, {
      scrollY: 1350,
      state: {
        items: expandedItems,
        offset: 4,
        hasMore: false,
        total: 4,
        exactGallery: null,
        matchedTags: [],
        matchedCategories: [],
      },
    });
    // Install tracker by first rendering once or using back_forward
    resetHarness();
    const popEnv = installFakeBrowser({
      pathname: "/search",
      search: `?q=${encodeURIComponent("星颜社")}`,
      navType: "back_forward",
    });
    saveFeedScrollSnapshot(cacheKey, {
      scrollY: 1350,
      state: {
        items: expandedItems,
        offset: 4,
        hasMore: false,
        total: 4,
        exactGallery: null,
        matchedTags: [],
        matchedCategories: [],
      },
    });

    const restoredTree = renderComponent(SearchClient, searchProps);
    popEnv.flushRaf();

    const restoredGrid = findElement(
      restoredTree,
      (el) => el.type === MasonryGrid
    );
    expect(
      (restoredGrid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([10, 11, 12, 13]);
    expect(popEnv.scrollToSpy).toHaveBeenCalledWith({
      top: 1350,
      behavior: "auto",
    });

    // Active filter change (switch sort to "最新更新") must discard old snapshot
    const latestSortBtn = findElement(
      restoredTree,
      (el) => el.type === "button" && collectText(el) === "最新更新"
    );
    expect(latestSortBtn).not.toBeNull();
    (latestSortBtn!.props.onClick as () => void)();
    expect(readFeedScrollSnapshot(cacheKey)).toBeNull();
    void env;
  });

  it("restores multi-word search POP snapshots even when browser location uses %20 while SearchClient builds +", () => {
    const initialItems = [makeGallery(20), makeGallery(21)];
    const expandedItems = [
      makeGallery(20),
      makeGallery(21),
      makeGallery(22),
      makeGallery(23),
    ];
    const cacheKey = buildSearchFeedCacheKey({
      q: "Yang Chenchen",
      category: "",
      tags: [],
      sort: "relevance",
    });

    const popEnv = installFakeBrowser({
      pathname: "/search",
      search: "?q=Yang%20Chenchen",
      navType: "navigate",
    });

    // Mount once so the popstate tracker is installed, then simulate POP back to %20 URL
    renderComponent(SearchClient, {
      initialQuery: "Yang Chenchen",
      initialCategory: "",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: initialItems,
        total: 4,
        limit: 2,
        offset: 0,
        has_next: true,
        next_offset: 2,
        sort: "relevance",
        q: "Yang Chenchen",
        category: null,
        tags: [],
      },
      initialError: null,
    });

    saveFeedScrollSnapshot(cacheKey, {
      scrollY: 1480,
      state: {
        items: expandedItems,
        offset: 4,
        hasMore: false,
        total: 4,
        exactGallery: null,
        matchedTags: [],
        matchedCategories: [],
      },
    });
    resetHarness();
    popEnv.firePopState("/search", "?q=Yang%20Chenchen");

    const restoredTree = renderComponent(SearchClient, {
      initialQuery: "Yang Chenchen",
      initialCategory: "",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: initialItems,
        total: 4,
        limit: 2,
        offset: 0,
        has_next: true,
        next_offset: 2,
        sort: "relevance",
        q: "Yang Chenchen",
        category: null,
        tags: [],
      },
      initialError: null,
    });
    popEnv.flushRaf();

    const restoredGrid = findElement(
      restoredTree,
      (el) => el.type === MasonryGrid
    );
    expect(
      (restoredGrid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([20, 21, 22, 23]);
    expect(popEnv.scrollToSpy).toHaveBeenCalledWith({
      top: 1480,
      behavior: "auto",
    });
  });

  it("marks in-app navigation and notifies feed leave before router.push on direct id:/URL jump from SearchClient", () => {
    installFakeBrowser({
      pathname: "/search",
      search: "?q=id:447",
      navType: "navigate",
    });
    const beforeLeaveSpy = vi.fn();
    (globalThis as unknown as { window: Window }).window.addEventListener(
      FEED_BEFORE_LEAVE_EVENT,
      beforeLeaveSpy
    );

    const tree = renderComponent(SearchClient, {
      initialQuery: "id:447",
      initialCategory: "",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: [makeGallery(1)],
        total: 1,
        limit: 2,
        offset: 0,
        has_next: false,
        next_offset: 1,
        sort: "relevance",
        q: "id:447",
        category: null,
        tags: [],
      },
      initialError: null,
    });

    const form = findElement(tree, (el) => el.type === "form");
    expect(form).not.toBeNull();
    (form!.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: vi.fn(),
    });

    expect(beforeLeaveSpy).toHaveBeenCalledTimes(1);
    expect(harness.push).toHaveBeenCalledWith("/gallery/447");
    expect(
      canNavigateBackInSite({
        historyLength: 2,
        currentOrigin: "https://veil.example",
        currentPath: "/gallery/447",
      })
    ).toBe(true);
  });
});

describe("Popular feed (InfinitePopular) POP-only snapshot restore", () => {
  it("persists items/offset/scrollY on leave, restores on POP for matching window/period URL, and discards on reload", () => {
    const page1 = [makeGallery(301), makeGallery(302)];
    const page1And2 = [
      makeGallery(301),
      makeGallery(302),
      makeGallery(303),
      makeGallery(304),
    ];
    const initial = {
      items: page1,
      total: 4,
      next_offset: 2,
      has_next: true,
    };

    const env = installFakeBrowser({
      pathname: "/popular",
      search: "?window=week&period=2026-W48",
      navType: "navigate",
    });

    renderComponent(InfinitePopular, {
      initial,
      window: "week",
      period: "2026-W48",
      pageSize: 2,
    });
    env.setScrollY(1120);
    notifyBeforeFeedLeave();

    const cacheKey = buildPopularFeedCacheKey({
      window: "week",
      period: "2026-W48",
    });
    const saved = readFeedScrollSnapshot<{
      items: GalleryListItem[];
      offset: number;
      hasMore: boolean;
    }>(cacheKey);
    expect(saved).not.toBeNull();
    expect(saved!.scrollY).toBe(1120);
    expect(saved!.state.items.map((g) => g.id)).toEqual([301, 302]);

    // Seed expanded snapshot and simulate POP return to /popular?period=2026-W48&window=week (reversed param order)
    saveFeedScrollSnapshot(cacheKey, {
      scrollY: 1840,
      state: {
        items: page1And2,
        offset: 4,
        hasMore: false,
      },
    });
    resetHarness();
    env.firePopState("/popular", "?period=2026-W48&window=week");

    const restoredTree = renderComponent(InfinitePopular, {
      initial,
      window: "week",
      period: "2026-W48",
      pageSize: 2,
    });
    env.flushRaf();

    const grid = findElement(restoredTree, (el) => el.props.items !== undefined);
    expect(
      (grid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([301, 302, 303, 304]);
    expect(env.scrollToSpy).toHaveBeenCalledWith({
      top: 1840,
      behavior: "auto",
    });

    // Reload navigation discards the snapshot
    saveFeedScrollSnapshot(cacheKey, {
      scrollY: 1840,
      state: {
        items: page1And2,
        offset: 4,
        hasMore: false,
      },
    });
    resetHarness();
    const reloadEnv = installFakeBrowser({
      pathname: "/popular",
      search: "?window=week&period=2026-W48",
      navType: "reload",
    });
    const reloadTree = renderComponent(InfinitePopular, {
      initial,
      window: "week",
      period: "2026-W48",
      pageSize: 2,
    });
    reloadEnv.flushRaf();

    const reloadGrid = findElement(
      reloadTree,
      (el) => el.props.items !== undefined
    );
    expect(
      (reloadGrid!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([301, 302]);
    expect(reloadEnv.scrollToSpy).not.toHaveBeenCalled();
    expect(readFeedScrollSnapshot(cacheKey)).toBeNull();
  });
});
