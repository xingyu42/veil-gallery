import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GALLERY_READING_MODE_STORAGE_KEY } from "@/lib/gallery-reading-mode";
import type { GalleryDetail, GalleryImage } from "@/lib/types";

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
  layoutEffects: [] as EffectSlot[],
  layoutCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  needsRerender: false,
  lastLightboxProps: null as Record<string, unknown> | null,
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
    useLayoutEffect(
      create: () => (() => void) | void,
      deps?: readonly unknown[]
    ) {
      if (!harness.enabled) return original.useLayoutEffect(create, deps);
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

vi.mock("@/components/AppLightbox", () => ({
  default: (props: Record<string, unknown>) => {
    harness.lastLightboxProps = props;
    return createElement("div", {
      "data-mock-lightbox": "true",
      "data-active-index": props.index === null ? "closed" : String(props.index),
    });
  },
}));

import GalleryImages from "@/components/GalleryImages";
import JustifiedLayout from "@/components/JustifiedLayout";
import RemoteImage from "@/components/RemoteImage";

function makeImages(count: number, startSort = 1): GalleryImage[] {
  return Array.from({ length: count }, (_, i) => {
    const sort = startSort + i;
    return {
      id: 10000 + sort,
      sort_order: sort,
      width: sort === 2 ? 1000 : sort === 3 ? null : 1200,
      height: sort === 2 ? 3200 : sort === 3 ? null : 1800,
      orientation: "portrait",
      status: "active",
    };
  });
}

function makeGallery(overrides: Partial<GalleryDetail> = {}): GalleryDetail {
  return {
    id: 447,
    title: "[XingYan星颜社] Vol.447 星之迟迟",
    series_number: "Vol.447",
    category: "XingYan星颜社",
    image_count: 88,
    uploaded_images: 88,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: 10001,
      width: 1200,
      height: 1800,
      orientation: "portrait",
    },
    tags: [],
    images: makeImages(20),
    ...overrides,
  };
}

function resetHarness() {
  for (const eff of harness.layoutEffects) eff.cleanup?.();
  for (const eff of harness.passiveEffects) eff.cleanup?.();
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
  harness.needsRerender = false;
  harness.lastLightboxProps = null;
}

interface FakeObserverRecord {
  options?: IntersectionObserverInit;
  callback: IntersectionObserverCallback;
  targets: Set<Element>;
  disconnected: boolean;
}

interface FakeFrameElement {
  dataset: { galleryFrameIndex: string };
}

interface FakeBrowserEnv {
  scrollY: number;
  innerHeight: number;
  innerWidth?: number;
  storage: Map<string, string>;
  observers: FakeObserverRecord[];
  frameElements: Map<number, FakeFrameElement>;
  sentinelEl: HTMLDivElement;
  streamContainerEl: HTMLDivElement;
  fireScroll: (nextScrollY: number) => void;
  setViewportWidth?: (nextWidth: number) => void;
  fireFrameIntersections: (
    entries: Array<{
      index: number;
      isIntersecting: boolean;
      overlapHeight?: number;
      intersectionRatio?: number;
    }>
  ) => void;
  getFrameObserver: () => FakeObserverRecord | undefined;
  getFrameObservers: () => FakeObserverRecord[];
}

