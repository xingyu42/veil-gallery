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
  effects: [] as EffectSlot[],
  effectCursor: 0,
  needsRerender: false,
  masonryProps: [] as Array<{
    items: GalleryListItem[];
    density?: string;
    priorityCount?: number;
  }>,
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
      return "related-galleries-heading";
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
    useEffect(create: () => (() => void) | void, deps?: readonly unknown[]) {
      if (!harness.enabled) return original.useEffect(create, deps);
      const idx = harness.effectCursor++;
      const prev = harness.effects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed = !prev || depsChanged(prev.deps, nextDeps);
      harness.effects[idx] = {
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

vi.mock("@/components/MasonryGrid", () => ({
  default: (props: {
    items: GalleryListItem[];
    density?: string;
    priorityCount?: number;
  }) => {
    harness.masonryProps.push(props);
    return createElement(
      "div",
      {
        "data-testid": "mock-masonry-grid",
        "data-density": props.density ?? "default",
        "data-priority-count": String(props.priorityCount ?? 8),
        "data-item-ids": props.items.map((i) => i.id).join(","),
      },
      null
    );
  },
}));

import RelatedGalleries from "@/components/RelatedGalleries";

function makeItems(ids: number[]): GalleryListItem[] {
  return ids.map((id) => ({
    id,
    title: `XingYan Vol.${id} Sample`,
    series_number: `Vol.${id}`,
    category: "XingYan",
    image_count: 60,
    uploaded_images: 60,
    status: "ready",
    updated_at: "2026-10-10T00:00:00.000Z",
    cover: {
      image_id: id * 10,
      width: 800,
      height: 1200,
      orientation: "portrait",
    },
  }));
}

interface FakeObserverInstance {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  observed: Set<Element>;
  disconnected: boolean;
  trigger: (isIntersecting: boolean) => void;
}

function installFakeIntersectionObserver() {
  const instances: FakeObserverInstance[] = [];

  class FakeIntersectionObserver {
    private record: FakeObserverInstance;

    constructor(
      callback: IntersectionObserverCallback,
      options?: IntersectionObserverInit
    ) {
      this.record = {
        callback,
        options,
        observed: new Set(),
        disconnected: false,
        trigger: (isIntersecting: boolean) => {
          const target = Array.from(this.record.observed)[0] ?? ({} as Element);
          callback(
            [{ isIntersecting, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          );
        },
      };
      instances.push(this.record);
    }

    observe(target: Element) {
      this.record.observed.add(target);
    }

    unobserve(target: Element) {
      this.record.observed.delete(target);
    }

    disconnect() {
      this.record.disconnected = true;
      this.record.observed.clear();
    }
  }

  (globalThis as Record<string, unknown>).IntersectionObserver =
    FakeIntersectionObserver;
  return instances;
}

function attachSentinelRefs(node: ReactNode, sentinelEl: HTMLDivElement): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const child of node) attachSentinelRefs(child, sentinelEl);
    return;
  }
  if (!isValidElement(node)) return;
  const el = node as ReactElement<{
    ref?: { current: unknown } | ((n: unknown) => void);
    "data-related-sentinel"?: string;
    children?: ReactNode;
  }> & { ref?: { current: unknown } | ((n: unknown) => void) };

  if (el.props?.["data-related-sentinel"] !== undefined) {
    const ref = el.props?.ref ?? el.ref;
    if (typeof ref === "function") {
      ref(sentinelEl);
    } else if (ref && typeof ref === "object" && "current" in ref) {
      ref.current = sentinelEl;
    }
  }
  if (el.props?.children) {
    attachSentinelRefs(el.props.children, sentinelEl);
  }
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement) => boolean,
  acc: ReactElement[] = []
): ReactElement[] {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, acc);
    return acc;
  }
  if (!isValidElement(node)) return acc;
  if (predicate(node)) acc.push(node);
  const children = (node.props as { children?: ReactNode }).children;
  if (children) findElements(children, predicate, acc);
  return acc;
}

