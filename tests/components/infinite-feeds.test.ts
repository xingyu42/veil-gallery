import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  memoSlots: [] as MemoSlot[],
  memoCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  needsRerender: false,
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
        harness.memoSlots[idx] = { value: callback, deps: [...deps] };
        return callback;
      }
      return prev.value;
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

vi.mock("@/components/MasonryGrid", () => ({
  default: ({
    items,
    showRank,
  }: {
    items: GalleryListItem[];
    showRank?: boolean;
  }) =>
    createElement(
      "div",
      {
        "data-testid": "masonry-grid",
        "data-item-ids": items.map((item) => item.id).join(","),
        "data-show-rank": showRank ? "true" : "false",
      },
      items.map((item) => item.title).join("|")
    ),
}));

import InfiniteGalleries from "@/components/InfiniteGalleries";
import InfinitePopular from "@/components/InfinitePopular";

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
}

function makeGallery(id: number): GalleryListItem {
  return {
    id,
    title: `[Brand] Vol.${id} Model ${id}`,
    series_number: `Vol.${id}`,
    category: "Brand",
    image_count: 32,
    uploaded_images: 32,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: 5000 + id,
      width: 1200,
      height: 1600,
      orientation: "portrait",
    },
  };
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) return el;
  const children = el.props.children as ReactNode;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
  } else if (children) {
    return findElement(children, predicate);
  }
  return null;
}

