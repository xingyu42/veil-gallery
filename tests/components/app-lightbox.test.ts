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
import {
  LIGHTBOX_DESKTOP_SIDEBAR_WIDTH_PX,
  LIGHTBOX_PULL_DISMISS_DISTANCE_PX,
  LIGHTBOX_PULL_MIN_SCALE,
  LIGHTBOX_SHEET_OPEN_THRESHOLD_PX,
  computePullDismissState,
  computeSheetPullUpOffsetPx,
  parsePullOffsetPx,
  resolveImageMetadataSections,
  resolveLightboxHudState,
  shouldTriggerSheetOpenFromSwipeUp,
} from "@/lib/lightbox-layout";
import type { GalleryImage, ImageMeta } from "@/lib/types";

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
  lastPortalChildren: null as ReactNode,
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
        const slot: HookSlot<S> = {
          value: initialValue,
        };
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

vi.mock("react-dom", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-dom")>();
  return {
    ...original,
    createPortal(children: ReactNode) {
      harness.lastPortalChildren = children;
      return createElement("div", { "data-portal-capture": "true" }, children);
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

vi.mock("yet-another-react-lightbox/styles.css", () => ({}));
vi.mock("yet-another-react-lightbox/plugins/zoom", () => ({
  default: () => ({}),
}));
vi.mock("yet-another-react-lightbox", () => ({
  default: (props: Record<string, unknown>) => {
    harness.lastLightboxProps = props;
    return createElement("div", { "data-mock-yarl": "true" });
  },
}));

import AppLightbox from "@/components/AppLightbox";

const ROOT = process.cwd();

interface FakeStyleMap {
  props: Map<string, string>;
  overflow: string;
  setProperty: (name: string, value: string) => void;
  removeProperty: (name: string) => void;
  getPropertyValue: (name: string) => string;
}

function createFakeStyleMap(): FakeStyleMap {
  const props = new Map<string, string>();
  return {
    props,
    overflow: "",
    setProperty(name: string, value: string) {
      props.set(name, value);
    },
    removeProperty(name: string) {
      props.delete(name);
    },
    getPropertyValue(name: string) {
      return props.get(name) ?? "";
    },
  };
}

interface FakeDomElement {
  attributes: Map<string, string>;
  style: FakeStyleMap;
  listeners: Map<string, Set<EventListener>>;
  tagName?: string;
  scrollWidth?: number;
  clientWidth?: number;
  scrollHeight?: number;
  clientHeight?: number;
  scrollLeft?: number;
  scrollTop?: number;
  parentElement?: FakeDomElement | null;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
  querySelector: (selector: string) => FakeDomElement | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  getAttribute: (name: string) => string | null;
  addEventListener: (type: string, listener: EventListener) => void;
  removeEventListener: (type: string, listener: EventListener) => void;
  dispatch: (type: string, event: Record<string, unknown>) => { defaultPrevented: boolean; stopped: boolean };
}

function createFakeDomElement(
  childrenBySelector?: Record<string, FakeDomElement>
): FakeDomElement {
  const attributes = new Map<string, string>();
  const style = createFakeStyleMap();
  const listeners = new Map<string, Set<EventListener>>();
  return {
    attributes,
    style,
    listeners,
    scrollWidth: 0,
    clientWidth: 0,
    scrollHeight: 0,
    clientHeight: 0,
    scrollLeft: 0,
    scrollTop: 0,
    parentElement: null,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 900 }),
    querySelector(selector: string) {
      return childrenBySelector?.[selector] ?? null;
    },
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    removeAttribute(name: string) {
      attributes.delete(name);
    },
    getAttribute(name: string) {
      return attributes.get(name) ?? null;
    },
    addEventListener(type: string, listener: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, event: Record<string, unknown>) {
      let defaultPrevented = false;
      let stopped = false;
      const synthetic = {
        ...event,
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener(synthetic as unknown as Event);
      }
      return { defaultPrevented, stopped };
    },
  };
}

interface FakeBrowserEnv {
  isDesktop: boolean;
  reducedMotion: boolean;
  portalEl: FakeDomElement;
  containerEl: FakeDomElement;
  keydownListeners: Set<(event: KeyboardEvent) => void>;
  mutationObservers: Array<{
    callback: MutationCallback;
    target: unknown;
  }>;
  setPullOffset: (rawValue: string | null) => void;
  dispatchKeydown: (key: string) => { defaultPrevented: boolean; stopped: boolean };
}

function createFakeBrowserEnv(options?: {
  isDesktop?: boolean;
  reducedMotion?: boolean;
}): FakeBrowserEnv {
  const containerEl = createFakeDomElement();
  const portalEl = createFakeDomElement({
    ".yarl__container": containerEl,
  });
  const keydownListeners = new Set<(event: KeyboardEvent) => void>();
  const mutationObservers: Array<{
    callback: MutationCallback;
    target: unknown;
  }> = [];

  const env: FakeBrowserEnv = {
    isDesktop: options?.isDesktop ?? true,
    reducedMotion: options?.reducedMotion ?? false,
    portalEl,
    containerEl,
    keydownListeners,
    mutationObservers,
    setPullOffset(rawValue: string | null) {
      if (rawValue === null) {
        containerEl.style.removeProperty("--yarl__pull_offset");
      } else {
        containerEl.style.setProperty("--yarl__pull_offset", rawValue);
      }
      for (const observer of mutationObservers) {
        if (observer.target === containerEl) {
          observer.callback([], observer as unknown as MutationObserver);
        }
      }
    },
    dispatchKeydown(key: string) {
      let defaultPrevented = false;
      let stopped = false;
      const fakeEvent = {
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: {
          tagName: "DIV",
          isContentEditable: false,
          closest: () => null,
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      } as unknown as KeyboardEvent;
      for (const listener of Array.from(keydownListeners)) {
        listener(fakeEvent);
      }
      return { defaultPrevented, stopped };
    },
  };

  class FakeMutationObserver {
    private record: { callback: MutationCallback; target: unknown };
    constructor(callback: MutationCallback) {
      this.record = { callback, target: null };
      mutationObservers.push(this.record);
    }
    observe(target: unknown) {
      this.record.target = target;
    }
    disconnect() {
      this.record.target = null;
    }
  }

  class FakeResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const fakeWindow = {
    scrollY: 0,
    scrollTo: vi.fn(),
    matchMedia(query: string) {
      let matches = false;
      if (query.includes("min-width: 768px")) matches = env.isDesktop;
      if (query.includes("prefers-reduced-motion: reduce")) {
        matches = env.reducedMotion;
      }
      return {
        media: query,
        matches,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    },
    addEventListener(type: string, cb: (event: KeyboardEvent) => void) {
      if (type === "keydown") keydownListeners.add(cb);
    },
    removeEventListener(type: string, cb: (event: KeyboardEvent) => void) {
      if (type === "keydown") keydownListeners.delete(cb);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  const fakeDocument = {
    activeElement: null,
    body: createFakeDomElement(),
    documentElement: createFakeDomElement(),
    querySelector(selector: string) {
      if (selector === ".yarl__portal") return portalEl;
      return null;
    },
  };

  class FakeHTMLElement {}

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).HTMLElement = FakeHTMLElement;
  (globalThis as Record<string, unknown>).MutationObserver = FakeMutationObserver;
  (globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
  (globalThis as Record<string, unknown>).requestAnimationFrame = () => 1;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};

  return env;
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
  harness.needsRerender = false;
  harness.lastLightboxProps = null;
  harness.lastPortalChildren = null;
}

function renderLightbox(props: Parameters<typeof AppLightbox>[0]) {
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

      tree = AppLightbox(props) as ReactElement;

      // Capture Lightbox props by evaluating the first child element
      const children = (tree.props as { children?: ReactNode }).children;
      const list = Array.isArray(children) ? children : [children];
      for (const child of list) {
        if (isValidElement(child) && typeof child.type === "function") {
          (child.type as (p: Record<string, unknown>) => unknown)(
            child.props as Record<string, unknown>
          );
        }
      }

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

    const hudHtml = harness.lastPortalChildren
      ? renderToStaticMarkup(createElement("div", null, harness.lastPortalChildren))
      : "";

    return {
      tree,
      hudTree: harness.lastPortalChildren,
      hudHtml,
      lightboxProps: harness.lastLightboxProps as Record<string, unknown>,
    };
  } finally {
    harness.enabled = false;
  }
}

function findFirstElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> | undefined {
  if (!node) return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findFirstElement(child, predicate);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!isValidElement(node)) return undefined;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) return el;
  return findFirstElement(el.props.children as ReactNode, predicate);
}

const SAMPLE_IMAGES: GalleryImage[] = [
  {
    id: 1001,
    sort_order: 1,
    width: 1200,
    height: 1800,
    orientation: "portrait",
    status: "ready",
  },
  {
    id: 1002,
    sort_order: 2,
    width: null,
    height: null,
    orientation: null,
    status: "ready",
  },
];

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_DOCUMENT = (globalThis as Record<string, unknown>).document;
const ORIG_HTMLELEMENT = (globalThis as Record<string, unknown>).HTMLElement;
const ORIG_MO = (globalThis as Record<string, unknown>).MutationObserver;
const ORIG_RO = (globalThis as Record<string, unknown>).ResizeObserver;
const ORIG_RAF = (globalThis as Record<string, unknown>).requestAnimationFrame;
const ORIG_CAF = (globalThis as Record<string, unknown>).cancelAnimationFrame;

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
  const restore = (key: string, orig: unknown) => {
    if (orig === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      (globalThis as Record<string, unknown>)[key] = orig;
    }
  };
  restore("window", ORIG_WINDOW);
  restore("document", ORIG_DOCUMENT);
  restore("HTMLElement", ORIG_HTMLELEMENT);
  restore("MutationObserver", ORIG_MO);
  restore("ResizeObserver", ORIG_RO);
  restore("requestAnimationFrame", ORIG_RAF);
  restore("cancelAnimationFrame", ORIG_CAF);
});

