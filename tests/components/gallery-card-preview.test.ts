import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  interactionsValue: null as InteractionsContextValue | null,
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
    useContext<T>(ctx: Parameters<typeof original.useContext>[0]): T {
      if (!harness.enabled) {
        return original.useContext(ctx) as T;
      }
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

import GalleryCard from "@/components/GalleryCard";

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

function makeGallery(id: number, coverId: number): GalleryListItem {
  return {
    id,
    title: `[Brand] Vol.${id} Sample Model`,
    series_number: `Vol.${id}`,
    category: "Brand",
    image_count: 20,
    uploaded_images: 20,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: coverId,
      width: 1200,
      height: 1600,
      orientation: "portrait",
    },
  };
}

function renderCard(gallery: GalleryListItem): ReactElement {
  harness.enabled = true;
  harness.interactionsValue = {
    bookmarkedIds: new Set<number>(),
    likedIds: new Set<number>(),
    hydrateIds: async () => {},
    seedBookmarkedIds: () => {},
    isBookmarked: () => false,
    isLiked: () => false,
    toggleBookmark: async () => null,
    notifyInteractionChange: () => {},
    interactionError: null,
  };
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = GalleryCard({ gallery }) as ReactElement;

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

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_FETCH = globalThis.fetch;

let preloadedSrcs: string[] = [];
let timers: Map<number, () => void>;
let nextTimerId = 1;

function installFakeBrowser(fetchMock: ReturnType<typeof vi.fn>) {
  preloadedSrcs = [];
  timers = new Map<number, () => void>();
  nextTimerId = 1;

  class FakeImage {
    referrerPolicy = "";
    private _src = "";
    set src(val: string) {
      this._src = val;
      preloadedSrcs.push(val);
    }
    get src() {
      return this._src;
    }
  }

  (globalThis as Record<string, unknown>).window = {
    Image: FakeImage,
    setTimeout(cb: () => void) {
      const id = nextTimerId++;
      timers.set(id, cb);
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
  };
  globalThis.fetch = fetchMock as unknown as typeof fetch;
}

async function flushHoverTimer() {
  const callbacks = Array.from(timers.values());
  timers.clear();
  for (const cb of callbacks) {
    cb();
  }
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function makePointerEvent(pointerType = "mouse") {
  return {
    pointerType,
    currentTarget: {
      getBoundingClientRect: () => ({ left: 0, width: 240 }),
    },
  };
}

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
  globalThis.fetch = ORIG_FETCH;
});

describe("GalleryCard hover preview cache guard", () => {
  it("does not cache a single-frame result on 200 OK with empty items, allowing a subsequent hover to fetch and cache multi-frame previews", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            { id: 81001, status: "active", uploaded: true },
            { id: 81002, status: "active", uploaded: true },
            { id: 81003, status: "active", uploaded: true },
          ],
        }),
      });
    installFakeBrowser(fetchMock);

    const gallery = makeGallery(7101, 81001);

    // First hover: 200 OK with empty items -> only coverId exists -> must NOT lock session cache
    let tree = renderCard(gallery);
    const props1 = tree.props as {
      onPointerEnter: (e: unknown) => void;
      onPointerLeave: () => void;
    };
    props1.onPointerEnter(makePointerEvent());
    await flushHoverTimer();
    tree = renderCard(gallery);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(collectText(tree)).not.toContain("1 / 20P");
    expect(preloadedSrcs).toEqual([]);

    // Leave and hover again: must issue a new fetch because single-frame result was not cached
    (tree.props as { onPointerLeave: () => void }).onPointerLeave();
    tree = renderCard(gallery);
    (tree.props as { onPointerEnter: (e: unknown) => void }).onPointerEnter(
      makePointerEvent()
    );
    await flushHoverTimer();
    tree = renderCard(gallery);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(collectText(tree)).toContain("1 / 20P");
    expect(preloadedSrcs).toEqual([
      "/api/image/81001",
      "/api/image/81002",
      "/api/image/81003",
    ]);

    // Third hover on a fresh component mount: must hit session cache (> 1 frames) with no extra fetch
    resetHarness();
    let remounted = renderCard(gallery);
    (remounted.props as { onPointerEnter: (e: unknown) => void }).onPointerEnter(
      makePointerEvent()
    );
    await flushHoverTimer();
    remounted = renderCard(gallery);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(collectText(remounted)).toContain("1 / 20P");
  });

  it("does not cache when 200 OK only contains duplicate coverId or filtered-out images", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            { id: 82001, status: "active", uploaded: true },
            { id: 82002, status: "pending", uploaded: false },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            { id: 82001, status: "active", uploaded: true },
            { id: 82003, status: "active", uploaded: true },
          ],
        }),
      });
    installFakeBrowser(fetchMock);

    const gallery = makeGallery(7102, 82001);

    let tree = renderCard(gallery);
    (tree.props as { onPointerEnter: (e: unknown) => void }).onPointerEnter(
      makePointerEvent()
    );
    await flushHoverTimer();
    tree = renderCard(gallery);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(collectText(tree)).not.toContain("1 / 20P");

    (tree.props as { onPointerLeave: () => void }).onPointerLeave();
    tree = renderCard(gallery);
    (tree.props as { onPointerEnter: (e: unknown) => void }).onPointerEnter(
      makePointerEvent()
    );
    await flushHoverTimer();
    tree = renderCard(gallery);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(collectText(tree)).toContain("1 / 20P");
  });
});
