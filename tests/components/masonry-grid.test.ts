import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContextValue } from "@/components/AuthProvider";
import type { InteractionsContextValue } from "@/components/InteractionsProvider";
import type { GalleryListItem } from "@/lib/types";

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
  authValue: null as AuthContextValue | null,
  interactionsValue: null as InteractionsContextValue | null,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  memoSlots: [] as MemoSlot[],
  memoCursor: 0,
  layoutEffects: [] as EffectSlot[],
  layoutCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  contextCursor: 0,
  needsRerender: false,
  activeUpdaterDepth: 0,
  impureUpdaterSetStateCalls: 0,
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
    useContext<T>(ctx: Parameters<typeof original.useContext>[0]): T {
      if (!harness.enabled) {
        return original.useContext(ctx) as T;
      }
      const idx = harness.contextCursor++;
      if (idx === 0) return harness.authValue as unknown as T;
      return harness.interactionsValue as unknown as T;
    },
    useRef<T>(initial: T) {
      if (!harness.enabled) {
        return original.useRef(initial);
      }
      const idx = harness.refCursor++;
      if (!(idx in harness.refSlots)) {
        harness.refSlots[idx] = { current: initial };
      }
      return harness.refSlots[idx] as { current: T };
    },
    useState<S>(initial: S | (() => S)) {
      if (!harness.enabled) {
        return original.useState(initial);
      }
      const idx = harness.stateCursor++;
      if (!(idx in harness.stateSlots)) {
        const initialValue =
          typeof initial === "function" ? (initial as () => S)() : initial;
        const slot: HookSlot<S> = {
          value: initialValue,
        };
        slot.setter = (action: S | ((prev: S) => S)) => {
          if (harness.activeUpdaterDepth > 0) {
            harness.impureUpdaterSetStateCalls += 1;
          }
          let nextValue: S;
          if (typeof action === "function") {
            harness.activeUpdaterDepth += 1;
            try {
              nextValue = (action as (prev: S) => S)(slot.value);
            } finally {
              harness.activeUpdaterDepth -= 1;
            }
          } else {
            nextValue = action;
          }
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
      if (!harness.enabled) {
        return original.useMemo(factory, deps);
      }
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
      if (!harness.enabled) {
        return original.useCallback(callback, deps);
      }
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        harness.memoSlots[idx] = {
          value: callback,
          deps: [...deps],
        };
        return callback;
      }
      return prev.value;
    },
    useLayoutEffect(
      create: () => (() => void) | void,
      deps?: readonly unknown[]
    ) {
      if (!harness.enabled) {
        return original.useLayoutEffect(create, deps);
      }
      const idx = harness.layoutCursor++;
      const prev = harness.layoutEffects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed = !prev || depsChanged(prev.deps, nextDeps);
      harness.layoutEffects[idx] = {
        deps: nextDeps,
        cleanup: prev?.cleanup,
        create,
        dirty: changed,
      };
    },
    useEffect(create: () => (() => void) | void, deps?: readonly unknown[]) {
      if (!harness.enabled) {
        return original.useEffect(create, deps);
      }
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
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    prefetch?: boolean;
    [key: string]: unknown;
  }) => {
    void _prefetch;
    return createElement("a", { href, ...rest }, children);
  },
}));

import MasonryGrid, {
  readGridMetrics,
  resolveGridColumns,
} from "@/components/MasonryGrid";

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

function makeInteractionsValue(
  overrides: Partial<InteractionsContextValue> = {}
): InteractionsContextValue {
  const bookmarkedIds = overrides.bookmarkedIds ?? new Set<number>();
  const likedIds = overrides.likedIds ?? new Set<number>();
  return {
    bookmarkedIds,
    likedIds,
    hydrateIds: async () => {},
    seedBookmarkedIds: () => {},
    isBookmarked: (id: number) => bookmarkedIds.has(id),
    isLiked: (id: number) => likedIds.has(id),
    toggleBookmark: async () => null,
    notifyInteractionChange: () => {},
    interactionError: null,
    ...overrides,
  };
}

