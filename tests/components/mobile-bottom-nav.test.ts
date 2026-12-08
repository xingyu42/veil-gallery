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
import { AuthContext, type AuthContextValue } from "@/components/AuthProvider";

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
  pathname: "/",
  authValue: null as AuthContextValue | null,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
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
      return harness.authValue as unknown as T;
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
      return fn;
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
  usePathname: () => harness.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));

import MobileBottomNav, {
  computeMobileNavScrollState,
  type MobileNavScrollState,
} from "@/components/MobileBottomNav";
import BackToTop from "@/components/BackToTop";
import Header from "@/components/Header";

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
    openAuthModal: vi.fn(),
    closeAuthModal: vi.fn(),
    setAuthModalTab: vi.fn(),
    refreshSession: async () => null,
    setAuthenticatedUser: vi.fn(),
    logout: async () => true,
    registerPendingActionHandler: () => () => {},
    completeAuthSuccess: async () => {},
    ...overrides,
  };
}

function resetHarness() {
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.needsRerender = false;
}

function renderMobileNav(
  auth: AuthContextValue
): ReactElement<Record<string, unknown>> | null {
  harness.enabled = true;
  harness.authValue = auth;
  try {
    let tree: ReactElement<Record<string, unknown>> | null = null;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;

      tree = MobileBottomNav() as ReactElement<Record<string, unknown>> | null;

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

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): Array<ReactElement<Record<string, unknown>>> {
  const out: Array<ReactElement<Record<string, unknown>>> = [];
  const visit = (current: ReactNode) => {
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (!isValidElement(current)) return;
    const el = current as ReactElement<Record<string, unknown>>;
    if (predicate(el)) out.push(el);
    const children = el.props.children as ReactNode;
    if (children) {
      visit(children);
    }
  };
  visit(node);
  return out;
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

function installFakeWindow(options?: { reducedMotion?: boolean }) {
  const listeners = new Map<string, Set<EventListener>>();
  const state = { scrollY: 0 };
  const scrollToSpy = vi.fn();
  const rafCallbacks: FrameRequestCallback[] = [];
  let nextRafId = 1;

  const fakeWindow = {
    get scrollY() {
      return state.scrollY;
    },
    location: { pathname: harness.pathname, search: "" },
    scrollTo: scrollToSpy,
    matchMedia: (query: string) => ({
      matches:
        query.includes("prefers-reduced-motion") &&
        Boolean(options?.reducedMotion),
    }),
    addEventListener(type: string, cb: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: EventListener) {
      listeners.get(type)?.delete(cb);
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      rafCallbacks.push(cb);
      return nextRafId++;
    },
    cancelAnimationFrame() {},
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    scrollToSpy,
    scrollToY(y: number) {
      state.scrollY = y;
      for (const cb of Array.from(listeners.get("scroll") ?? [])) {
        cb({} as Event);
      }
      while (rafCallbacks.length > 0) {
        const cb = rafCallbacks.shift()!;
        cb(16);
      }
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.pathname = "/";
  resetHarness();
});

afterEach(() => {
  resetHarness();
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("MobileBottomNav", () => {
  it("renders a compact <md floating glass capsule with all 4 tabs (发现/热门/搜索/我的), safe-area padding, >=44px targets, and routes 我的 directly to /me for Visitors too", () => {
    const auth = makeAuthValue({ authenticated: false });

    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: auth },
        createElement(MobileBottomNav)
      )
    );

    expect(html).toContain('data-mobile-bottom-nav="true"');
    expect(html).toContain('data-mobile-dock-pill="true"');
    expect(html).toContain('data-mobile-dock-lens="true"');
    expect(html).toContain("veil-liquid-glass");
    expect(html).toContain("veil-liquid-lens");
    expect(html).toContain("md:hidden");
    expect(html).toContain("fixed");
    expect(html).toContain("bottom-0");
    expect(html).toContain("pb-[max(0.625rem,env(safe-area-inset-bottom))]");
    expect(html).toContain("[-webkit-tap-highlight-color:transparent]");
    expect(html).toContain("select-none");
    expect(html).toContain("min-h-[44px]");
    expect(html).toContain("发现");
    expect(html).toContain("热门");
    expect(html).toContain("搜索");
    expect(html).toContain("我的");
    expect(html).toContain('href="/me"');
    expect(html).toContain('href="/search"');

    installFakeWindow();
    const tree = renderMobileNav(auth);
    const meLinks = findElements(
      tree,
      (el) => el.props.href === "/me" && collectText(el).includes("我的")
    );
    expect(meLinks).toHaveLength(1);
  });

  it("slides the active lens across all 4 tabs, fades out on non-tab routes, and hides completely on /admin", () => {
    harness.pathname = "/me";
    const memberAuth = makeAuthValue({
      authenticated: true,
      user: {
        id: 1,
        username: "Reader",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });

    const memberHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: memberAuth },
        createElement(MobileBottomNav)
      )
    );
    expect(memberHtml).toContain('href="/me"');
    expect(memberHtml).toMatch(/href="\/me"[^>]*aria-current="page"/);
    expect(memberHtml).toContain("translate3d(300%, 0, 0)");

    harness.pathname = "/search";
    const searchHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: memberAuth },
        createElement(MobileBottomNav)
      )
    );
    expect(searchHtml).toMatch(/href="\/search"[^>]*aria-current="page"/);
    expect(searchHtml).toContain("translate3d(200%, 0, 0)");

    harness.pathname = "/tags";
    const tagsHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: memberAuth },
        createElement(MobileBottomNav)
      )
    );
    expect(tagsHtml).toMatch(/href="\/search"[^>]*aria-current="page"/);
    expect(tagsHtml).toContain("translate3d(200%, 0, 0)");

    installFakeWindow();
    const tagsTree = renderMobileNav(memberAuth);
    const activeSearchLinkOnTags = findElements(
      tagsTree,
      (el) => el.props.href === "/search" && el.props["aria-current"] === "page"
    )[0];
    expect(activeSearchLinkOnTags).toBeDefined();
    const preventTagsPop = vi.fn();
    (activeSearchLinkOnTags!.props.onClick as (e: unknown) => void)({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: preventTagsPop,
    });
    expect(preventTagsPop).not.toHaveBeenCalled();

    harness.pathname = "/gallery/123";
    const galleryHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: memberAuth },
        createElement(MobileBottomNav)
      )
    );
    expect(galleryHtml).toMatch(
      /data-mobile-dock-lens="true"[^>]*class="[^"]*opacity-0/
    );

    harness.pathname = "/admin";
    const adminHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: memberAuth },
        createElement(MobileBottomNav)
      )
    );
    expect(adminHtml).toBe("");
  });

  it("hides after scrolling down past ~160px via rAF, requires deliberate upward scroll (>=120px) to reveal, and smoothly scrolls to top when tapping active tab", () => {
    const win = installFakeWindow();
    const auth = makeAuthValue();

    let tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");
    expect(String(tree.props.className)).toContain("translate-y-0");

    win.scrollToY(150);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");

    win.scrollToY(320);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("true");
    expect(String(tree.props.className)).toContain(
      "translate-y-[calc(100%+1.25rem)]"
    );

    // Small upward nudges should not pop the bottom nav back out.
    win.scrollToY(310);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("true");

    win.scrollToY(210);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("true");

    // Reaching cumulative >=120px upward scroll reveals the nav.
    win.scrollToY(200);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");
    expect(String(tree.props.className)).toContain("translate-y-0");

    const activeDiscoverLink = findElements(
      tree,
      (el) => el.props.href === "/" && el.props["aria-current"] === "page"
    )[0];
    expect(activeDiscoverLink).toBeDefined();
    const preventDefault = vi.fn();
    (activeDiscoverLink!.props.onClick as (e: unknown) => void)({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.scrollToSpy).toHaveBeenCalledWith({
      top: 0,
      behavior: "smooth",
    });

    const popularLink = findElements(
      tree,
      (el) => el.props.href === "/popular"
    )[0];
    expect(popularLink).toBeDefined();
    const preventPopular = vi.fn();
    (popularLink!.props.onClick as (e: unknown) => void)({
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: preventPopular,
    });
    expect(preventPopular).not.toHaveBeenCalled();
  });

  it("ignores opposite micro-jitter, resets upward progress on real downward reversal, ignores bottom overscroll bounce, and always reveals near the top", () => {
    let state: MobileNavScrollState = {
      lastY: 600,
      downDistance: 600,
      upDistance: 0,
      visible: false,
    };

    // Tiny <4px upward micro-jitter is ignored.
    state = computeMobileNavScrollState(state, 597);
    expect(state).toMatchObject({ lastY: 600, upDistance: 0, visible: false });

    // Partial upward scroll (80px) stays hidden; tiny 2px downward wobble doesn't wipe progress.
    state = computeMobileNavScrollState(state, 520);
    expect(state).toMatchObject({ lastY: 520, upDistance: 80, visible: false });
    state = computeMobileNavScrollState(state, 522);
    expect(state).toMatchObject({ lastY: 520, upDistance: 80, visible: false });

    // Real downward reversal resets upward accumulator so repeated small nudges don't stack.
    state = computeMobileNavScrollState(state, 532);
    expect(state).toMatchObject({
      lastY: 532,
      downDistance: 12,
      upDistance: 0,
      visible: false,
    });
    state = computeMobileNavScrollState(state, 452);
    expect(state).toMatchObject({ lastY: 452, upDistance: 80, visible: false });

    // Continuing upward to >=120px reveals cleanly.
    state = computeMobileNavScrollState(state, 412);
    expect(state).toMatchObject({ lastY: 412, upDistance: 120, visible: true });

    // Bottom overscroll rubber-band bounce (beyond maxScrollY and back) must not reveal.
    let bottomState: MobileNavScrollState = {
      lastY: 2000,
      downDistance: 2000,
      upDistance: 0,
      visible: false,
    };
    bottomState = computeMobileNavScrollState(bottomState, 2160, {
      maxScrollY: 2000,
    });
    expect(bottomState.visible).toBe(false);
    bottomState = computeMobileNavScrollState(bottomState, 2000, {
      maxScrollY: 2000,
    });
    expect(bottomState.visible).toBe(false);

    // Mobile toolbar collapsing at the bottom shrinks maxScrollY without false reveal.
    bottomState = computeMobileNavScrollState(bottomState, 1860, {
      maxScrollY: 1860,
    });
    expect(bottomState).toMatchObject({
      lastY: 1860,
      upDistance: 0,
      visible: false,
    });

    // Deliberate upward scroll away from the bottom reveals normally.
    bottomState = computeMobileNavScrollState(bottomState, 1740, {
      maxScrollY: 1860,
    });
    expect(bottomState.visible).toBe(true);

    // Returning within TOP_ALWAYS_VISIBLE_PX always reveals even if upward distance < threshold.
    const nearTop = computeMobileNavScrollState(
      { lastY: 90, downDistance: 90, upDistance: 0, visible: false },
      16
    );
    expect(nearTop).toMatchObject({
      lastY: 16,
      downDistance: 0,
      upDistance: 0,
      visible: true,
    });
  });
});