function createFakeBrowserEnv(init?: {
  scrollY?: number;
  innerHeight?: number;
  innerWidth?: number;
  storedMode?: string;
}): FakeBrowserEnv {
  const storage = new Map<string, string>();
  if (init?.storedMode !== undefined) {
    storage.set(GALLERY_READING_MODE_STORAGE_KEY, init.storedMode);
  }
  const observers: FakeObserverRecord[] = [];
  const frameElements = new Map<number, FakeFrameElement>();
  const scrollListeners = new Set<() => void>();
  const mqlListeners = new Set<() => void>();
  let currentWidth = init?.innerWidth;

  const env: FakeBrowserEnv = {
    scrollY: init?.scrollY ?? 0,
    innerHeight: init?.innerHeight ?? 900,
    innerWidth: currentWidth,
    storage,
    observers,
    frameElements,
    sentinelEl: { dataset: {} } as unknown as HTMLDivElement,
    streamContainerEl: {
      querySelectorAll(selector: string) {
        if (selector === "[data-gallery-frame-index]") {
          return Array.from(frameElements.values());
        }
        return [];
      },
    } as unknown as HTMLDivElement,
    fireScroll(nextScrollY: number) {
      env.scrollY = nextScrollY;
      for (const listener of Array.from(scrollListeners)) {
        listener();
      }
    },
    setViewportWidth(nextWidth: number) {
      currentWidth = nextWidth;
      env.innerWidth = nextWidth;
      for (const listener of Array.from(mqlListeners)) {
        listener();
      }
    },
    fireFrameIntersections(entries) {
      const obs = env.getFrameObserver();
      if (!obs) throw new Error("Frame IntersectionObserver not created");
      const ioEntries = entries.map((entry) => {
        const target = frameElements.get(entry.index);
        if (!target) {
          throw new Error(`Frame element ${entry.index} not found`);
        }
        return {
          target: target as unknown as Element,
          isIntersecting: entry.isIntersecting,
          intersectionRatio: entry.intersectionRatio ?? (entry.isIntersecting ? 0.5 : 0),
          intersectionRect: {
            height: entry.overlapHeight ?? (entry.isIntersecting ? 180 : 0),
          },
        } as unknown as IntersectionObserverEntry;
      });
      obs.callback(ioEntries, obs as unknown as IntersectionObserver);
    },
    getFrameObservers() {
      return observers.filter(
        (obs) => obs.options?.rootMargin !== "1200px 0px"
      );
    },
    getFrameObserver() {
      return env.getFrameObservers().find((obs) => !obs.disconnected);
    },
  };

  class FakeIntersectionObserver {
    private record: FakeObserverRecord;
    constructor(
      callback: IntersectionObserverCallback,
      options?: IntersectionObserverInit
    ) {
      this.record = {
        options,
        callback,
        targets: new Set(),
        disconnected: false,
      };
      observers.push(this.record);
    }
    observe(target: Element) {
      this.record.targets.add(target);
    }
    unobserve(target: Element) {
      this.record.targets.delete(target);
    }
    disconnect() {
      this.record.disconnected = true;
      this.record.targets.clear();
    }
  }

  const fakeWindow = {
    get scrollY() {
      return env.scrollY;
    },
    get innerHeight() {
      return env.innerHeight;
    },
    ...(init?.innerWidth !== undefined
      ? {
          get innerWidth() {
            return currentWidth ?? 1280;
          },
          matchMedia: () => ({
            get matches() {
              return (currentWidth ?? 1280) >= 768;
            },
            addEventListener: (_type: string, cb: () => void) => {
              mqlListeners.add(cb);
            },
            removeEventListener: (_type: string, cb: () => void) => {
              mqlListeners.delete(cb);
            },
          }),
        }
      : {}),
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
    addEventListener(type: string, cb: () => void) {
      if (type === "scroll" || type === "resize") scrollListeners.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      if (type === "scroll" || type === "resize") scrollListeners.delete(cb);
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      cb(16);
      return 1;
    },
    cancelAnimationFrame() {},
  };

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).IntersectionObserver =
    FakeIntersectionObserver;

  return env;
}

function walkElements(
  node: ReactNode,
  visit: (el: ReactElement<Record<string, unknown>>) => void
): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const child of node) walkElements(child, visit);
    return;
  }
  if (!isValidElement(node)) return;
  const el = node as ReactElement<Record<string, unknown>>;
  visit(el);

  // Expand stateless JustifiedLayout and our mock AppLightbox without calling stateful RemoteImage hooks
  if (typeof el.type === "function") {
    const fn = el.type as { name?: string };
    if (el.type === JustifiedLayout || fn.name === "default") {
      const rendered = (el.type as (props: Record<string, unknown>) => ReactNode)(
        el.props
      );
      walkElements(rendered, visit);
    }
    return;
  }

  walkElements(el.props.children as ReactNode, visit);
}