function resetHarness() {
  for (const eff of harness.effects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.effects = [];
  harness.effectCursor = 0;
  harness.needsRerender = false;
  harness.masonryProps = [];
}

function renderInHarness(
  props: Parameters<typeof RelatedGalleries>[0],
  sentinelEl: HTMLDivElement
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.effectCursor = 0;
      harness.needsRerender = false;

      tree = RelatedGalleries(props) as ReactElement;
      attachSentinelRefs(tree, sentinelEl);

      for (const eff of harness.effects) {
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

const ORIG_FETCH = globalThis.fetch;
const ORIG_IO = (globalThis as Record<string, unknown>).IntersectionObserver;
const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
  globalThis.fetch = ORIG_FETCH;
  if (ORIG_IO === undefined) {
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
  } else {
    (globalThis as Record<string, unknown>).IntersectionObserver = ORIG_IO;
  }
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("RelatedGalleries & End-of-Gallery Exit Bar", () => {
  it("renders a restrained Exit Bar during SSR without arrows, middle-dots, jargon, or follow copy", () => {
    const withModelHtml = renderToStaticMarkup(
      createElement(RelatedGalleries, {
        galleryId: 447,
        primaryModel: "星之迟迟",
      })
    );

    expect(withModelHtml).toContain("返回顶部");
    expect(withModelHtml).toContain("返回发现");
    expect(withModelHtml).toContain('href="/"');
    expect(withModelHtml).toContain(
      `href="/search?q=${encodeURIComponent("星之迟迟")}"`
    );
    expect(withModelHtml).toContain("星之迟迟");
    expect(withModelHtml).not.toContain("·");
    expect(withModelHtml).not.toContain("→");
    expect(withModelHtml).not.toMatch(/关注|追更|订阅|Neon|Redis|API|接口|索引/);
    expect(withModelHtml).not.toContain("mock-masonry-grid");

    const withoutModelHtml = renderToStaticMarkup(
      createElement(RelatedGalleries, {
        galleryId: 447,
        primaryModel: null,
      })
    );
    expect(withoutModelHtml).toContain("返回顶部");
    expect(withoutModelHtml).toContain("返回发现");
    expect(withoutModelHtml).not.toContain("/search?q=");
  });

  it("defers fetching until IntersectionObserver fires (~400px rootMargin), then renders compact MasonryGrid", async () => {
    const observers = installFakeIntersectionObserver();
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: makeItems([501, 502, 503]),
          matched_model: "星之迟迟",
          same_model_count: 2,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const sentinelEl = {} as HTMLDivElement;
    renderInHarness({ galleryId: 447, primaryModel: "星之迟迟" }, sentinelEl);

    expect(observers).toHaveLength(1);
    expect(observers[0]!.options?.rootMargin).toBe("400px 0px");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Non-intersecting callback must not trigger fetch
    observers[0]!.trigger(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Intersecting triggers one-shot fetch and disconnects observer
    observers[0]!.trigger(true);
    expect(observers[0]!.disconnected).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]![0]).toBe("/api/gallery/447/related?limit=12");

    // Flush promise chain and re-render
    await vi.waitFor(() => {
      const tree = renderInHarness(
        { galleryId: 447, primaryModel: "星之迟迟" },
        sentinelEl
      );
      const html = renderToStaticMarkup(tree);
      expect(html).toContain("同模特与相关图集");
      expect(html).toContain("tabular-nums");
      expect(html).toContain('data-density="compact"');
      expect(html).toContain('data-priority-count="0"');
      expect(html).toContain('data-item-ids="501,502,503"');
      expect(html).not.toContain("·");
      expect(html).not.toContain("→");
    });
  });

  it("silently collapses related section on empty list or fetch failure without showing an error banner", async () => {
    const observers = installFakeIntersectionObserver();
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error("network offline")) as unknown as typeof fetch;

    const sentinelEl = {} as HTMLDivElement;
    renderInHarness({ galleryId: 447, primaryModel: null }, sentinelEl);
    observers[0]!.trigger(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const errTree = renderInHarness(
      { galleryId: 447, primaryModel: null },
      sentinelEl
    );
    const errHtml = renderToStaticMarkup(errTree);
    expect(errHtml).toContain("返回顶部");
    expect(errHtml).toContain("返回发现");
    expect(errHtml).not.toContain("mock-masonry-grid");
    expect(errHtml).not.toMatch(/失败|重试|出错|异常|error/i);

    // Also verify empty 200 response silently collapses
    resetHarness();
    const observers2 = installFakeIntersectionObserver();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ items: [], matched_model: null, same_model_count: 0 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    renderInHarness({ galleryId: 448, primaryModel: null }, sentinelEl);
    observers2[0]!.trigger(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const emptyTree = renderInHarness(
      { galleryId: 448, primaryModel: null },
      sentinelEl
    );
    const emptyHtml = renderToStaticMarkup(emptyTree);
    expect(emptyHtml).not.toContain("mock-masonry-grid");
    expect(emptyHtml).not.toContain("相关图集");
  });

  it("scrolls to top respecting prefers-reduced-motion when clicking 返回顶部", () => {
    installFakeIntersectionObserver();
    const scrollTo = vi.fn();
    (globalThis as Record<string, unknown>).window = {
      scrollTo,
      matchMedia: vi.fn().mockReturnValue({ matches: true }),
    };

    const tree = renderInHarness(
      { galleryId: 447, primaryModel: null },
      {} as HTMLDivElement
    );
    const topButton = findElements(
      tree,
      (el) =>
        el.type === "button" &&
        typeof (el.props as { onClick?: unknown }).onClick === "function"
    )[0];
    expect(topButton).toBeDefined();
    (topButton!.props as { onClick: () => void }).onClick();

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });
});
