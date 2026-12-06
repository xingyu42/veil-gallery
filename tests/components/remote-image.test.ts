import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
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

const harness = vi.hoisted(() => ({
  enabled: false,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  layoutEffects: [] as EffectSlot[],
  layoutCursor: 0,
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
  };
});

import RemoteImage from "@/components/RemoteImage";

function resetHarness() {
  for (const eff of harness.layoutEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.layoutEffects = [];
  harness.layoutCursor = 0;
  harness.needsRerender = false;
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

function renderRemoteImage(
  props: Parameters<typeof RemoteImage>[0],
  fakeImg?: Partial<HTMLImageElement>
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.layoutCursor = 0;
      harness.needsRerender = false;

      tree = RemoteImage(props) as ReactElement;

      const imgEl = findElement(tree, (el) => el.type === "img");
      if (imgEl && fakeImg) {
        const ref = (
          imgEl as ReactElement<Record<string, unknown>> & {
            ref?: { current: unknown };
          }
        ).props.ref ?? (imgEl as unknown as { ref?: { current: unknown } }).ref;
        if (ref && typeof ref === "object" && "current" in ref) {
          ref.current = fakeImg;
        }
      }

      for (const eff of harness.layoutEffects) {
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

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
});

describe("RemoteImage fill fade-in, warm cache, and Canonical Image URL contract", () => {
  it("renders fill=true images transparent before load and fades them in once loaded", () => {
    const ssrHtml = renderToStaticMarkup(
      createElement(RemoteImage, {
        id: 4041,
        alt: "Sample cover",
        className: "h-full w-full object-cover",
      })
    );
    expect(ssrHtml).toContain('src="/api/image/4041"');
    expect(ssrHtml).not.toContain("?r=");
    expect(ssrHtml).toMatch(/<img[^>]*class="[^"]*\bopacity-0\b[^"]*"/);
    expect(ssrHtml).toMatch(/<img[^>]*class="[^"]*\btransition-opacity\b[^"]*"/);

    const onLoad = vi.fn();
    const pendingTree = renderRemoteImage(
      {
        id: 4041,
        alt: "Sample cover",
        className: "h-full w-full object-cover",
        onLoad,
      },
      { complete: false, naturalWidth: 0, naturalHeight: 0 }
    );
    const pendingImg = findElement(pendingTree, (el) => el.type === "img");
    expect(pendingImg).not.toBeNull();
    expect(String(pendingImg!.props.className)).toContain("opacity-0");
    expect(String(pendingImg!.props.className)).toContain("transition-opacity");
    expect(pendingImg!.props.src).toBe("/api/image/4041");

    const imgRef = harness.refSlots[0] as { current: Partial<HTMLImageElement> };
    imgRef.current = { complete: true, naturalWidth: 1200, naturalHeight: 1600 };
    (pendingImg!.props.onLoad as () => void)();

    const loadedTree = renderRemoteImage(
      {
        id: 4041,
        alt: "Sample cover",
        className: "h-full w-full object-cover",
        onLoad,
      },
      { complete: true, naturalWidth: 1200, naturalHeight: 1600 }
    );
    const loadedImg = findElement(loadedTree, (el) => el.type === "img");
    expect(loadedImg).not.toBeNull();
    expect(String(loadedImg!.props.className)).not.toContain("opacity-0");
    expect(onLoad).toHaveBeenCalledWith(1200, 1600);
  });

  it("reveals warm-cached fill=true images synchronously during layout effect without opacity-0 flicker", () => {
    const onLoad = vi.fn();
    const tree = renderRemoteImage(
      {
        id: 4042,
        alt: "Warm cache cover",
        className: "h-full w-full object-cover",
        onLoad,
      },
      { complete: true, naturalWidth: 1000, naturalHeight: 1500 }
    );
    const img = findElement(tree, (el) => el.type === "img");
    expect(img).not.toBeNull();
    expect(String(img!.props.className)).not.toContain("opacity-0");
    expect(
      findElement(tree, (el) => el.props["aria-hidden"] === "true")
    ).toBeNull();
    expect(onLoad).toHaveBeenCalledWith(1000, 1500);
  });

  it("preserves Canonical Image URL and remounts via Reload Generation on Same-URL Retry", () => {
    const initialTree = renderRemoteImage(
      { id: 4043, alt: "Retryable cover" },
      { complete: false, naturalWidth: 0, naturalHeight: 0 }
    );
    const initialImg = findElement(initialTree, (el) => el.type === "img");
    expect(initialImg!.key).toBe("4043-0");
    expect(initialImg!.props.src).toBe("/api/image/4043");

    (initialImg!.props.onError as () => void)();
    const failedTree = renderRemoteImage({ id: 4043, alt: "Retryable cover" });
    const retryBtn = findElement(
      failedTree,
      (el) => el.type === "button" && el.props["aria-label"] === "重新加载图片"
    );
    expect(retryBtn).not.toBeNull();

    (
      retryBtn!.props.onClick as (e: {
        preventDefault: () => void;
        stopPropagation: () => void;
      }) => void
    )({ preventDefault: () => {}, stopPropagation: () => {} });

    const retriedTree = renderRemoteImage(
      { id: 4043, alt: "Retryable cover" },
      { complete: false, naturalWidth: 0, naturalHeight: 0 }
    );
    const retriedImg = findElement(retriedTree, (el) => el.type === "img");
    expect(retriedImg).not.toBeNull();
    expect(retriedImg!.key).toBe("4043-1");
    expect(retriedImg!.props.src).toBe("/api/image/4043");
    expect(String(retriedImg!.props.src)).not.toContain("?");
    expect(String(retriedImg!.props.className)).toContain("opacity-0");
  });

  it("renders priority LCP images without opacity-0 in SSR HTML so preloaded covers paint before hydration", () => {
    const ssrHtml = renderToStaticMarkup(
      createElement(RemoteImage, {
        id: 4044,
        alt: "Hero LCP cover",
        className: "h-full w-full object-cover",
        priority: true,
      })
    );
    expect(ssrHtml).toContain('src="/api/image/4044"');
    expect(ssrHtml).toContain('loading="eager"');
    expect(ssrHtml).toContain('fetchPriority="high"');
    expect(ssrHtml).not.toMatch(/<img[^>]*class="[^"]*\bopacity-0\b[^"]*"/);
  });
});
