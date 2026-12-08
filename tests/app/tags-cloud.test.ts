import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

interface CallbackSlot {
  fn: unknown;
  deps: readonly unknown[];
}

const harness = vi.hoisted(() => ({
  enabled: false,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  callbackSlots: [] as CallbackSlot[],
  callbackCursor: 0,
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
      const idx = harness.callbackCursor++;
      const prev = harness.callbackSlots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        harness.callbackSlots[idx] = { fn, deps: [...deps] };
      }
      return harness.callbackSlots[idx]!.fn as T;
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

import TagsCloud, { parseTagsUrlParams } from "@/components/TagsCloud";

function resetHarness() {
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.callbackSlots = [];
  harness.callbackCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.needsRerender = false;
}

function renderTagsCloudInHarness(
  props: Parameters<typeof TagsCloud>[0]
): void {
  harness.enabled = true;
  try {
    for (let pass = 0; pass < 6; pass += 1) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.callbackCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      TagsCloud(props);

      for (const eff of harness.passiveEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }
      if (!harness.needsRerender) break;
    }
  } finally {
    harness.enabled = false;
  }
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_FETCH = globalThis.fetch;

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

describe("TagsCloud URL parameter restoration and uniform pill layout", () => {
  it("renders merged mobile sticky back+search bar, centered desktop search, underline sort tabs, and uniform #tag pills without variable word-cloud font sizes", () => {
    const html = renderToStaticMarkup(
      createElement(TagsCloud, {
        initialQuery: "",
        initialSort: "popular",
        initialPage: 1,
        initialData: {
          items: [
            {
              id: 1,
              name: "YiTuYu艺图语",
              normalized_name: "yituyu艺图语",
              gallery_count: 7758,
            },
            {
              id: 2,
              name: "Ri Nai Jiao",
              normalized_name: "ri nai jiao",
              gallery_count: 372,
            },
          ],
          total: 159278,
          limit: 120,
          offset: 0,
          has_next: true,
          has_prev: false,
          next_offset: 120,
          sort: "popular",
          q: "",
        },
        initialError: null,
      })
    );

    expect(html).toContain("sticky top-0 z-40");
    expect(html).toContain("md:mx-auto md:mb-4 md:max-w-xl");
    expect(html).not.toContain("返回");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("图集最多");
    expect(html).toContain("名称排序");
    expect(html).toContain("共 159,278 个标签");
    expect(html).toContain("YiTuYu艺图语");
    expect(html).toContain("7,758");
    expect(html).toContain("rounded-full bg-surface");
    expect(html).not.toContain("font-size:");
    expect(html).not.toContain("按图集数排序");
  });

  it("parses q, sort, and page from window query strings after back navigation", () => {
    expect(parseTagsUrlParams("?page=2&q=%E4%B8%9D%E8%A2%9C&sort=name")).toEqual({
      q: "丝袜",
      sort: "name",
      page: 2,
    });
    expect(parseTagsUrlParams("?page=3")).toEqual({
      q: "",
      sort: "popular",
      page: 3,
    });
    expect(parseTagsUrlParams("?page=0&sort=unknown")).toEqual({
      q: "",
      sort: "popular",
      page: 1,
    });
    expect(parseTagsUrlParams("")).toEqual({
      q: "",
      sort: "popular",
      page: 1,
    });
  });

  it("ignores history state synchronization when pathname is not /tags and reconciles when on /tags", () => {
    const listeners = new Map<string, Set<EventListener>>();
    const replaceStateSpy = vi.fn();
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: [], total: 0, has_next: false }),
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const location = {
      pathname: "/popular",
      search: "?q=%E4%B8%9D%E8%A2%9C&sort=name&page=2",
    };
    (globalThis as Record<string, unknown>).window = {
      location,
      history: { replaceState: replaceStateSpy },
      addEventListener(type: string, cb: EventListener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
      },
      removeEventListener(type: string, cb: EventListener) {
        listeners.get(type)?.delete(cb);
      },
    };

    const props: Parameters<typeof TagsCloud>[0] = {
      initialQuery: "",
      initialSort: "popular",
      initialPage: 1,
      initialData: null,
      initialError: null,
    };

    const firePopState = () => {
      for (const cb of Array.from(listeners.get("popstate") ?? [])) {
        cb({} as Event);
      }
    };

    renderTagsCloudInHarness(props);
    firePopState();
    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    location.pathname = "/tags";
    firePopState();
    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "/api/tags?sort=name&limit=120&offset=120&q=%E4%B8%9D%E8%A2%9C"
    );
  });
});