function findElements(
  tree: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>>[] {
  const found: ReactElement<Record<string, unknown>>[] = [];
  walkElements(tree, (el) => {
    if (predicate(el)) found.push(el);
  });
  return found;
}

function getTextContent(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(getTextContent).join("");
  if (!isValidElement(node)) return "";
  return getTextContent((node.props as { children?: ReactNode }).children);
}

function attachRefsAndFrames(tree: ReactNode, env: FakeBrowserEnv) {
  const seenFrames = new Set<number>();
  walkElements(tree, (el) => {
    const props = el.props;
    const rawRef =
      (props.ref as { current: unknown } | undefined) ??
      ((el as unknown as { ref?: { current: unknown } }).ref ?? undefined);

    if (props["data-gallery-stream"] !== undefined && rawRef && "current" in rawRef) {
      rawRef.current = env.streamContainerEl;
    }
    if (props["data-gallery-sentinel"] !== undefined && rawRef && "current" in rawRef) {
      rawRef.current = env.sentinelEl;
    }

    const frameIdxRaw = props["data-gallery-frame-index"];
    if (frameIdxRaw !== undefined) {
      const idx = Number(frameIdxRaw);
      if (Number.isInteger(idx)) {
        seenFrames.add(idx);
        if (!env.frameElements.has(idx)) {
          env.frameElements.set(idx, {
            dataset: { galleryFrameIndex: String(idx) },
          });
        }
      }
    }
  });
  for (const idx of Array.from(env.frameElements.keys())) {
    if (!seenFrames.has(idx)) env.frameElements.delete(idx);
  }
}

function renderInHarness(
  gallery: GalleryDetail,
  env: FakeBrowserEnv
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 8; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.layoutCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = GalleryImages({ gallery }) as ReactElement;
      attachRefsAndFrames(tree, env);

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

      if (!harness.needsRerender) break;
    }
    return tree;
  } finally {
    harness.enabled = false;
  }
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_IO = (globalThis as Record<string, unknown>).IntersectionObserver;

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
  if (ORIG_IO === undefined) {
    delete (globalThis as Record<string, unknown>).IntersectionObserver;
  } else {
    (globalThis as Record<string, unknown>).IntersectionObserver = ORIG_IO;
  }
});