describe("lightbox pull-to-dismiss visuals", () => {
  it("parses pull offset CSS values and clamps non-positive values to 0", () => {
    expect(parsePullOffsetPx("")).toBe(0);
    expect(parsePullOffsetPx(null)).toBe(0);
    expect(parsePullOffsetPx("0px")).toBe(0);
    expect(parsePullOffsetPx("-24px")).toBe(0);
    expect(parsePullOffsetPx("90px")).toBe(90);
    expect(parsePullOffsetPx("184.5px")).toBe(184.5);
  });

  it("scales photo from 1 to 0.88 while fading backdrop and HUD in lockstep", () => {
    const rest = computePullDismissState(0);
    expect(rest).toEqual({
      active: false,
      progress: 0,
      photoScale: 1,
      backdropOpacity: 1,
      hudOpacity: 1,
    });

    const half = computePullDismissState(LIGHTBOX_PULL_DISMISS_DISTANCE_PX / 2);
    expect(half.active).toBe(true);
    expect(half.progress).toBeCloseTo(0.5, 4);
    expect(half.photoScale).toBeCloseTo(0.94, 4);
    expect(half.backdropOpacity).toBeLessThan(0.7);
    expect(half.backdropOpacity).toBeGreaterThan(0.3);
    expect(half.hudOpacity).toBe(0);

    const full = computePullDismissState(LIGHTBOX_PULL_DISMISS_DISTANCE_PX);
    expect(full.active).toBe(true);
    expect(full.progress).toBe(1);
    expect(full.photoScale).toBe(LIGHTBOX_PULL_MIN_SCALE);
    expect(full.backdropOpacity).toBeCloseTo(0.08, 4);
    expect(full.hudOpacity).toBe(0);

    const beyond = computePullDismissState(LIGHTBOX_PULL_DISMISS_DISTANCE_PX * 2);
    expect(beyond.progress).toBe(1);
    expect(beyond.photoScale).toBe(LIGHTBOX_PULL_MIN_SCALE);
  });

  it("degrades pull-to-dismiss to zero-displacement opacity-only under prefers-reduced-motion", () => {
    const reduced = computePullDismissState(120, { reducedMotion: true });
    expect(reduced.active).toBe(true);
    expect(reduced.photoScale).toBe(1);
    expect(reduced.backdropOpacity).toBeLessThan(1);
    expect(reduced.hudOpacity).toBeLessThan(1);
  });

  it("defines Zero-Tint backdrop fade, opaque photo scaling, and reduced-motion override in globals.css", () => {
    const css = readFileSync(resolve(ROOT, "src/app/globals.css"), "utf8");
    expect(css).toContain(".veil-lightbox-portal");
    expect(css).toContain("opacity: 1 !important");
    expect(css).toContain("var(--veil-pull-scale");
    expect(css).toContain("var(--veil-pull-backdrop-opacity");
    expect(css).toContain("var(--veil-pull-hud-opacity");
    expect(css).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.veil-lightbox-portal/
    );
  });
});