function makeGalleryItems(count: number): GalleryListItem[] {
  return Array.from({ length: count }, (_, i) => {
    const id = 101 + i;
    const isPortrait = i % 2 === 0;
    return {
      id,
      title: `[Brand] Vol.${id} Sample ${id}`,
      series_number: `Vol.${id}`,
      category: "Brand",
      image_count: 46 + i * 6,
      uploaded_images: 46 + i * 6,
      status: "ready",
      updated_at: "2026-10-10T12:00:00.000Z",
      cover: {
        image_id: 9000 + id,
        width: isPortrait ? 1200 : 1600,
        height: isPortrait ? 1600 : 1200,
        orientation: isPortrait ? "portrait" : "landscape",
      },
    };
  });
}

function resetHarness() {
  for (const eff of harness.layoutEffects) {
    eff.cleanup?.();
  }
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.memoSlots = [];
  harness.memoCursor = 0;
  harness.layoutEffects = [];
  harness.layoutCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.contextCursor = 0;
  harness.needsRerender = false;
  harness.activeUpdaterDepth = 0;
  harness.impureUpdaterSetStateCalls = 0;
}

interface FakeItemElement {
  dataset: { masonryItem: string };
  isConnected: boolean;
  height: number;
  width: number;
  getBoundingClientRect: () => DOMRect;
}

interface FakeBrowserEnv {
  innerWidth: number;
  clientWidth: number;
  gridTemplateColumns: string;
  columnGap: string;
  useMatchMedia: boolean;
  containerEl: HTMLDivElement;
  itemEls: Map<number, FakeItemElement>;
  resizeListeners: Set<() => void>;
  mediaChangeListeners: Set<() => void>;
  observers: Array<{
    callback: ResizeObserverCallback;
    targets: Set<Element>;
  }>;
  rafQueue: Map<number, FrameRequestCallback>;
  setViewport: (next: {
    innerWidth: number;
    clientWidth: number;
    gridTemplateColumns: string;
    columnGap: string;
  }) => void;
  fireWindowResize: () => void;
  fireItemResize: (id: number, height: number, width?: number) => void;
  flushAllRaf: () => void;
}

function parseMinWidthPx(query: string): number | null {
  const match = query.match(/min-width:\s*(\d+)px/i);
  return match ? Number.parseInt(match[1]!, 10) : null;
}

function createFakeBrowserEnv(init: {
  innerWidth: number;
  clientWidth: number;
  gridTemplateColumns: string;
  columnGap: string;
  useMatchMedia?: boolean;
}): FakeBrowserEnv {
  const resizeListeners = new Set<() => void>();
  const mediaChangeListeners = new Set<() => void>();
  const observers: Array<{
    callback: ResizeObserverCallback;
    targets: Set<Element>;
  }> = [];
  const itemEls = new Map<number, FakeItemElement>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const env: FakeBrowserEnv = {
    innerWidth: init.innerWidth,
    clientWidth: init.clientWidth,
    gridTemplateColumns: init.gridTemplateColumns,
    columnGap: init.columnGap,
    useMatchMedia: init.useMatchMedia ?? true,
    containerEl: null as unknown as HTMLDivElement,
    itemEls,
    resizeListeners,
    mediaChangeListeners,
    observers,
    rafQueue,
    setViewport(next) {
      env.innerWidth = next.innerWidth;
      env.clientWidth = next.clientWidth;
      env.gridTemplateColumns = next.gridTemplateColumns;
      env.columnGap = next.columnGap;
    },
    fireWindowResize() {
      for (const listener of Array.from(resizeListeners)) {
        listener();
      }
    },
    fireItemResize(id: number, height: number, width = 0) {
      const itemEl = itemEls.get(id);
      if (!itemEl) return;
      itemEl.height = height;
      itemEl.width = width;
      for (const obs of observers) {
        if (obs.targets.has(itemEl as unknown as Element)) {
          obs.callback(
            [{ target: itemEl as unknown as Element } as ResizeObserverEntry],
            obs as unknown as ResizeObserver
          );
        }
      }
    },
    flushAllRaf() {
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(16);
      }
    },
  };

  const containerObj = {
    get clientWidth() {
      return env.clientWidth;
    },
    querySelectorAll(selector: string) {
      if (selector !== "[data-masonry-item]") return [];
      return Array.from(itemEls.values()).filter((el) => el.isConnected);
    },
  };
  env.containerEl = containerObj as unknown as HTMLDivElement;

  const fakeWindow = {
    get innerWidth() {
      return env.innerWidth;
    },
    matchMedia: env.useMatchMedia
      ? (query: string) => {
          const minPx = parseMinWidthPx(query);
          const matches = minPx !== null ? env.innerWidth >= minPx : false;
          return {
            media: query,
            matches,
            addEventListener: (_type: string, cb: () => void) => {
              mediaChangeListeners.add(cb);
            },
            removeEventListener: (_type: string, cb: () => void) => {
              mediaChangeListeners.delete(cb);
            },
          };
        }
      : undefined,
    addEventListener(type: string, cb: () => void) {
      if (type === "resize") resizeListeners.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      if (type === "resize") resizeListeners.delete(cb);
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
  };

  class FakeResizeObserver {
    private record: { callback: ResizeObserverCallback; targets: Set<Element> };
    constructor(callback: ResizeObserverCallback) {
      this.record = { callback, targets: new Set() };
      observers.push(this.record);
    }
    observe(target: Element) {
      this.record.targets.add(target);
    }
    unobserve(target: Element) {
      this.record.targets.delete(target);
    }
    disconnect() {
      this.record.targets.clear();
    }
  }

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
  (globalThis as Record<string, unknown>).getComputedStyle = () => ({
    gridTemplateColumns: env.gridTemplateColumns,
    columnGap: env.columnGap,
  });

  return env;
}