describe("GalleryImages reading modes & progress pill", () => {
  it("renders SSR-safe desktop-only zero-shadow segmented toggle and start-from-first button, hiding them when empty", () => {
    const html = renderToStaticMarkup(
      createElement(GalleryImages, { gallery: makeGallery() })
    );

    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="阅读视图"');
    expect(html).toContain("md:flex");
    expect(html).toContain("拼贴");
    expect(html).toContain("长图");
    expect(html).toContain("从头看图");
    // Collage active by default during SSR
    expect(html).toMatch(/aria-pressed="true"[^>]*>[\s\S]*?拼贴<\/span><\/button>/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>[\s\S]*?长图<\/span><\/button>/);
    // Zero shadow on flat-by-default reading controls
    expect(html).not.toMatch(/\bshadow-(?:sm|md|lg|xl|2xl)\b/);
    // Progress pill is hidden on SSR initial render (not scrolled past first screen)
    expect(html).not.toContain('data-gallery-progress-pill="true"');
    // Only renders the 20 loaded images, never all 88 at once
    const frameMatches = html.match(/data-gallery-frame-index="/g) ?? [];
    expect(frameMatches).toHaveLength(20);
    // Uses Canonical Image URL with zero cache-busting query params
    expect(html).toContain('src="/api/image/10001"');
    expect(html).not.toContain("?r=");

    const emptyHtml = renderToStaticMarkup(
      createElement(GalleryImages, { gallery: makeGallery({ images: [] }) })
    );
    expect(emptyHtml).toContain("该图集暂无可用图片");
    expect(emptyHtml).not.toContain("从头看图");
    expect(emptyHtml).not.toContain("拼贴");
  });

  it("hydrates persisted single-column mode from localStorage, switches modes cleanly, and opens lightbox from first image", () => {
    const gallery = makeGallery();
    const env = createFakeBrowserEnv({ storedMode: "single" });

    let tree = renderInHarness(gallery, env);

    // Hydrated directly into single-column mode with max-w-4xl centered layout
    const singleContainers = findElements(
      tree,
      (el) => el.props["data-reading-mode"] === "single"
    );
    expect(singleContainers).toHaveLength(1);
    expect(String(singleContainers[0]!.props.className)).toContain("max-w-4xl");

    // Native uncropped aspect ratio preserved for tall strip (1000/3200 = 0.3125) and 3/4 fallback when missing
    const frames = findElements(
      tree,
      (el) => el.props["data-gallery-frame-index"] !== undefined
    );
    expect(frames).toHaveLength(20);
    const tallStripStyle = frames[1]!.props.style as { aspectRatio?: string };
    expect(Number(tallStripStyle?.aspectRatio)).toBeCloseTo(1000 / 3200, 5);
    const missingDimStyle = frames[2]!.props.style as { aspectRatio?: string };
    expect(Number(missingDimStyle?.aspectRatio)).toBeCloseTo(0.75, 5);

    // Clicking image #5 (index 4) opens lightbox directly at index 4
    const frameButtons = findElements(
      tree,
      (el) =>
        el.type === "button" &&
        String(el.props["aria-label"] ?? "").includes("第 5 张")
    );
    expect(frameButtons).toHaveLength(1);
    (frameButtons[0]!.props.onClick as () => void)();
    tree = renderInHarness(gallery, env);
    expect(harness.lastLightboxProps?.index).toBe(4);

    // Close lightbox and click "从头看图" -> opens lightbox at index 0
    (harness.lastLightboxProps?.onClose as () => void)();
    tree = renderInHarness(gallery, env);
    expect(harness.lastLightboxProps?.index).toBeNull();

    const startBtn = findElements(
      tree,
      (el) => el.type === "button" && getTextContent(el).includes("从头看图")
    )[0];
    expect(startBtn).toBeDefined();
    (startBtn!.props.onClick as () => void)();
    tree = renderInHarness(gallery, env);
    expect(harness.lastLightboxProps?.index).toBe(0);

    // Toggle back to collage mode -> persists to localStorage and switches DOM container
    const collageBtn = findElements(
      tree,
      (el) => el.type === "button" && getTextContent(el).trim() === "拼贴"
    )[0];
    expect(collageBtn).toBeDefined();
    (collageBtn!.props.onClick as () => void)();
    tree = renderInHarness(gallery, env);
    expect(env.storage.get(GALLERY_READING_MODE_STORAGE_KEY)).toBe("collage");
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "collage")
    ).toHaveLength(1);

    // Toggle back to single mode -> persists "single"
    const singleBtn = findElements(
      tree,
      (el) => el.type === "button" && getTextContent(el).trim() === "长图"
    )[0];
    (singleBtn!.props.onClick as () => void)();
    tree = renderInHarness(gallery, env);
    expect(env.storage.get(GALLERY_READING_MODE_STORAGE_KEY)).toBe("single");
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "single")
    ).toHaveLength(1);
  });

  it("never traps 640-767px viewports in persisted single mode when desktop toggle is hidden, restoring single mode once >= 768px", () => {
    const gallery = makeGallery();
    const env = createFakeBrowserEnv({
      storedMode: "single",
      innerWidth: 700,
    });

    // At 700px (< md), persisted "single" MUST fall back to collage flow without wiping localStorage
    let tree = renderInHarness(gallery, env);
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "collage")
    ).toHaveLength(1);
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "single")
    ).toHaveLength(0);
    expect(env.storage.get(GALLERY_READING_MODE_STORAGE_KEY)).toBe("single");

    // Resizing to md+ (1024px) activates the persisted "single" mode cleanly
    env.setViewportWidth!(1024);
    tree = renderInHarness(gallery, env);
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "single")
    ).toHaveLength(1);

    // Resizing back down to 640px returns safely to collage mode
    env.setViewportWidth!(640);
    tree = renderInHarness(gallery, env);
    expect(
      findElements(tree, (el) => el.props["data-reading-mode"] === "collage")
    ).toHaveLength(1);
  });

  it("uses a single IntersectionObserver to track the primary frame and opens lightbox at that frame from the progress pill", () => {
    const gallery = makeGallery();
    const env = createFakeBrowserEnv({ scrollY: 0, innerHeight: 900 });

    let tree = renderInHarness(gallery, env);

    // Exactly ONE frame-tracking IntersectionObserver observes all 20 frames
    expect(env.getFrameObservers()).toHaveLength(1);
    const frameObserver = env.getFrameObserver();
    expect(frameObserver).toBeDefined();
    expect(frameObserver!.targets.size).toBe(20);

    // Before scrolling past first screen, progress pill is hidden
    expect(
      findElements(tree, (el) => el.props["data-gallery-progress-pill"] === "true")
    ).toHaveLength(0);

    // Scroll past first screen and report frame index 17 (sort_order 18) intersecting
    env.fireFrameIntersections([
      { index: 16, isIntersecting: true, overlapHeight: 40 },
      { index: 17, isIntersecting: true, overlapHeight: 160 },
    ]);
    env.fireScroll(720);
    tree = renderInHarness(gallery, env);

    const pills = findElements(
      tree,
      (el) => el.props["data-gallery-progress-pill"] === "true"
    );
    expect(pills).toHaveLength(1);
    const pill = pills[0]!;
    expect(pill).toBeDefined();
    expect(String(pill.props.className)).toContain("hidden");
    expect(String(pill.props.className)).toContain("md:inline-flex");
    expect(getTextContent(pill)).toContain("18 / 88P");
    expect(String(pill.props.className)).toContain("tabular-nums");
    expect(String(pill.props.className)).toContain("safe-area-inset-bottom");
    // Positioned beside BackToTop so they never collide
    expect(String(pill.props.className)).toContain("right-[4.75rem]");
    expect(String(pill.props.className)).toContain("sm:right-[5.25rem]");
    expect(String(pill.props.className)).toContain("bg-surface");
    expect(String(pill.props.className)).toContain("border-border");
    expect(String(pill.props.className)).not.toContain("backdrop-blur");
    expect(String(pill.props.className)).not.toMatch(/\bshadow-(?:sm|md|lg|xl|2xl)\b/);
    expect(String(pill.props["aria-label"])).toContain("18");
    expect(String(pill.props["aria-label"])).toContain("88");

    // Mobile edge fast-scrubber is rendered (<md only) with slider semantics and keyboard jump support
    const scrubbers = findElements(
      tree,
      (el) => el.props["data-gallery-edge-scrubber"] === "true"
    );
    expect(scrubbers).toHaveLength(1);
    const scrubber = scrubbers[0]!;
    expect(scrubber.props.role).toBe("slider");
    expect(scrubber.props["aria-valuenow"]).toBe(18);
    expect(scrubber.props["aria-valuemax"]).toBe(88);
    expect(String(scrubber.props.className)).toContain("md:hidden");
    expect(String(scrubber.props.className)).toContain("touch-none");
    expect(String(scrubber.props.className)).toContain("safe-area-inset-right");

    // Keyboard End jumps cleanly to the last loaded frame (index 19 -> sort_order 20)
    const preventDefault = vi.fn();
    (scrubber.props.onKeyDown as (e: { key: string; preventDefault: () => void }) => void)({
      key: "End",
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    tree = renderInHarness(gallery, env);
    const updatedScrubber = findElements(
      tree,
      (el) => el.props["data-gallery-edge-scrubber"] === "true"
    )[0]!;
    expect(updatedScrubber.props["aria-valuenow"]).toBe(20);

    // Restore index 17 before testing desktop pill lightbox open
    env.fireFrameIntersections([{ index: 17, isIntersecting: true, overlapHeight: 160 }]);
    tree = renderInHarness(gallery, env);
    const restoredPill = findElements(
      tree,
      (el) => el.props["data-gallery-progress-pill"] === "true"
    )[0]!;

    // Clicking the progress pill opens AppLightbox directly at frame index 17
    (restoredPill.props.onClick as () => void)();
    tree = renderInHarness(gallery, env);
    expect(harness.lastLightboxProps?.index).toBe(17);

    // While lightbox is open, the progress pill is hidden
    expect(
      findElements(tree, (el) => el.props["data-gallery-progress-pill"] === "true")
    ).toHaveLength(0);

    // Closing lightbox restores the progress pill while still scrolled past fold
    (harness.lastLightboxProps?.onClose as () => void)();
    tree = renderInHarness(gallery, env);
    expect(
      findElements(tree, (el) => el.props["data-gallery-progress-pill"] === "true")
    ).toHaveLength(1);

    // Switching reading mode reuses the exact same single IntersectionObserver instance
    const singleBtn = findElements(
      tree,
      (el) => el.type === "button" && getTextContent(el).trim() === "长图"
    )[0];
    (singleBtn!.props.onClick as () => void)();
    renderInHarness(gallery, env);
    expect(env.getFrameObservers()).toHaveLength(1);
  });

  it("preserves paginated loading and refines missing dimensions onLoad in single-column mode while reusing the single frame observer", async () => {
    const origFetch = globalThis.fetch;
    const gallery = makeGallery();
    const env = createFakeBrowserEnv({ storedMode: "single", scrollY: 700, innerHeight: 900 });

    try {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: makeImages(20, 21),
            has_more: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      ) as unknown as typeof fetch;

      let tree = renderInHarness(gallery, env);
      expect(
        findElements(tree, (el) => el.props["data-gallery-frame-index"] !== undefined)
      ).toHaveLength(20);

      // Missing dimensions on image #3 (id 10003) refine aspect ratio via RemoteImage onLoad
      const remoteImgs = findElements(tree, (el) => el.type === RemoteImage);
      const thirdImg = remoteImgs.find((el) => el.props.id === 10003);
      expect(thirdImg?.props.onLoad).toBeTypeOf("function");
      (thirdImg!.props.onLoad as (w: number, h: number) => void)(1600, 1000);
      tree = renderInHarness(gallery, env);
      const refinedFrame = findElements(
        tree,
        (el) => el.props["data-gallery-frame-index"] === 2
      )[0];
      expect(
        Number((refinedFrame?.props.style as { aspectRatio?: string })?.aspectRatio)
      ).toBeCloseTo(1.6, 5);

      // Trigger sentinel pagination observer -> loads page 2 (20 more images = 40 total, NOT 88)
      const sentinelObserver = env.observers.find(
        (obs) => obs.options?.rootMargin === "1200px 0px" && !obs.disconnected
      );
      expect(sentinelObserver).toBeDefined();
      sentinelObserver!.callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        sentinelObserver as unknown as IntersectionObserver
      );
      await new Promise((r) => setTimeout(r, 10));

      tree = renderInHarness(gallery, env);
      expect(
        findElements(tree, (el) => el.props["data-gallery-frame-index"] !== undefined)
      ).toHaveLength(40);

      // Frame observer is STILL the single instance, now observing all 40 loaded frames
      expect(env.getFrameObservers()).toHaveLength(1);
      expect(env.getFrameObserver()!.targets.size).toBe(40);

      // Intersect newly paginated frame index 29 (sort_order 30) -> pill shows 30 / 88P
      env.fireFrameIntersections([{ index: 29, isIntersecting: true, overlapHeight: 180 }]);
      tree = renderInHarness(gallery, env);
      const pill = findElements(
        tree,
        (el) => el.props["data-gallery-progress-pill"] === "true"
      )[0];
      expect(getTextContent(pill)).toContain("30 / 88P");
      (pill!.props.onClick as () => void)();
      renderInHarness(gallery, env);
      expect(harness.lastLightboxProps?.index).toBe(29);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("enforces Veil architectural guardrails on GalleryImages and reading mode helper", () => {
    const galleryImagesSrc = readFileSync(
      resolve(process.cwd(), "src/components/GalleryImages.tsx"),
      "utf8"
    );
    const readingModeSrc = readFileSync(
      resolve(process.cwd(), "src/lib/gallery-reading-mode.ts"),
      "utf8"
    );
    const jargonRe =
      /Neon|Postgres|Redis|API|源站|数据库|索引|Cookie|已上传图片|接口/;

    expect(galleryImagesSrc).not.toMatch(jargonRe);
    expect(readingModeSrc).not.toMatch(jargonRe);
    expect(galleryImagesSrc).not.toMatch(/\bfocus:outline-none\b/);
    expect(galleryImagesSrc).not.toContain("?r=");
    expect(galleryImagesSrc).not.toMatch(/<Link[\s\S]*?<button/);

    const globalsCss = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(globalsCss).toContain("data-gallery-scrubber-enabled");
    expect(globalsCss).toContain("scrollbar-width: none");
  });
});