describe("lightbox zoom HUD retreat and desktop docked sidebar layout", () => {
  it("hides and applies inert to bottom filmstrip when zoom > 1 on desktop while keeping desktop top toolbar visible", () => {
    const resting = resolveLightboxHudState({
      isDesktop: true,
      metaOpen: false,
      stripOpen: true,
      zoomLevel: 1,
    });
    expect(resting.isZoomed).toBe(false);
    expect(resting.stripHidden).toBe(false);
    expect(resting.stripInert).toBe(false);
    expect(resting.mobileTopHudHidden).toBe(false);
    expect(resting.desktopDocked).toBe(false);
    expect(resting.dockInsetPx).toBe(0);

    const zoomed = resolveLightboxHudState({
      isDesktop: true,
      metaOpen: false,
      stripOpen: true,
      zoomLevel: 1.6,
    });
    expect(zoomed.isZoomed).toBe(true);
    expect(zoomed.stripHidden).toBe(true);
    expect(zoomed.stripInert).toBe(true);
    expect(zoomed.mobileTopHudHidden).toBe(false);

    const restored = resolveLightboxHudState({
      isDesktop: true,
      metaOpen: false,
      stripOpen: true,
      zoomLevel: 1.0,
    });
    expect(restored.isZoomed).toBe(false);
    expect(restored.stripHidden).toBe(false);
    expect(restored.stripInert).toBe(false);
  });

  it("hides and applies inert to both bottom filmstrip and top toolbar on mobile when zoomed", () => {
    const zoomedMobile = resolveLightboxHudState({
      isDesktop: false,
      metaOpen: false,
      stripOpen: true,
      zoomLevel: 1.25,
    });
    expect(zoomedMobile.isZoomed).toBe(true);
    expect(zoomedMobile.stripHidden).toBe(true);
    expect(zoomedMobile.stripInert).toBe(true);
    expect(zoomedMobile.mobileTopHudHidden).toBe(true);
    expect(zoomedMobile.desktopDocked).toBe(false);
    expect(zoomedMobile.dockInsetPx).toBe(0);

    const restoredMobile = resolveLightboxHudState({
      isDesktop: false,
      metaOpen: false,
      stripOpen: true,
      zoomLevel: 1,
    });
    expect(restoredMobile.mobileTopHudHidden).toBe(false);
    expect(restoredMobile.stripHidden).toBe(false);
    expect(restoredMobile.stripInert).toBe(false);
  });

  it("docks the metadata sidebar on desktop when open and yields fixed right inset", () => {
    const docked = resolveLightboxHudState({
      isDesktop: true,
      metaOpen: true,
      stripOpen: true,
      zoomLevel: 1,
    });
    expect(docked.desktopDocked).toBe(true);
    expect(docked.dockInsetPx).toBe(LIGHTBOX_DESKTOP_SIDEBAR_WIDTH_PX);
    expect(docked.sheetOccludesStrip).toBe(false);
    expect(docked.stripHidden).toBe(false);

    const mobileSheet = resolveLightboxHudState({
      isDesktop: false,
      metaOpen: true,
      stripOpen: true,
      zoomLevel: 1,
    });
    expect(mobileSheet.desktopDocked).toBe(false);
    expect(mobileSheet.dockInsetPx).toBe(0);
    expect(mobileSheet.sheetOccludesStrip).toBe(true);
    expect(mobileSheet.stripInert).toBe(true);
  });
});

describe("Image Metadata section pruning", () => {
  const baseImage: GalleryImage = {
    id: 501,
    sort_order: 1,
    width: null,
    height: null,
    orientation: null,
    status: "ready",
  };

  it("omits dimensions, orientation, release date, models, gallery, and tags when empty", () => {
    const emptyMeta: ImageMeta = {
      id: 501,
      sort_order: 1,
      width: null,
      height: null,
      orientation: null,
      tags: [],
      gallery: undefined,
    };

    const sections = resolveImageMetadataSections({
      current: baseImage,
      meta: emptyMeta,
      metaLoading: false,
      metaError: null,
      galleryId: 10,
      title: "[Xiuren] No.100 Sample",
    });

    expect(sections.sizeLabel).toBeNull();
    expect(sections.orientationLabel).toBeNull();
    expect(sections.releaseDateLabel).toBeNull();
    expect(sections.models).toEqual([]);
    expect(sections.hasBasicsSection).toBe(false);
    expect(sections.hasGallerySection).toBe(false);
    expect(sections.hasTagsSection).toBe(false);
    expect(sections.showEmptyFallback).toBe(true);
  });

  it("renders only populated sections without empty placeholders when tags and gallery are missing", () => {
    const sizedImage: GalleryImage = {
      ...baseImage,
      width: 1200,
      height: 1800,
      orientation: "portrait",
    };
    const metaWithoutExtras: ImageMeta = {
      id: 501,
      sort_order: 1,
      width: 1200,
      height: 1800,
      orientation: "portrait",
      tags: [],
      gallery: undefined,
    };

    const sections = resolveImageMetadataSections({
      current: sizedImage,
      meta: metaWithoutExtras,
      metaLoading: false,
      metaError: null,
      galleryId: 10,
      title: "[Xiuren] No.100 Sample",
    });

    expect(sections.sizeLabel).toBe("1200 × 1800");
    expect(sections.orientationLabel).toBe("竖构图");
    expect(sections.hasBasicsSection).toBe(true);
    expect(sections.hasGallerySection).toBe(false);
    expect(sections.hasTagsSection).toBe(false);
    expect(sections.showEmptyFallback).toBe(false);
  });
});