function attachRefsAndItems(tree: ReactElement, env: FakeBrowserEnv) {
  const rootWithRef = tree as ReactElement<{
    ref?: { current: unknown } | ((node: unknown) => void);
    children?: ReactNode;
  }> & { ref?: { current: unknown } | ((node: unknown) => void) };
  const ref = rootWithRef.props?.ref ?? rootWithRef.ref;
  if (typeof ref === "function") {
    ref(env.containerEl);
  } else if (ref && typeof ref === "object" && "current" in ref) {
    ref.current = env.containerEl;
  }

  const rawChildren = Array.isArray(rootWithRef.props.children)
    ? rootWithRef.props.children
    : rootWithRef.props.children
      ? [rootWithRef.props.children]
      : [];

  const activeIds = new Set<number>();
  for (const child of rawChildren) {
    if (!isValidElement(child)) continue;
    const inner = (child.props as { children?: ReactNode }).children;
    if (!isValidElement(inner)) continue;
    const rawId = (inner.props as { "data-masonry-item"?: number })[
      "data-masonry-item"
    ];
    if (typeof rawId === "number") {
      activeIds.add(rawId);
      if (!env.itemEls.has(rawId)) {
        const itemEl: FakeItemElement = {
          dataset: { masonryItem: String(rawId) },
          isConnected: true,
          height: 0,
          width: 0,
          getBoundingClientRect: () =>
            ({
              height: itemEl.height,
              width: itemEl.width,
              top: 0,
              left: 0,
              right: itemEl.width,
              bottom: itemEl.height,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            }) as DOMRect,
        };
        env.itemEls.set(rawId, itemEl);
      } else {
        env.itemEls.get(rawId)!.isConnected = true;
      }
    }
  }
  for (const [id, el] of env.itemEls.entries()) {
    if (!activeIds.has(id)) {
      el.isConnected = false;
    }
  }
}

function renderMasonryInHarness(
  props: Parameters<typeof MasonryGrid>[0],
  env: FakeBrowserEnv
): ReactElement {
  harness.enabled = true;
  harness.authValue = makeAuthValue();
  harness.interactionsValue = makeInteractionsValue();

  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 8; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.layoutCursor = 0;
      harness.passiveCursor = 0;
      harness.contextCursor = 0;
      harness.needsRerender = false;

      tree = MasonryGrid(props) as ReactElement;
      attachRefsAndItems(tree, env);

      for (const eff of harness.layoutEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }
      for (const eff of harness.passiveEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }

      if (!harness.needsRerender) {
        break;
      }
    }
    return tree;
  } finally {
    harness.enabled = false;
  }
}

