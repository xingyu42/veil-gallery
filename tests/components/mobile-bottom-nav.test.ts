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
  MOBILE_NAV_HIDE_THRESHOLD_PX,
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
  it("renders a zero-shadow <md fixed bottom bar with safe-area padding, >=44px targets, and triggers login modal for Visitors clicking 我的", () => {
    const openAuthModal = vi.fn();
    const auth = makeAuthValue({ authenticated: false, openAuthModal });

    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: auth },
        createElement(MobileBottomNav)
      )
    );

    expect(html).toContain('data-mobile-bottom-nav="true"');
    expect(html).toContain("md:hidden");
    expect(html).toContain("fixed");
    expect(html).toContain("bottom-0");
    expect(html).toContain("border-t");
    expect(html).toContain("border-border");
    expect(html).toContain("env(safe-area-inset-bottom)");
    expect(html).toContain("min-h-[44px]");
    expect(html).not.toMatch(/\bshadow-(?:sm|md|lg|xl|2xl)\b/);
    expect(html).toContain("发现");
    expect(html).toContain("热门");
    expect(html).toContain("搜索");
    expect(html).toContain("我的");
    expect(html).not.toContain('href="/me"');

    // Interactive click on "我的" for unauthenticated Visitor opens login modal
    installFakeWindow();
    const tree = renderMobileNav(auth);
    const meButtons = findElements(
      tree,
      (el) => el.type === "button" && collectText(el).includes("我的")
    );
    expect(meButtons).toHaveLength(1);
    (meButtons[0]!.props.onClick as () => void)();
    expect(openAuthModal).toHaveBeenCalledWith("login");
  });

  it("links 我的 directly to /me for authenticated Members and hides completely on /admin", () => {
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

  it("hides after scrolling down past ~160px via rAF, reveals immediately on scroll up, and smoothly scrolls to top when tapping active tab", () => {
    expect(MOBILE_NAV_HIDE_THRESHOLD_PX).toBe(160);
    const win = installFakeWindow();
    const auth = makeAuthValue();

    let tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");
    expect(String(tree.props.className)).toContain("translate-y-0");

    // Scroll down <= 160px -> remains visible
    win.scrollToY(150);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");

    // Scroll down > 160px -> hides smoothly
    win.scrollToY(180);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("true");
    expect(String(tree.props.className)).toContain("translate-y-full");

    // Scroll up even slightly -> immediately reveals
    win.scrollToY(170);
    tree = renderMobileNav(auth)!;
    expect(tree.props["data-hidden"]).toBe("false");
    expect(String(tree.props.className)).toContain("translate-y-0");

    // Tapping currently active tab ("发现" at pathname="/") prevents default and scrolls smoothly to top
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

    // Tapping inactive tab ("热门") does not prevent default navigation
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
});

describe("Mobile header simplification, desktop zero-shift, and floating control bottom offsets", () => {
  it("simplifies mobile Header duplicates while preserving desktop md+ 3-column grid and centered search box", () => {
    const html = renderToStaticMarkup(createElement(Header));

    // Desktop 3-column grid preserved for 0px search box shift
    expect(html).toContain("md:grid-cols-[1fr_minmax(0,28rem)_1fr]");
    // Duplicate mobile discover/popular links hidden on < md, visible on md+
    expect(html).toMatch(/href="\/"[^>]*class="[^"]*\bhidden\b[^"]*\bmd:inline-block\b[^"]*"[^>]*>发现/);
    expect(html).toMatch(/href="\/popular"[^>]*class="[^"]*\bhidden\b[^"]*\bmd:inline-block\b[^"]*"[^>]*>热门/);
    // /tags remains reachable on mobile
    expect(html).toMatch(/href="\/tags"[^>]*>标签/);
    // Duplicate mobile-only search icon button removed from Header
    expect(html).not.toMatch(/<a[^>]*href="\/search"[^>]*aria-label="搜索"/);
  });

  it("tracks --mobile-nav-offset for BackToTop and renders the mobile edge fast-scrubber while keeping the desktop pill on md+", () => {
    const backToTopHtml = renderToStaticMarkup(createElement(BackToTop));
    expect(backToTopHtml).toContain(
      "bottom-[calc(var(--mobile-nav-offset,3.5rem)+1rem+env(safe-area-inset-bottom))]"
    );
    expect(backToTopHtml).toContain("md:bottom-7");

    const galleryImagesSrc = readFileSync(
      resolve(process.cwd(), "src/components/GalleryImages.tsx"),
      "utf8"
    );
    expect(galleryImagesSrc).toContain("data-gallery-edge-scrubber");
    expect(galleryImagesSrc).toContain("md:inline-flex");
    expect(galleryImagesSrc).toContain("md:bottom-7");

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