describe("AppLightbox component behavior", () => {
  it("syncs pull-down offset from .yarl__container to .yarl__portal CSS vars and freezes backdrop on exiting", () => {
    const env = createFakeBrowserEnv({ isDesktop: true, reducedMotion: false });
    const onClose = vi.fn();

    const { lightboxProps } = renderLightbox({
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose,
      onIndexChange: vi.fn(),
    });

    const portalCfg = lightboxProps.portal as {
      container: { className: string };
    };
    expect(portalCfg.container.className).toContain("theme-dark");
    expect(portalCfg.container.className).toContain("veil-lightbox-portal");

    // Simulate YARL dragging down 180px
    env.setPullOffset("180px");
    expect(env.portalEl.getAttribute("data-pulling")).toBe("true");
    expect(env.portalEl.style.getPropertyValue("--veil-pull-scale")).toBe("0.88");
    expect(
      env.portalEl.style.getPropertyValue("--veil-pull-backdrop-opacity")
    ).toBe("0.08");
    expect(env.portalEl.style.getPropertyValue("--veil-pull-hud-opacity")).toBe(
      "0"
    );

    // Exiting freezes current faded state even when YARL clears --yarl__pull_offset
    const onHandlers = lightboxProps.on as { exiting: () => void };
    onHandlers.exiting();
    env.setPullOffset(null);
    expect(
      env.portalEl.style.getPropertyValue("--veil-pull-backdrop-opacity")
    ).toBe("0.08");
  });

  it("keeps photo scale at 1 during pull-down under prefers-reduced-motion", () => {
    const env = createFakeBrowserEnv({ isDesktop: false, reducedMotion: true });

    renderLightbox({
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });

    env.setPullOffset("150px");
    expect(env.portalEl.getAttribute("data-pulling")).toBe("true");
    expect(env.portalEl.style.getPropertyValue("--veil-pull-scale")).toBe("1");
    expect(
      Number(env.portalEl.style.getPropertyValue("--veil-pull-backdrop-opacity"))
    ).toBeLessThan(1);
  });

  it("fades out and inerts bottom filmstrip on desktop zoom and both top/bottom HUD on mobile zoom, restoring at zoom=1", () => {
    // Desktop
    createFakeBrowserEnv({ isDesktop: true });
    const baseProps = {
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    };

    const initialDesktop = renderLightbox(baseProps);
    expect(initialDesktop.hudHtml).toContain('data-lightbox-strip="true"');
    expect(initialDesktop.hudHtml).not.toContain('data-lightbox-strip="true" inert=""');

    const onDesktop = initialDesktop.lightboxProps.on as {
      zoom: (payload: { zoom: number }) => void;
    };
    onDesktop.zoom({ zoom: 1.6 });
    const zoomedDesktop = renderLightbox(baseProps);
    expect(zoomedDesktop.hudHtml).toMatch(
      /data-lightbox-strip="true"[^>]*inert=""/
    );
    expect(zoomedDesktop.hudHtml).toMatch(
      /data-lightbox-strip="true"[^>]*aria-hidden="true"/
    );
    expect(zoomedDesktop.hudHtml).not.toMatch(
      /data-lightbox-top-toolbar="true"[^>]*inert=""/
    );

    onDesktop.zoom({ zoom: 1 });
    const restoredDesktop = renderLightbox(baseProps);
    expect(restoredDesktop.hudHtml).not.toMatch(
      /data-lightbox-strip="true"[^>]*inert=""/
    );

    // Mobile
    resetHarness();
    createFakeBrowserEnv({ isDesktop: false });
    const initialMobile = renderLightbox(baseProps);
    const onMobile = initialMobile.lightboxProps.on as {
      zoom: (payload: { zoom: number }) => void;
    };
    onMobile.zoom({ zoom: 1.8 });
    const zoomedMobile = renderLightbox(baseProps);
    expect(zoomedMobile.hudHtml).toMatch(
      /data-lightbox-strip="true"[^>]*inert=""/
    );
    expect(zoomedMobile.hudHtml).toMatch(
      /data-lightbox-top-title="true"[^>]*inert=""/
    );
    expect(zoomedMobile.hudHtml).toMatch(
      /data-lightbox-top-toolbar="true"[^>]*inert=""/
    );

    onMobile.zoom({ zoom: 1 });
    const restoredMobile = renderLightbox(baseProps);
    expect(restoredMobile.hudHtml).not.toMatch(
      /data-lightbox-top-toolbar="true"[^>]*inert=""/
    );
    expect(restoredMobile.hudHtml).not.toMatch(
      /data-lightbox-strip="true"[^>]*inert=""/
    );
  });

  it("docks desktop Image Metadata sidebar on right, yields stage/toolbar/strip, hides empty sections, and closes metadata first on Esc", () => {
    const env = createFakeBrowserEnv({ isDesktop: true });
    const onClose = vi.fn();
    const baseProps = {
      images: SAMPLE_IMAGES,
      index: 1, // width/height/orientation are all null
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose,
      onIndexChange: vi.fn(),
    };

    const closedRender = renderLightbox(baseProps);
    const closedStyles = closedRender.lightboxProps.styles as {
      container: { right?: string };
    };
    expect(closedStyles.container.right).toBe("0px");
    expect(closedRender.hudHtml).toMatch(/aria-label="图片信息"[^>]*inert=""/);

    // Press "i" to open docked metadata sidebar
    env.dispatchKeydown("i");
    const openRender = renderLightbox(baseProps);
    const openStyles = openRender.lightboxProps.styles as {
      container: { right?: string };
    };
    expect(openStyles.container.right).toBe(
      `${LIGHTBOX_DESKTOP_SIDEBAR_WIDTH_PX}px`
    );
    expect(openRender.hudHtml).toContain('data-docked="true"');
    expect(openRender.hudHtml).toContain("right:336px");
    expect(openRender.hudHtml).toContain("left:calc((100% - 320px) / 2)");
    expect(openRender.hudHtml).not.toMatch(/aria-label="图片信息"[^>]*inert=""/);
    // Empty metadata groups must not show placeholder dashes or empty sections
    expect(openRender.hudHtml).not.toContain(">—<");
    expect(openRender.hudHtml).not.toContain("暂无扩展标签信息");
    expect(openRender.hudHtml).not.toContain('data-meta-section="basics"');

    // First Esc closes metadata sidebar without closing lightbox
    const firstEsc = env.dispatchKeydown("Escape");
    expect(firstEsc.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    const afterFirstEsc = renderLightbox(baseProps);
    expect(afterFirstEsc.hudHtml).toMatch(/aria-label="图片信息"[^>]*inert=""/);

    // Second Esc closes the lightbox
    env.dispatchKeydown("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("preserves Canonical Image URLs without cache-busting query params across slides and filmstrip", () => {
    createFakeBrowserEnv({ isDesktop: true });
    const { lightboxProps, hudHtml } = renderLightbox({
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });

    const slides = lightboxProps.slides as Array<{ src: string }>;
    expect(slides.map((s) => s.src)).toEqual([
      "/api/image/1001",
      "/api/image/1002",
    ]);
    expect(hudHtml).toContain('src="/api/image/1001"');
    expect(hudHtml).not.toContain("?r=");

    // Same-URL Retry increments slideContainer Fragment key without changing Canonical Image URL
    const renderFns = lightboxProps.render as {
      slideContainer: (args: {
        slide: { id: number };
        children: ReactNode;
      }) => ReactElement;
      iconError: () => ReactElement;
    };
    const beforeRetry = renderFns.slideContainer({
      slide: { id: 1001 },
      children: createElement("img", { src: "/api/image/1001" }),
    });
    expect(beforeRetry.key).toBe("0");

    const errorTree = renderFns.iconError();
    const errorChildren = (errorTree.props as { children?: ReactNode[] }).children;
    const retryBtn = Array.isArray(errorChildren) ? errorChildren[1] : null;
    expect(isValidElement(retryBtn)).toBe(true);
    if (isValidElement(retryBtn)) {
      (retryBtn.props as { onClick: () => void }).onClick();
    }

    const afterRetryRender = renderLightbox({
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });
    const afterSlides = afterRetryRender.lightboxProps.slides as Array<{
      src: string;
    }>;
    expect(afterSlides[0]?.src).toBe("/api/image/1001");
    const afterSlideContainer = (
      afterRetryRender.lightboxProps.render as {
        slideContainer: (args: {
          slide: { id: number };
          children: ReactNode;
        }) => ReactElement;
      }
    ).slideContainer({
      slide: { id: 1001 },
      children: createElement("img", { src: "/api/image/1001" }),
    });
    expect(afterSlideContainer.key).toBe("1");
  });

  it("toggles pure immersive mode on desktop H key, tightens stage padding, inerts HUD, and restores on Esc/I/T", () => {
    const env = createFakeBrowserEnv({ isDesktop: true });
    const onClose = vi.fn();
    const baseProps = {
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose,
      onIndexChange: vi.fn(),
    };

    const initial = renderLightbox(baseProps);
    const initialSlideStyles = (initial.lightboxProps.styles as {
      slide: Record<string, string>;
    }).slide;
    expect(initialSlideStyles.paddingTop).toBe("64px");
    expect(initialSlideStyles.paddingLeft).toBe("76px");
    expect(initial.hudHtml).not.toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);

    // Press H -> enter pure immersive mode
    const hPress = env.dispatchKeydown("h");
    expect(hPress.defaultPrevented).toBe(true);
    const hidden = renderLightbox(baseProps);
    const hiddenSlideStyles = (hidden.lightboxProps.styles as {
      slide: Record<string, string>;
    }).slide;
    expect(hiddenSlideStyles.paddingTop).toBe("8px");
    expect(hiddenSlideStyles.paddingBottom).toBe("8px");
    expect(hiddenSlideStyles.paddingLeft).toBe("8px");
    expect(hiddenSlideStyles.paddingRight).toBe("8px");
    expect(hidden.hudHtml).toMatch(/data-lightbox-top-title="true"[^>]*inert=""/);
    expect(hidden.hudHtml).toMatch(/data-lightbox-top-title="true"[^>]*aria-hidden="true"/);
    expect(hidden.hudHtml).toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);
    expect(hidden.hudHtml).toMatch(/data-lightbox-strip="true"[^>]*inert=""/);

    // Press Esc while hidden -> restores HUD first without closing lightbox
    const firstEsc = env.dispatchKeydown("Escape");
    expect(firstEsc.defaultPrevented).toBe(true);
    expect(firstEsc.stopped).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    const restoredAfterEsc = renderLightbox(baseProps);
    expect(restoredAfterEsc.hudHtml).not.toMatch(
      /data-lightbox-top-toolbar="true"[^>]*inert=""/
    );

    // Hide again with H, then press I -> restores HUD and opens metadata sidebar
    env.dispatchKeydown("H");
    renderLightbox(baseProps);
    env.dispatchKeydown("i");
    const afterI = renderLightbox(baseProps);
    expect(afterI.hudHtml).not.toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);
    expect(afterI.hudHtml).not.toMatch(/aria-label="图片信息"[^>]*inert=""/);

    // Hide with H -> also hides metadata sidebar; press T -> restores HUD and keeps strip visible
    env.dispatchKeydown("h");
    const hiddenAgain = renderLightbox(baseProps);
    expect(hiddenAgain.hudHtml).toMatch(/aria-label="图片信息"[^>]*inert=""/);
    env.dispatchKeydown("t");
    const afterT = renderLightbox(baseProps);
    expect(afterT.hudHtml).not.toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);
    expect(afterT.hudHtml).not.toMatch(/data-lightbox-strip="true"[^>]*inert=""/);
  });

  it("exposes a Pure View (H) toolbar button, shows an auto-fading opaque recovery hint, and provides a desktop corner restore button", () => {
    vi.useFakeTimers();
    try {
      const desktopEnv = createFakeBrowserEnv({ isDesktop: true });
      const baseProps = {
        images: SAMPLE_IMAGES,
        index: 0,
        total: 2,
        title: "[Xiuren] No.100 Sample",
        onClose: vi.fn(),
        onIndexChange: vi.fn(),
      };

      const initial = renderLightbox(baseProps);
      expect(initial.hudHtml).toContain('aria-label="隐藏界面进入纯净看图"');
      expect(initial.hudHtml).toContain('title="纯净看图 (H)"');
      expect(initial.hudHtml).not.toContain('data-lightbox-immersive-restore="true"');
      expect(initial.hudHtml).toMatch(
        /data-lightbox-immersive-hint="true"[^>]*data-visible="false"/
      );

      // Click the toolbar button to enter pure immersive mode
      const pureBtn = findFirstElement(
        initial.hudTree,
        (el) => el.props["aria-label"] === "隐藏界面进入纯净看图"
      );
      expect(pureBtn).toBeDefined();
      (pureBtn!.props.onClick as (e: { detail: number }) => void)({ detail: 1 });

      const hidden = renderLightbox(baseProps);
      expect(hidden.hudHtml).toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);
      expect(hidden.hudHtml).toMatch(
        /data-lightbox-immersive-hint="true"[^>]*data-visible="true"/
      );
      expect(hidden.hudHtml).toContain("按 H 或 Esc 恢复界面");

      const hintTag = hidden.hudHtml.match(
        /<div[^>]*data-lightbox-immersive-hint="true"[^>]*>/
      )?.[0];
      expect(hintTag).toContain("bg-surface");
      expect(hintTag).toContain("border-border");
      expect(hintTag).not.toContain("backdrop-blur");
      expect(hintTag).not.toContain("shadow-");

      // Auto-fades after 2.2s
      vi.advanceTimersByTime(2200);
      const afterFade = renderLightbox(baseProps);
      expect(afterFade.hudHtml).toMatch(
        /data-lightbox-immersive-hint="true"[^>]*data-visible="false"/
      );

      // Desktop corner restore button recovers HUD on click
      const restoreBtn = findFirstElement(
        afterFade.hudTree,
        (el) => el.props["data-lightbox-immersive-restore"] === "true"
      );
      expect(restoreBtn).toBeDefined();
      expect(restoreBtn!.props.title).toBe("恢复界面 (H / Esc)");
      (restoreBtn!.props.onClick as (e: { detail: number; stopPropagation: () => void }) => void)({
        detail: 1,
        stopPropagation: vi.fn(),
      });

      const restored = renderLightbox(baseProps);
      expect(restored.hudHtml).not.toMatch(/data-lightbox-top-toolbar="true"[^>]*inert=""/);
      expect(restored.hudHtml).not.toContain('data-lightbox-immersive-restore="true"');

      // Mobile recovery hint wording
      resetHarness();
      const mobileEnv = createFakeBrowserEnv({ isDesktop: false });
      renderLightbox(baseProps);
      mobileEnv.dispatchKeydown("h");
      const mobileHidden = renderLightbox(baseProps);
      expect(mobileHidden.hudHtml).toContain("轻点画面恢复界面");
      expect(mobileHidden.hudHtml).not.toContain('data-lightbox-immersive-restore="true"');
      void desktopEnv;
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows desktop bottom-left transient tabular-nums zoom pill on zoom changes and auto-fades after 2s", () => {
    vi.useFakeTimers();
    try {
      createFakeBrowserEnv({ isDesktop: true });
      const baseProps = {
        images: SAMPLE_IMAGES,
        index: 0,
        total: 2,
        title: "[Xiuren] No.100 Sample",
        onClose: vi.fn(),
        onIndexChange: vi.fn(),
      };

      const initial = renderLightbox(baseProps);
      expect(initial.hudHtml).not.toMatch(/data-lightbox-zoom-pill="true"[^>]*data-visible="true"/);

      const onHandlers = initial.lightboxProps.on as {
        zoom: (payload: { zoom: number }) => void;
      };
      onHandlers.zoom({ zoom: 2 });
      const zoomed = renderLightbox(baseProps);
      expect(zoomed.hudHtml).toMatch(/data-lightbox-zoom-pill="true"[^>]*data-visible="true"/);
      expect(zoomed.hudHtml).toContain("tabular-nums");
      expect(zoomed.hudHtml).toContain("200%");
      expect(zoomed.hudHtml).not.toContain("shadow-");

      // Transient zoom pill and meta aside/sheet must use opaque bg-surface without backdrop-blur
      const zoomPillTag = zoomed.hudHtml.match(
        /<div[^>]*data-lightbox-zoom-pill="true"[^>]*>/
      )?.[0];
      expect(zoomPillTag).toBeDefined();
      expect(zoomPillTag).toContain("bg-surface");
      expect(zoomPillTag).toContain("border-border");
      expect(zoomPillTag).not.toContain("bg-surface/");
      expect(zoomPillTag).not.toContain("backdrop-blur");

      const asideTag = zoomed.hudHtml.match(
        /<aside[^>]*aria-label="图片信息"[^>]*>/
      )?.[0];
      expect(asideTag).toBeDefined();
      expect(asideTag).toContain("bg-surface");
      expect(asideTag).toContain("border-border");
      expect(asideTag).not.toContain("bg-surface/");
      expect(asideTag).not.toContain("backdrop-blur");

      vi.advanceTimersByTime(1999);
      const stillVisible = renderLightbox(baseProps);
      expect(stillVisible.hudHtml).toMatch(
        /data-lightbox-zoom-pill="true"[^>]*data-visible="true"/
      );

      vi.advanceTimersByTime(2);
      const faded = renderLightbox(baseProps);
      expect(faded.hudHtml).not.toMatch(
        /data-lightbox-zoom-pill="true"[^>]*data-visible="true"/
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles 3-stage smart double-click zoom via zoomRef and disables YARL default double-click zoom", () => {
    const env = createFakeBrowserEnv({ isDesktop: true });
    const changeZoom = vi.fn();
    const baseProps = {
      images: [
        {
          id: 2001,
          sort_order: 1,
          width: 2400,
          height: 3600,
          orientation: "portrait",
          status: "ready",
        },
      ],
      index: 0,
      total: 1,
      title: "[Xiuren] No.200 HighRes",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    };

    const rendered = renderLightbox(baseProps);
    const zoomCfg = rendered.lightboxProps.zoom as {
      ref: { current: unknown };
      doubleClickDelay?: number;
      doubleTapDelay?: number;
    };
    expect(zoomCfg.doubleClickDelay).toBe(0);
    expect(zoomCfg.doubleTapDelay).toBe(0);

    // Populate zoomRef as YARL's Zoom plugin would
    zoomCfg.ref.current = {
      zoom: 1,
      minZoom: 1,
      maxZoom: 8,
      offsetX: 0,
      offsetY: 0,
      disabled: false,
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      changeZoom,
    };

    const imgTarget = {
      tagName: "IMG",
      closest: (sel: string) => (sel.includes("yarl__slide_wrapper") ? {} : null),
    };

    // First double-click (fit 1 -> fill 2)
    env.containerEl.dispatch("pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 600,
      clientY: 450,
      timeStamp: 100,
      target: imgTarget,
    });
    env.containerEl.dispatch("pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 600,
      clientY: 450,
      timeStamp: 120,
      target: imgTarget,
    });
    env.containerEl.dispatch("pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 602,
      clientY: 451,
      timeStamp: 240,
      target: imgTarget,
    });
    env.containerEl.dispatch("pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      clientX: 602,
      clientY: 451,
      timeStamp: 260,
      target: imgTarget,
    });

    expect(changeZoom).toHaveBeenCalledTimes(1);
    expect(changeZoom.mock.calls[0]?.[0]).toBeCloseTo(2, 2);
  });

  it("supports mobile single-tap immersive toggle and swipe-up metadata drawer while ignoring drags", () => {
    vi.useFakeTimers();
    try {
      const env = createFakeBrowserEnv({ isDesktop: false });
      const baseProps = {
        images: SAMPLE_IMAGES,
        index: 0,
        total: 2,
        title: "[Xiuren] No.100 Sample",
        onClose: vi.fn(),
        onIndexChange: vi.fn(),
      };

      const initial = renderLightbox(baseProps);
      expect(
        (initial.lightboxProps.controller as { closeOnBackdropClick?: boolean })
          .closeOnBackdropClick
      ).toBe(false);

      const stageTarget = {
        tagName: "IMG",
        closest: (sel: string) => (sel.includes("yarl__slide") ? {} : null),
      };

      // Single tap on photo toggles immersive mode after double-tap delay
      env.containerEl.dispatch("pointerdown", {
        pointerId: 10,
        pointerType: "touch",
        clientX: 180,
        clientY: 320,
        timeStamp: 100,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerup", {
        pointerId: 10,
        pointerType: "touch",
        clientX: 182,
        clientY: 321,
        timeStamp: 140,
        target: stageTarget,
      });
      vi.advanceTimersByTime(320);

      const immersive = renderLightbox(baseProps);
      expect(immersive.hudHtml).toMatch(
        /data-lightbox-top-toolbar="true"[^>]*inert=""/
      );

      // Swipe up past threshold opens mobile Image Metadata drawer and restores chrome
      env.containerEl.dispatch("pointerdown", {
        pointerId: 11,
        pointerType: "touch",
        clientX: 180,
        clientY: 500,
        timeStamp: 1000,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointermove", {
        pointerId: 11,
        pointerType: "touch",
        clientX: 182,
        clientY: 420,
        timeStamp: 1060,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerup", {
        pointerId: 11,
        pointerType: "touch",
        clientX: 182,
        clientY: 410,
        timeStamp: 1100,
        target: stageTarget,
      });

      const sheetOpened = renderLightbox(baseProps);
      expect(sheetOpened.hudHtml).not.toMatch(/aria-label="图片信息"[^>]*inert=""/);
      expect(sheetOpened.hudHtml).not.toMatch(
        /data-lightbox-top-toolbar="true"[^>]*inert=""/
      );

      // Esc closes mobile sheet, re-applies inert, and keeps lightbox open
      env.dispatchKeydown("Escape");
      const sheetClosed = renderLightbox(baseProps);
      expect(sheetClosed.hudHtml).toMatch(/aria-label="图片信息"[^>]*inert=""/);

      // Horizontal drag must NOT toggle immersive chrome
      env.containerEl.dispatch("pointerdown", {
        pointerId: 12,
        pointerType: "touch",
        clientX: 220,
        clientY: 320,
        timeStamp: 2000,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerup", {
        pointerId: 12,
        pointerType: "touch",
        clientX: 140,
        clientY: 322,
        timeStamp: 2080,
        target: stageTarget,
      });
      vi.advanceTimersByTime(320);
      const afterDrag = renderLightbox(baseProps);
      expect(afterDrag.hudHtml).not.toMatch(
        /data-lightbox-top-toolbar="true"[^>]*inert=""/
      );

      // Double-tap zooms via smart zoom and must NOT toggle immersive chrome
      const zoomCfg = afterDrag.lightboxProps.zoom as {
        ref: { current: unknown };
      };
      const changeZoom = vi.fn();
      zoomCfg.ref.current = {
        zoom: 1,
        minZoom: 1,
        maxZoom: 8,
        offsetX: 0,
        offsetY: 0,
        disabled: false,
        zoomIn: vi.fn(),
        zoomOut: vi.fn(),
        changeZoom,
      };
      env.containerEl.dispatch("pointerdown", {
        pointerId: 13,
        pointerType: "touch",
        clientX: 180,
        clientY: 300,
        timeStamp: 3000,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerup", {
        pointerId: 13,
        pointerType: "touch",
        clientX: 180,
        clientY: 300,
        timeStamp: 3030,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerdown", {
        pointerId: 14,
        pointerType: "touch",
        clientX: 182,
        clientY: 301,
        timeStamp: 3160,
        target: stageTarget,
      });
      env.containerEl.dispatch("pointerup", {
        pointerId: 14,
        pointerType: "touch",
        clientX: 182,
        clientY: 301,
        timeStamp: 3210,
        target: stageTarget,
      });
      vi.advanceTimersByTime(350);
      expect(changeZoom).toHaveBeenCalledTimes(1);
      const afterDoubleTap = renderLightbox(baseProps);
      expect(afterDoubleTap.hudHtml).not.toMatch(
        /data-lightbox-top-toolbar="true"[^>]*inert=""/
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("centers virtualized filmstrip window when jumping directly to index 80 in a 120-image gallery", () => {
    createFakeBrowserEnv({ isDesktop: true });
    const manyImages: GalleryImage[] = Array.from({ length: 120 }, (_, i) => ({
      id: 6000 + i,
      sort_order: i + 1,
      width: 1200,
      height: 1800,
      orientation: "portrait",
      status: "ready",
    }));

    const rendered = renderLightbox({
      images: manyImages,
      index: 80,
      total: 120,
      title: "[Xiuren] No.999 Mid Jump",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });

    const mountedThumbs = rendered.hudHtml.match(/data-thumb-index="\d+"/g) ?? [];
    expect(mountedThumbs.length).toBeGreaterThan(10);
    expect(mountedThumbs.length).toBeLessThan(48);
    expect(rendered.hudHtml).toContain('data-thumb-index="80"');
    expect(rendered.hudHtml).toContain("/api/image/6080");
    expect(rendered.hudHtml).not.toContain('data-thumb-index="0"');
    expect(rendered.hudHtml).not.toContain("/api/image/6000");
    expect(rendered.hudHtml).not.toContain('data-thumb-index="119"');
  });

  it("virtualizes bottom filmstrip DOM on 120-image galleries while preserving on-demand thumbnail window", () => {
    createFakeBrowserEnv({ isDesktop: true });
    const manyImages: GalleryImage[] = Array.from({ length: 120 }, (_, i) => ({
      id: 5000 + i,
      sort_order: i + 1,
      width: 1200,
      height: 1800,
      orientation: "portrait",
      status: "ready",
    }));

    const rendered = renderLightbox({
      images: manyImages,
      index: 0,
      total: 120,
      title: "[Xiuren] No.999 Long Set",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });

    const mountedThumbs = rendered.hudHtml.match(/data-thumb-index="\d+"/g) ?? [];
    const loadedThumbImgs = rendered.hudHtml.match(/src="\/api\/image\/5\d+"/g) ?? [];

    // Mounted DOM nodes must be strictly windowed (well below 120)
    expect(mountedThumbs.length).toBeGreaterThan(10);
    expect(mountedThumbs.length).toBeLessThan(45);
    // On-demand image requests must never bulk-fetch all 120 thumbnails
    expect(loadedThumbImgs.length).toBeGreaterThan(0);
    expect(loadedThumbImgs.length).toBeLessThan(35);
    // Far-away index 100 must NOT be mounted or fetched
    expect(rendered.hudHtml).not.toContain('data-thumb-index="100"');
    expect(rendered.hudHtml).not.toContain("/api/image/5100");
    // Canonical Image URL without cache-busting query
    expect(rendered.hudHtml).not.toContain("?r=");
  });

  it("attaches iOS Safari gesturestart containment to the lightbox portal when open", () => {
    const env = createFakeBrowserEnv({ isDesktop: false });
    renderLightbox({
      images: SAMPLE_IMAGES,
      index: 0,
      total: 2,
      title: "[Xiuren] No.100 Sample",
      onClose: vi.fn(),
      onIndexChange: vi.fn(),
    });

    const gesture = env.portalEl.dispatch("gesturestart", { target: env.portalEl });
    expect(gesture.defaultPrevented).toBe(true);
  });
});

describe("lightbox immersive HUD & mobile swipe-up pure helpers", () => {
  it("hides all HUD, removes dock inset, and tightens stage padding when chromeVisible is false", () => {
    const immersive = resolveLightboxHudState({
      isDesktop: true,
      metaOpen: true,
      stripOpen: true,
      zoomLevel: 1,
      chromeVisible: false,
    });
    expect(immersive.chromeHidden).toBe(true);
    expect(immersive.topHudHidden).toBe(true);
    expect(immersive.navHidden).toBe(true);
    expect(immersive.stripHidden).toBe(true);
    expect(immersive.stripInert).toBe(true);
    expect(immersive.desktopDocked).toBe(false);
    expect(immersive.dockInsetPx).toBe(0);
    expect(immersive.stagePadding).toEqual({
      paddingTop: "8px",
      paddingBottom: "8px",
      paddingLeft: "8px",
      paddingRight: "8px",
    });
  });

  it("evaluates mobile swipe-up thresholds and respects reduced-motion pull preview", () => {
    expect(LIGHTBOX_SHEET_OPEN_THRESHOLD_PX).toBeGreaterThanOrEqual(48);
    expect(
      shouldTriggerSheetOpenFromSwipeUp({
        deltaX: 4,
        deltaY: -72,
        durationMs: 250,
      })
    ).toBe(true);
    // Horizontal swipe must not open metadata sheet
    expect(
      shouldTriggerSheetOpenFromSwipeUp({
        deltaX: -90,
        deltaY: -65,
        durationMs: 200,
      })
    ).toBe(false);
    // Downward pull must not open metadata sheet (reserved for pull-to-dismiss)
    expect(
      shouldTriggerSheetOpenFromSwipeUp({
        deltaX: 0,
        deltaY: 80,
        durationMs: 200,
      })
    ).toBe(false);
    // Reduced motion suppresses intermediate displacement while still opening at release
    expect(
      computeSheetPullUpOffsetPx({
        deltaX: 2,
        deltaY: -40,
        reducedMotion: true,
      })
    ).toBe(0);
    expect(
      computeSheetPullUpOffsetPx({
        deltaX: 2,
        deltaY: -40,
        reducedMotion: false,
      })
    ).toBe(40);
  });
});