function collectText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(collectText).join("");
  }
  if (isValidElement(node)) {
    return collectText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

const ORIG_FETCH = globalThis.fetch;
const ORIG_INTERSECTION_OBSERVER = (globalThis as Record<string, unknown>)
  .IntersectionObserver;

let latestIntersectionCallback: IntersectionObserverCallback | null = null;

function installIntersectionObserver() {
  latestIntersectionCallback = null;
  class FakeIntersectionObserver {
    constructor(callback: IntersectionObserverCallback) {
      latestIntersectionCallback = callback;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as Record<string, unknown>).IntersectionObserver =
    FakeIntersectionObserver;
}

function renderInfinitePopular(
  props: Parameters<typeof InfinitePopular>[0]
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = InfinitePopular(props) as ReactElement;

      // Wire sentinelRef (ref slot 0) so IntersectionObserver attaches
      const sentinelRef = harness.refSlots[0];
      if (sentinelRef && sentinelRef.current === null) {
        sentinelRef.current = { nodeType: 1 };
      }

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

async function triggerSentinelLoad() {
  latestIntersectionCallback?.(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    {} as IntersectionObserver
  );
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
  installIntersectionObserver();
});

afterEach(() => {
  resetHarness();
  globalThis.fetch = ORIG_FETCH;
  if (ORIG_INTERSECTION_OBSERVER === undefined) {
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
  } else {
    (globalThis as Record<string, unknown>).IntersectionObserver =
      ORIG_INTERSECTION_OBSERVER;
  }
});

describe("InfinitePopular upstream error mapping & single-click retry", () => {
  it("distinguishes rate-limit, timeout, and network errors in friendly Chinese while preserving loaded items and supporting retry", async () => {
    const initial = {
      items: [makeGallery(101), makeGallery(102)],
      total: 4,
      next_offset: 2,
      has_next: true,
    };

    const fetchMock = vi
      .fn()
      // 1) Rate limit (HTTP 429)
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        json: async () => ({ error: "RATE_LIMIT" }),
      })
      // 2) Timeout error
      .mockRejectedValueOnce(new DOMException("signal timed out", "TimeoutError"))
      // 3) Network error
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // 4) Retry succeeds
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          items: [makeGallery(103), makeGallery(104)],
          total: 4,
          next_offset: 4,
          has_next: false,
        }),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = { initial, window: "week", pageSize: 2 };
    let tree = renderInfinitePopular(props);

    // 1. Trigger load -> 429 rate limit
    await triggerSentinelLoad();
    tree = renderInfinitePopular(props);
    const rateLimitAlert = findElement(tree, (el) => el.props.role === "alert");
    expect(rateLimitAlert).not.toBeNull();
    const rateLimitText = collectText(rateLimitAlert);
    expect(rateLimitText).toMatch(/繁忙|频繁|稍后/);
    expect(rateLimitText).not.toContain("RATE_LIMIT");
    expect(rateLimitText).not.toContain("HTTP");
    // Loaded items preserved
    const grid1 = findElement(tree, (el) => el.props.items !== undefined);
    expect((grid1!.props.items as GalleryListItem[]).map((g) => g.id)).toEqual([
      101, 102,
    ]);

    // 2. Click Retry -> timeout error
    const retryBtn1 = findElement(
      rateLimitAlert,
      (el) => el.type === "button" && collectText(el).includes("重试")
    );
    expect(retryBtn1).not.toBeNull();
    (retryBtn1!.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    tree = renderInfinitePopular(props);

    const timeoutAlert = findElement(tree, (el) => el.props.role === "alert");
    expect(timeoutAlert).not.toBeNull();
    const timeoutText = collectText(timeoutAlert);
    expect(timeoutText).toContain("超时");
    expect(timeoutText).not.toBe(rateLimitText);

    // 3. Click Retry -> network error
    const retryBtn2 = findElement(
      timeoutAlert,
      (el) => el.type === "button" && collectText(el).includes("重试")
    );
    expect(retryBtn2).not.toBeNull();
    (retryBtn2!.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    tree = renderInfinitePopular(props);

    const networkAlert = findElement(tree, (el) => el.props.role === "alert");
    expect(networkAlert).not.toBeNull();
    const networkText = collectText(networkAlert);
    expect(networkText).toContain("网络");
    expect(networkText).not.toContain("Failed to fetch");
    expect(networkText).not.toBe(timeoutText);
    expect(networkText).not.toBe(rateLimitText);

    // 4. Click Retry -> succeeds and appends next page without losing initial items
    const retryBtn3 = findElement(
      networkAlert,
      (el) => el.type === "button" && collectText(el).includes("重试")
    );
    expect(retryBtn3).not.toBeNull();
    (retryBtn3!.props.onClick as () => void)();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    tree = renderInfinitePopular(props);

    expect(findElement(tree, (el) => el.props.role === "alert")).toBeNull();
    const gridFinal = findElement(tree, (el) => el.props.items !== undefined);
    expect(
      (gridFinal!.props.items as GalleryListItem[]).map((g) => g.id)
    ).toEqual([101, 102, 103, 104]);
  });

  it("enables showRank on MasonryGrid and forwards historical period query param on pagination", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        items: [makeGallery(203)],
        total: 3,
        next_offset: 3,
        has_next: false,
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      initial: {
        items: [makeGallery(201), makeGallery(202)],
        total: 3,
        next_offset: 2,
        has_next: true,
      },
      window: "day",
      period: "2026-12-05",
      pageSize: 2,
    };

    const tree = renderInfinitePopular(props);
    const grid = findElement(tree, (el) => el.props.items !== undefined);
    expect(grid?.props.showRank).toBe(true);

    await triggerSentinelLoad();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/popular-galleries?window=day&period=2026-12-05&limit=2&offset=2",
      expect.any(Object)
    );
  });
});

describe("InfiniteGalleries footer total typography", () => {
  it("applies tabular-nums to the total gallery count footer when all items are loaded", () => {
    const html = renderToStaticMarkup(
      createElement(InfiniteGalleries, {
        initial: {
          items: [makeGallery(201), makeGallery(202)],
          total: 2,
          limit: 24,
          offset: 0,
          has_next: false,
          next_offset: 2,
          source: "index",
        },
        pageSize: 24,
      })
    );
    expect(html).toMatch(
      /<p[^>]*class="[^"]*\btabular-nums\b[^"]*"[^>]*>已加载全部 2 套图集<\/p>/
    );
  });
});