describe("Mobile native sticky headers, desktop Header zero-shift, and floating control bottom offsets", () => {
  it("hides global Header on < md while preserving desktop md+ 3-column grid and centered search box", () => {
    const html = renderToStaticMarkup(createElement(Header));

    expect(html).toMatch(/<header[^>]*class="[^"]*\bhidden\b[^"]*\bmd:block\b[^"]*"/);
    expect(html).toContain("md:grid-cols-[1fr_minmax(0,28rem)_1fr]");
    expect(html).toMatch(/href="\/"[^>]*>发现/);
    expect(html).toMatch(/href="\/popular"[^>]*>热门/);
    expect(html).not.toContain('href="/tags"');
    expect(html).not.toMatch(/<a[^>]*href="\/search"[^>]*aria-label="搜索"/);
  });

  it("provides mobile sticky page headers with safe-area-inset-top across main and secondary pages", () => {
    const pageFiles = [
      "src/components/HomeFeed.tsx",
      "src/app/popular/page.tsx",
      "src/components/SearchClient.tsx",
      "src/components/MeClient.tsx",
      "src/app/gallery/[id]/page.tsx",
      "src/components/TagsCloud.tsx",
    ];
    for (const rel of pageFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src, `${rel} should render a mobile sticky top bar`).toContain(
        "sticky top-0 z-40"
      );
      expect(src, `${rel} should respect safe-area-inset-top`).toContain(
        "env(safe-area-inset-top)"
      );
    }
  });

  it("tracks --mobile-nav-offset for BackToTop and wires MobileBottomNav into layout and admin CSS", () => {
    const backToTopHtml = renderToStaticMarkup(createElement(BackToTop));
    expect(backToTopHtml).toContain(
      "bottom-[calc(var(--mobile-nav-offset,3.125rem)+0.75rem+max(0.625rem,env(safe-area-inset-bottom)))]"
    );
    expect(backToTopHtml).toContain("md:bottom-7");

    const mobileNavSrc = readFileSync(
      resolve(process.cwd(), "src/components/MobileBottomNav.tsx"),
      "utf8"
    );
    expect(mobileNavSrc).toContain("--mobile-nav-offset");

    const layoutSrc = readFileSync(
      resolve(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    expect(layoutSrc).toContain("MobileBottomNav");

    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(css).toContain("[data-mobile-bottom-nav]");
  });
});
