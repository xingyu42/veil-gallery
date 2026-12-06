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
import { FEED_BEFORE_LEAVE_EVENT } from "@/lib/feed-scroll-cache";
import {
  canNavigateBackInSite,
  resetInAppNavigationForTests,
} from "@/lib/in-app-navigation";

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
  themeValue: { theme: "dark" as const, toggle: () => {} },
  authValue: null as AuthContextValue | null,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  contextCursor: 0,
  needsRerender: false,
  pathname: "/",
  push: vi.fn(),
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
      if (!harness.enabled) {
        return original.useId();
      }
      return "header-test-id";
    },
    useContext<T>(ctx: Parameters<typeof original.useContext>[0]): T {
      if (!harness.enabled) {
        return original.useContext(ctx) as T;
      }
      const idx = harness.contextCursor++;
      if (idx === 0) return harness.themeValue as unknown as T;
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
      if (!harness.enabled) {
        return original.useRef(initial);
      }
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
      if (!harness.enabled) {
        return original.useCallback(fn, deps);
      }
      return fn;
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
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => harness.pathname,
  useRouter: () => ({ push: harness.push }),
}));

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-root": "true" }, children),
  Trigger: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-portal": "true" }, children),
  Content: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) =>
    createElement(
      "div",
      { "data-dropdown-content": "true", className },
      children
    ),
  Item: ({ children }: { children?: ReactNode }) =>
    createElement("div", { role: "menuitem" }, children),
  Separator: (props: Record<string, unknown>) => createElement("hr", props),
}));

vi.mock("@radix-ui/react-popover", () => ({
  Root: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-root": "true" }, children),
  Anchor: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) =>
    createElement(
      "div",
      { "data-popover-anchor": "true", className },
      children
    ),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-portal": "true" }, children),
  Content: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-content": "true" }, children),
}));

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
    openAuthModal: () => {},
    closeAuthModal: () => {},
    setAuthModalTab: () => {},
    refreshSession: async () => null,
    setAuthenticatedUser: () => {},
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
  harness.contextCursor = 0;
  harness.needsRerender = false;
}

function renderHeader(auth: AuthContextValue): ReactElement {
  harness.enabled = true;
  harness.authValue = auth;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass++) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.passiveCursor = 0;
      harness.contextCursor = 0;
      harness.needsRerender = false;

      tree = Header() as ReactElement;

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

function installFakeWindow(options?: {
  pathname?: string;
  search?: string;
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const storageMap = new Map<string, string>();
  const state = { scrollY: 0 };
  const fakeWindow = {
    get scrollY() {
      return state.scrollY;
    },
    location: {
      origin: "https://veil.example",
      pathname: options?.pathname ?? "/",
      search: options?.search ?? "",
    },
    history: {
      length: 2,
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
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    addEventListener(type: string, cb: EventListener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(cb);
    },
    removeEventListener(type: string, cb: EventListener) {
      listeners.get(type)?.delete(cb);
    },
    dispatchEvent(event: Event) {
      for (const cb of Array.from(listeners.get(event.type) ?? [])) {
        cb(event);
      }
      return true;
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      cb(16);
      return 1;
    },
    cancelAnimationFrame() {},
  };
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    fakeWindow,
    setScrollY(y: number) {
      state.scrollY = y;
      for (const cb of Array.from(listeners.get("scroll") ?? [])) {
        cb({} as Event);
      }
    },
  };
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) return el;
  return findElement(el.props.children as ReactNode, predicate);
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
  resetInAppNavigationForTests();
});

afterEach(() => {
  resetHarness();
  resetInAppNavigationForTests();
  if (ORIG_WINDOW === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = ORIG_WINDOW;
  }
});

describe("Header sticky scroll border and Flat-By-Default dropdown", () => {
  it("hides bottom border at page top (scrollY <= 8) and reveals it after scrolling", () => {
    const win = installFakeWindow();
    const auth = makeAuthValue();

    let tree = renderHeader(auth);
    expect(tree.type).toBe("header");
    let props = tree.props as { className: string; "data-scrolled"?: string };
    expect(props.className).toContain("sticky top-0");
    expect(props.className).toContain("border-transparent");
    expect(props.className).not.toContain("border-border");
    expect(props["data-scrolled"]).toBe("false");

    win.setScrollY(8);
    tree = renderHeader(auth);
    props = tree.props as { className: string; "data-scrolled"?: string };
    expect(props.className).toContain("border-transparent");
    expect(props["data-scrolled"]).toBe("false");

    win.setScrollY(24);
    tree = renderHeader(auth);
    props = tree.props as { className: string; "data-scrolled"?: string };
    expect(props.className).toContain("border-border");
    expect(props.className).not.toContain("border-transparent");
    expect(props["data-scrolled"]).toBe("true");

    win.setScrollY(0);
    tree = renderHeader(auth);
    props = tree.props as { className: string; "data-scrolled"?: string };
    expect(props.className).toContain("border-transparent");
    expect(props["data-scrolled"]).toBe("false");
  });

  it("renders the account dropdown menu flat without heavy shadows (Flat-By-Default)", () => {
    const auth = makeAuthValue({
      authenticated: true,
      user: {
        id: 1,
        username: "Member01",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });

    const html = renderToStaticMarkup(
      createElement(AuthContext.Provider, { value: auth }, createElement(Header))
    );
    const contentMatch = html.match(
      /<div[^>]*data-dropdown-content="true"[^>]*>/
    );
    expect(contentMatch).not.toBeNull();
    const contentTag = contentMatch![0];
    expect(contentTag).toContain("border-border");
    expect(contentTag).toContain("bg-surface");
    expect(contentTag).not.toMatch(/\bshadow-(?:md|lg|xl|2xl)\b/);
    expect(contentTag).not.toContain("shadow-black/");
  });

  it("marks in-app navigation and notifies feed leave before router.push on direct id:/URL jump in Header", () => {
    const win = installFakeWindow({
      pathname: "/search",
      search: "?q=cosplay",
    });
    const beforeLeaveSpy = vi.fn();
    win.fakeWindow.addEventListener(FEED_BEFORE_LEAVE_EVENT, beforeLeaveSpy);

    const auth = makeAuthValue();
    let tree = renderHeader(auth);
    const input = findElement(tree, (el) => el.type === "input");
    expect(input).not.toBeNull();

    (input!.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "id:447" },
    });
    tree = renderHeader(auth);

    const form = findElement(tree, (el) => el.type === "form");
    expect(form).not.toBeNull();
    (form!.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: vi.fn(),
    });

    expect(beforeLeaveSpy).toHaveBeenCalledTimes(1);
    expect(harness.push).toHaveBeenCalledWith("/gallery/447");
    expect(
      canNavigateBackInSite({
        historyLength: 2,
        currentOrigin: "https://veil.example",
        currentPath: "/gallery/447",
      })
    ).toBe(true);
  });
});

describe("Global micro-typography and mobile anti-zoom rules", () => {
  it("enables CJK/Latin text-autospace and prevents iOS Safari auto-zoom on < 768px inputs without disabling pinch zoom", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    const layoutSrc = readFileSync(
      resolve(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );

    expect(css).toMatch(/text-autospace:\s*normal;/);
    expect(css).toMatch(
      /@media\s*\(\s*max-width:\s*767px\s*\)\s*\{[\s\S]*input[\s\S]*textarea[\s\S]*select[\s\S]*font-size:\s*max\(\s*16px\s*,\s*1em\s*\)\s*;[\s\S]*\}/
    );
    expect(layoutSrc).not.toMatch(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1\b/i);
  });
});
