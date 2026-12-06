import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InteractionsContextValue } from "@/components/InteractionsProvider";
import type { GalleryListItem } from "@/lib/types";
import {
  FEED_BEFORE_LEAVE_EVENT,
  consumePopRestoreEligibility,
  resetFeedNavigationTrackerForTests,
} from "@/lib/feed-scroll-cache";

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
import GalleryBackButton from "@/components/GalleryBackButton";
import {
  IN_APP_NAV_MAX_DEPTH,
  IN_APP_NAV_STORAGE_KEY,
  canNavigateBackInSite,
  consumeInAppBackNavigation,
  markInAppNavigation,
  resetInAppNavigationForTests,
  shouldOpenCardInNewTab,
} from "@/lib/in-app-navigation";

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

function makeGallery(id = 447): GalleryListItem {
  return {
    id,
    title: "[XingYan] Vol.447 Model A",
    series_number: "Vol.447",
    category: "XingYan",
    image_count: 42,
    uploaded_images: 42,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: 9001,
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
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (isValidElement(node)) {
    return collectText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_DOCUMENT = (globalThis as Record<string, unknown>).document;

function installFakeEnv(options: {
  desktopNewTab: boolean;
  historyLength?: number;
  referrer?: string;
  pathname?: string;
  search?: string;
  origin?: string;
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const mqlListeners = new Set<() => void>();
  let matchesDesktop = options.desktopNewTab;
  const backSpy = vi.fn();
  const storageMap = new Map<string, string>();

  const fakeWindow = {
    innerWidth: matchesDesktop ? 1280 : 390,
    location: {
      origin: options.origin ?? "https://veil.example",
      pathname: options.pathname ?? "/",
      search: options.search ?? "",
    },
    history: {
      length: options.historyLength ?? 1,
      back: backSpy,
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
    matchMedia: () => ({
      get matches() {
        return matchesDesktop;
      },
      addEventListener: (_type: string, cb: () => void) => {
        mqlListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        mqlListeners.delete(cb);
      },
    }),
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
  (globalThis as Record<string, unknown>).document = {
    referrer: options.referrer ?? "",
  };

  return {
    backSpy,
    setDesktop(next: boolean) {
      matchesDesktop = next;
      fakeWindow.innerWidth = next ? 1280 : 390;
      for (const cb of Array.from(mqlListeners)) cb();
    },
    on(type: string, cb: EventListener) {
      fakeWindow.addEventListener(type, cb);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
  resetInAppNavigationForTests();
  resetFeedNavigationTrackerForTests();
});

afterEach(() => {
  resetHarness();
  resetInAppNavigationForTests();
  resetFeedNavigationTrackerForTests();
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
  if (ORIG_DOCUMENT === undefined) {
    delete (globalThis as Record<string, unknown>).document;
  } else {
    (globalThis as Record<string, unknown>).document = ORIG_DOCUMENT;
  }
});

describe("GalleryCard mobile same-tab navigation & screen-reader hint", () => {
  it("resolves desktop new-tab vs mobile same-tab cleanly via matchMedia or innerWidth fallback", () => {
    expect(
      shouldOpenCardInNewTab({
        matchMedia: () => ({ matches: true }),
        innerWidth: 1280,
      })
    ).toBe(true);
    expect(
      shouldOpenCardInNewTab({
        matchMedia: () => ({ matches: false }),
        innerWidth: 390,
      })
    ).toBe(false);
    expect(
      shouldOpenCardInNewTab({
        matchMedia: () => ({ matches: false }),
        innerWidth: 1024, // touch tablet with hover: none
      })
    ).toBe(false);
    expect(
      shouldOpenCardInNewTab({ matchMedia: null, innerWidth: 767 })
    ).toBe(false);
    expect(
      shouldOpenCardInNewTab({ matchMedia: null, innerWidth: 768 })
    ).toBe(true);
  });

  it("opens in a new tab with screen-reader hint on desktop, and switches to same-tab without new-tab hint on mobile", () => {
    const env = installFakeEnv({ desktopNewTab: true });
    const gallery = makeGallery(447);

    // Desktop: target="_blank", rel="noopener noreferrer", and sr-only hint present
    const desktopTree = renderCard(gallery);
    const desktopLink = findElement(
      desktopTree,
      (el) => el.props.href === "/gallery/447"
    );
    expect(desktopLink).not.toBeNull();
    expect(desktopLink!.props.target).toBe("_blank");
    expect(desktopLink!.props.rel).toBe("noopener noreferrer");
    expect(collectText(desktopLink)).toContain("在新标签页打开");

    // Switch viewport to mobile -> same-tab navigation without target/rel or sr-only new-tab hint
    env.setDesktop(false);
    const mobileTree = renderCard(gallery);
    const mobileLink = findElement(
      mobileTree,
      (el) => el.props.href === "/gallery/447"
    );
    expect(mobileLink).not.toBeNull();
    expect(mobileLink!.props.target).toBeUndefined();
    expect(mobileLink!.props.rel).toBeUndefined();
    expect(collectText(mobileLink)).not.toContain("在新标签页打开");

    // Clicking mobile card notifies feed before leaving and records in-site origin
    const beforeLeaveSpy = vi.fn();
    env.on(FEED_BEFORE_LEAVE_EVENT, beforeLeaveSpy);
    (mobileLink!.props.onClick as (e: unknown) => void)({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    });
    expect(beforeLeaveSpy).toHaveBeenCalledTimes(1);
    expect(
      canNavigateBackInSite({
        historyLength: 2,
        currentOrigin: "https://veil.example",
        currentPath: "/gallery/447",
      })
    ).toBe(true);
  });
});

describe("GalleryBackButton in-site history priority with home fallback", () => {
  it("renders a clean link without nested buttons, decorative arrows, or jargon, with >=44px mobile hit target", () => {
    const html = renderToStaticMarkup(createElement(GalleryBackButton));
    expect(html).toContain('href="/"');
    expect(html).toContain("min-h-[44px]");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("→");
    expect(html).not.toContain("·");
  });

  it("calls history.back() when an in-site origin exists, and falls back to / when opened directly or from external referrer", () => {
    // 1. Direct new tab (history.length === 1, empty referrer) -> falls back to "/"
    const envNewTab = installFakeEnv({
      desktopNewTab: false,
      historyLength: 1,
      referrer: "",
      pathname: "/gallery/447",
    });
    const el1 = GalleryBackButton({}) as ReactElement<{
      onClick: (e: {
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        preventDefault: () => void;
      }) => void;
    }>;
    const prevent1 = vi.fn();
    el1.props.onClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: prevent1,
    });
    expect(prevent1).not.toHaveBeenCalled();
    expect(envNewTab.backSpy).not.toHaveBeenCalled();

    // 2. External referrer (history.length === 2, referrer from other origin) -> falls back to "/"
    const envExternal = installFakeEnv({
      desktopNewTab: false,
      historyLength: 2,
      referrer: "https://search.other.test/results",
      pathname: "/gallery/447",
    });
    const el2 = GalleryBackButton({}) as ReactElement<{
      onClick: (e: {
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        preventDefault: () => void;
      }) => void;
    }>;
    const prevent2 = vi.fn();
    el2.props.onClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: prevent2,
    });
    expect(prevent2).not.toHaveBeenCalled();
    expect(envExternal.backSpy).not.toHaveBeenCalled();

    // 3. In-site origin recorded -> calls preventDefault + history.back() and marks POP restore
    const envInSite = installFakeEnv({
      desktopNewTab: false,
      historyLength: 2,
      referrer: "",
      pathname: "/gallery/447",
    });
    markInAppNavigation("/popular");
    const el3 = GalleryBackButton({}) as ReactElement<{
      onClick: (e: {
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        preventDefault: () => void;
      }) => void;
    }>;
    const prevent3 = vi.fn();
    el3.props.onClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: prevent3,
    });
    expect(prevent3).toHaveBeenCalledTimes(1);
    expect(envInSite.backSpy).toHaveBeenCalledTimes(1);
    expect(consumePopRestoreEligibility("/popular")).toBe("restore");

    // 4. Same-origin document.referrer also qualifies for history.back()
    resetInAppNavigationForTests();
    const envSameOriginRef = installFakeEnv({
      desktopNewTab: false,
      historyLength: 2,
      referrer: "https://veil.example/search?q=447",
      pathname: "/gallery/447",
    });
    const el4 = GalleryBackButton({}) as ReactElement<{
      onClick: (e: {
        button: number;
        metaKey: boolean;
        ctrlKey: boolean;
        shiftKey: boolean;
        altKey: boolean;
        preventDefault: () => void;
      }) => void;
    }>;
    const prevent4 = vi.fn();
    el4.props.onClick({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: prevent4,
    });
    expect(prevent4).toHaveBeenCalledTimes(1);
    expect(envSameOriginRef.backSpy).toHaveBeenCalledTimes(1);
  });

  it("preserves a bounded multi-hop in-app navigation stack so related-gallery chains navigate back all the way to the origin search/feed", () => {
    const env = installFakeEnv({
      desktopNewTab: false,
      historyLength: 4,
      referrer: "",
      pathname: "/search",
      search: "?q=Yang%20Chenchen",
    });

    const clickBack = () => {
      const btn = GalleryBackButton({}) as ReactElement<{
        onClick: (e: {
          button: number;
          metaKey: boolean;
          ctrlKey: boolean;
          shiftKey: boolean;
          altKey: boolean;
          preventDefault: () => void;
        }) => void;
      }>;
      const preventDefault = vi.fn();
      btn.props.onClick({
        button: 0,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        preventDefault,
      });
      return preventDefault;
    };

    // Hop 1: /search?q=Yang%20Chenchen -> /gallery/1
    markInAppNavigation();
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.pathname = "/gallery/1";
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.search = "";

    // Hop 2: /gallery/1 -> related /gallery/2
    markInAppNavigation();
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.pathname = "/gallery/2";

    // Back 1: from /gallery/2 -> /gallery/1
    expect(canNavigateBackInSite()).toBe(true);
    const preventFirstBack = clickBack();
    expect(preventFirstBack).toHaveBeenCalledTimes(1);
    expect(env.backSpy).toHaveBeenCalledTimes(1);
    expect(consumePopRestoreEligibility("/gallery/1")).toBe("restore");

    // Land back on /gallery/1 -> stack still remembers /search?q=Yang+Chenchen
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.pathname = "/gallery/1";
    expect(canNavigateBackInSite()).toBe(true);

    // Back 2: from /gallery/1 -> /search?q=Yang%20Chenchen
    const preventSecondBack = clickBack();
    expect(preventSecondBack).toHaveBeenCalledTimes(1);
    expect(env.backSpy).toHaveBeenCalledTimes(2);
    expect(consumePopRestoreEligibility("/search?q=Yang+Chenchen")).toBe("restore");

    // After returning to /search, stack is empty so no further in-site back
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.pathname = "/search";
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.search = "?q=Yang%20Chenchen";
    expect(canNavigateBackInSite()).toBe(false);

    // Native browser back from /gallery/2 to /gallery/1 still allows GalleryBackButton on /gallery/1 to return to /search
    markInAppNavigation("/search?q=Yang%20Chenchen");
    markInAppNavigation("/gallery/1");
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.pathname = "/gallery/1";
    (globalThis as unknown as { window: { location: { pathname: string; search: string } } }).window.location.search = "";
    expect(canNavigateBackInSite()).toBe(true);
    expect(consumeInAppBackNavigation()).toBe("/search?q=Yang+Chenchen");

    // Stack depth is bounded to IN_APP_NAV_MAX_DEPTH
    resetInAppNavigationForTests();
    for (let i = 1; i <= IN_APP_NAV_MAX_DEPTH + 5; i += 1) {
      markInAppNavigation(`/gallery/${i}`);
    }
    const rawStored = (
      globalThis as unknown as { window: { sessionStorage: { getItem: (k: string) => string | null } } }
    ).window.sessionStorage.getItem(IN_APP_NAV_STORAGE_KEY);
    expect(rawStored).not.toBeNull();
    const parsedStack = JSON.parse(rawStored!) as Array<{ from: string }>;
    expect(parsedStack).toHaveLength(IN_APP_NAV_MAX_DEPTH);
    expect(parsedStack[0]?.from).toBe("/gallery/6");
    expect(parsedStack[parsedStack.length - 1]?.from).toBe(
      `/gallery/${IN_APP_NAV_MAX_DEPTH + 5}`
    );
  });
});