function extractCardStyles(tree: ReactElement): Array<{
  gridColumn?: number;
  gridRowStart?: number;
  gridRowEnd?: string;
}> {
  const children = (tree.props as { children?: ReactNode }).children;
  const list = Array.isArray(children) ? children : children ? [children] : [];
  return list
    .filter((node): node is ReactElement => isValidElement(node))
    .map(
      (node) =>
        ((
          node.props as {
            style?: {
              gridColumn?: number;
              gridRowStart?: number;
              gridRowEnd?: string;
            };
          }
        ).style ?? {})
    );
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_RESIZE_OBSERVER = (globalThis as Record<string, unknown>)
  .ResizeObserver;
const ORIG_GET_COMPUTED_STYLE = (globalThis as Record<string, unknown>)
  .getComputedStyle;

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
  if (ORIG_RESIZE_OBSERVER === undefined) {
    delete (globalThis as Record<string, unknown>).ResizeObserver;
  } else {
    (globalThis as Record<string, unknown>).ResizeObserver =
      ORIG_RESIZE_OBSERVER;
  }
  if (ORIG_GET_COMPUTED_STYLE === undefined) {
    delete (globalThis as Record<string, unknown>).getComputedStyle;
  } else {
    (globalThis as Record<string, unknown>).getComputedStyle =
      ORIG_GET_COMPUTED_STYLE;
  }
});

function makeMatchMedia(viewportWidth: number) {
  return (query: string) => {
    const minPx = parseMinWidthPx(query);
    return { matches: minPx !== null ? viewportWidth >= minPx : false };
  };
}

describe("MasonryGrid fullscreen -> half-screen resize & implicit track safety", () => {
  it("resolves default grid columns from Tailwind matchMedia breakpoints", () => {
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(1360),
        clientWidth: 1280,
      })
    ).toBe(5);
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(1359),
        clientWidth: 1359,
      })
    ).toBe(4);
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(1024),
        clientWidth: 960,
      })
    ).toBe(4);
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(1023),
        clientWidth: 1000,
      })
    ).toBe(3);
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(640),
        clientWidth: 600,
      })
    ).toBe(3);
    expect(
      resolveGridColumns({
        matchMedia: makeMatchMedia(639),
        clientWidth: 639,
      })
    ).toBe(2);
  });

  it("falls back to innerWidth then clientWidth when matchMedia is unavailable", () => {
    expect(
      resolveGridColumns({ matchMedia: null, innerWidth: 1440, clientWidth: 800 })
    ).toBe(5);
    expect(
      resolveGridColumns({ matchMedia: null, innerWidth: 0, clientWidth: 800 })
    ).toBe(3);
    expect(
      resolveGridColumns({ matchMedia: null, innerWidth: 0, clientWidth: 480 })
    ).toBe(2);
  });

  it("ignores poisoned implicit gridTemplateColumns tracks in readGridMetrics", () => {
    const poisonedMetrics = readGridMetrics(
      { clientWidth: 768 },
      {
        matchMedia: makeMatchMedia(800),
        innerWidth: 800,
        getComputedStyle: () => ({
          gridTemplateColumns: "0px 0px 0px 0px 900px",
          columnGap: "14px",
        }),
      }
    );
    expect(poisonedMetrics.cols).toBe(3);
    expect(poisonedMetrics.colWidth).toBeCloseTo((768 - 14 * 2) / 3, 4);
  });

  it("recovers from 5 columns (>=1360px) to 3 columns (800px) when gridTemplateColumns is poisoned by implicit tracks", () => {
    const items = makeGalleryItems(6);
    const env = createFakeBrowserEnv({
      innerWidth: 1440,
      clientWidth: 1392,
      gridTemplateColumns: "265.6px 265.6px 265.6px 265.6px 265.6px",
      columnGap: "16px",
    });

    const fullscreenTree = renderMasonryInHarness({ items }, env);
    const fullscreenStyles = extractCardStyles(fullscreenTree);
    expect(fullscreenStyles.map((s) => s.gridColumn)).toEqual([1, 2, 3, 4, 5, 2]);

    env.setViewport({
      innerWidth: 800,
      clientWidth: 768,
      gridTemplateColumns: "0px 0px 0px 0px 900px",
      columnGap: "14px",
    });
    env.fireWindowResize();
    const halfScreenTree = renderMasonryInHarness({ items }, env);

    const halfScreenStyles = extractCardStyles(halfScreenTree);
    expect(halfScreenStyles).toHaveLength(6);
    for (const style of halfScreenStyles) {
      expect(style.gridColumn).toBeDefined();
      expect(style.gridColumn!).toBeGreaterThanOrEqual(1);
      expect(style.gridColumn!).toBeLessThanOrEqual(3);
    }
    expect(new Set(halfScreenStyles.map((s) => s.gridColumn))).toEqual(
      new Set([1, 2, 3])
    );

    const rootProps = halfScreenTree.props as {
      className?: string;
      style?: { gridAutoRows?: string; gridAutoColumns?: string };
    };
    expect(rootProps.style?.gridAutoColumns).toBe("minmax(0, 1fr)");
    expect(rootProps.className).toContain("auto-cols-[minmax(0,1fr)]");
  });

  it("keeps setMetrics pure and discards stale fullscreen rAF heights when shrinking viewport", () => {
    const items = makeGalleryItems(6);
    const env = createFakeBrowserEnv({
      innerWidth: 1440,
      clientWidth: 1392,
      gridTemplateColumns: "265.6px 265.6px 265.6px 265.6px 265.6px",
      columnGap: "16px",
    });

    renderMasonryInHarness({ items }, env);

    env.fireItemResize(101, 640, 265.6);
    expect(env.rafQueue.size).toBe(1);

    env.setViewport({
      innerWidth: 800,
      clientWidth: 768,
      gridTemplateColumns: "246.67px 246.67px 246.67px",
      columnGap: "14px",
    });
    env.fireWindowResize();
    renderMasonryInHarness({ items }, env);

    env.flushAllRaf();
    const settledHalfScreenTree = renderMasonryInHarness({ items }, env);

    expect(extractCardStyles(settledHalfScreenTree)[0]?.gridRowEnd).toBe("span 47");
    expect(harness.impureUpdaterSetStateCalls).toBe(0);
  });

  it("rejects blown-out ResizeObserver box widths and accepts valid 3-column item measurements", () => {
    const items = makeGalleryItems(6);
    const env = createFakeBrowserEnv({
      innerWidth: 800,
      clientWidth: 768,
      gridTemplateColumns: "246.67px 246.67px 246.67px",
      columnGap: "14px",
    });

    renderMasonryInHarness({ items }, env);

    env.fireItemResize(101, 920, 900);
    env.flushAllRaf();
    const afterBlowoutTree = renderMasonryInHarness({ items }, env);
    expect(extractCardStyles(afterBlowoutTree)[0]?.gridRowEnd).toBe("span 47");

    env.fireItemResize(101, 384, 246.67);
    env.flushAllRaf();
    const afterValidMeasureTree = renderMasonryInHarness({ items }, env);
    expect(extractCardStyles(afterValidMeasureTree)[0]?.gridRowEnd).toBe(
      "span 48"
    );
  });

  it("renders defensive auto-cols-[minmax(0,1fr)] during SSR without premature inline gridColumn placement and avoids reading gridTemplateColumns", () => {
    const items = makeGalleryItems(4);
    const ssrHtml = renderToStaticMarkup(createElement(MasonryGrid, { items }));

    expect(ssrHtml).toContain("grid-cols-2");
    expect(ssrHtml).toContain("sm:grid-cols-3");
    expect(ssrHtml).toContain("lg:grid-cols-4");
    expect(ssrHtml).toContain("min-[1360px]:grid-cols-5");
    expect(ssrHtml).toContain("auto-cols-[minmax(0,1fr)]");
    expect(ssrHtml).toContain("pb-3.5 sm:pb-5");
    expect(ssrHtml).not.toContain("grid-column:");

    const src = readFileSync(
      resolve(process.cwd(), "src/components/MasonryGrid.tsx"),
      "utf8"
    );
    expect(src).not.toContain("gridTemplateColumns");
  });

  it("resolves compact density columns across Tailwind matchMedia breakpoints and numeric fallbacks", () => {
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(390),
        clientWidth: 366,
      })
    ).toBe(2);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(639),
        clientWidth: 639,
      })
    ).toBe(2);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(640),
        clientWidth: 608,
      })
    ).toBe(3);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(767),
        clientWidth: 740,
      })
    ).toBe(3);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(768),
        clientWidth: 720,
      })
    ).toBe(4);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(1023),
        clientWidth: 990,
      })
    ).toBe(4);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(1024),
        clientWidth: 976,
      })
    ).toBe(5);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(1359),
        clientWidth: 1320,
      })
    ).toBe(5);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: makeMatchMedia(1360),
        clientWidth: 1312,
      })
    ).toBe(6);

    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: null,
        innerWidth: 1360,
        clientWidth: 1200,
      })
    ).toBe(6);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: null,
        innerWidth: 768,
        clientWidth: 720,
      })
    ).toBe(4);
    expect(
      resolveGridColumns({
        density: "compact",
        matchMedia: null,
        innerWidth: 390,
        clientWidth: 366,
      })
    ).toBe(2);
  });

  it("ignores poisoned 6-track computed styles in compact readGridMetrics", () => {
    const poisonedCompactMetrics = readGridMetrics(
      { clientWidth: 748 },
      {
        density: "compact",
        matchMedia: makeMatchMedia(780),
        innerWidth: 780,
        getComputedStyle: () => ({
          gridTemplateColumns: "0px 0px 0px 0px 0px 900px",
          columnGap: "12px",
        }),
      }
    );
    expect(poisonedCompactMetrics.cols).toBe(4);
    expect(poisonedCompactMetrics.colWidth).toBeCloseTo(
      (748 - 12 * 3) / 4,
      4
    );
  });

  it("renders compact density SSR grid classes without premature inline gridColumn placement", () => {
    const items = makeGalleryItems(8);
    const compactSsrHtml = renderToStaticMarkup(
      createElement(MasonryGrid, { items, density: "compact" })
    );
    expect(compactSsrHtml).toContain("auto-cols-[minmax(0,1fr)]");
    expect(compactSsrHtml).toContain("grid-cols-2");
    expect(compactSsrHtml).toContain("gap-x-2");
    expect(compactSsrHtml).toContain("sm:grid-cols-3");
    expect(compactSsrHtml).toContain("sm:gap-x-3");
    expect(compactSsrHtml).toContain("md:grid-cols-4");
    expect(compactSsrHtml).toContain("lg:grid-cols-5");
    expect(compactSsrHtml).toContain("lg:gap-x-3.5");
    expect(compactSsrHtml).toContain("min-[1360px]:grid-cols-6");
    expect(compactSsrHtml).toContain("pb-3 sm:pb-4");
    expect(compactSsrHtml).not.toContain("grid-column:");
  });

  it("recovers compact density from 6 columns (1500px) to 4 columns (780px) despite poisoned computed tracks", () => {
    const items = makeGalleryItems(8);
    const env = createFakeBrowserEnv({
      innerWidth: 1500,
      clientWidth: 1440,
      gridTemplateColumns:
        "228.3px 228.3px 228.3px 228.3px 228.3px 228.3px",
      columnGap: "14px",
    });

    const fullscreenTree = renderMasonryInHarness(
      { items, density: "compact" },
      env
    );
    const fullscreenStyles = extractCardStyles(fullscreenTree);
    expect(new Set(fullscreenStyles.map((s) => s.gridColumn))).toEqual(
      new Set([1, 2, 3, 4, 5, 6])
    );

    env.setViewport({
      innerWidth: 780,
      clientWidth: 748,
      gridTemplateColumns: "0px 0px 0px 0px 0px 900px",
      columnGap: "12px",
    });
    env.fireWindowResize();
    const shrunkTree = renderMasonryInHarness(
      { items, density: "compact" },
      env
    );

    const shrunkStyles = extractCardStyles(shrunkTree);
    expect(shrunkStyles).toHaveLength(8);
    for (const style of shrunkStyles) {
      expect(style.gridColumn).toBeDefined();
      expect(style.gridColumn!).toBeGreaterThanOrEqual(1);
      expect(style.gridColumn!).toBeLessThanOrEqual(4);
    }
    expect(new Set(shrunkStyles.map((s) => s.gridColumn))).toEqual(
      new Set([1, 2, 3, 4])
    );
  });

  it("sets explicit gridRowStart per column so a tall middle card never pushes right-hand columns down with vertical gaps", () => {
    const items = makeGalleryItems(10).map((item, idx) => ({
      ...item,
      cover: {
        image_id: item.id * 10,
        // Card 3 (index 2, col 3) is tall portrait; cols 1, 2, 4, 5 are shorter.
        width: 800,
        height: idx === 2 ? 1500 : 800,
        orientation: idx === 2 ? ("portrait" as const) : ("landscape" as const),
      },
    }));
    const env = createFakeBrowserEnv({
      innerWidth: 1440,
      clientWidth: 1392,
      gridTemplateColumns: "265.6px 265.6px 265.6px 265.6px 265.6px",
      columnGap: "16px",
    });

    const tree = renderMasonryInHarness({ items }, env);
    const styles = extractCardStyles(tree);

    const byCol = new Map<number, Array<{ start: number; span: number }>>();
    for (const s of styles) {
      expect(s.gridColumn).toBeDefined();
      expect(s.gridRowStart).toBeDefined();
      const span = Number(s.gridRowEnd?.replace("span ", ""));
      expect(span).toBeGreaterThan(0);
      const list = byCol.get(s.gridColumn!) ?? [];
      list.push({ start: s.gridRowStart!, span });
      byCol.set(s.gridColumn!, list);
    }

    // Every card in every column must start immediately after the previous card in THAT column (zero gaps).
    for (const [, colCards] of byCol) {
      let expectedStart = 1;
      for (const card of colCards) {
        expect(card.start).toBe(expectedStart);
        expectedStart += card.span;
      }
    }

    // Specifically verify cols 4 and 5 row-2 cards start right below their short row-1 cards,
    // NOT pushed down to col 3's tall bottom.
    const col3Row2Start = byCol.get(3)?.[1]?.start;
    const col4Row2Start = byCol.get(4)?.[1]?.start;
    const col5Row2Start = byCol.get(5)?.[1]?.start;
    expect(col4Row2Start).toBeDefined();
    expect(col5Row2Start).toBeDefined();
    expect(col4Row2Start!).toBeLessThan(col3Row2Start!);
    expect(col5Row2Start!).toBeLessThan(col3Row2Start!);
  });

  it("prefers left-to-right column placement within the 24px balance tolerance instead of leaving middle tail holes", () => {
    const baseItems = makeGalleryItems(5).map((item) => ({
      ...item,
      cover: {
        image_id: item.id * 10,
        width: 800,
        height: 1000,
        orientation: "portrait" as const,
      },
    }));
    const env = createFakeBrowserEnv({
      innerWidth: 1440,
      clientWidth: 1392,
      gridTemplateColumns: "265.6px 265.6px 265.6px 265.6px 265.6px",
      columnGap: "16px",
    });

    renderMasonryInHarness({ items: baseItems }, env);
    // Simulate tiny 8px jitter: cols 1 & 4 measured 392px, cols 2, 3, 5 measured 400px.
    env.fireItemResize(101, 392, 265.6);
    env.fireItemResize(102, 400, 265.6);
    env.fireItemResize(103, 400, 265.6);
    env.fireItemResize(104, 392, 265.6);
    env.fireItemResize(105, 400, 265.6);
    env.flushAllRaf();
    renderMasonryInHarness({ items: baseItems }, env);

    // Append 2 tail items: should land in columns 1 and 2 (no middle gap at cols 2 & 3).
    const withTail = [
      ...baseItems,
      ...makeGalleryItems(7).slice(5).map((item) => ({
        ...item,
        cover: {
          image_id: item.id * 10,
          width: 800,
          height: 1000,
          orientation: "portrait" as const,
        },
      })),
    ];
    const tailTree = renderMasonryInHarness({ items: withTail }, env);
    const tailStyles = extractCardStyles(tailTree);
    expect(tailStyles.slice(5).map((s) => s.gridColumn)).toEqual([1, 2]);
  });
});
