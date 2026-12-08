import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContextValue } from "@/components/AuthProvider";
import { SEARCH_HISTORY_STORAGE_KEY } from "@/lib/search-history";
import type { GalleryListItem, TagItem } from "@/lib/types";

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

const mocks = vi.hoisted(() => ({
  pathname: "/",
  push: vi.fn(),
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
    useId() {
      if (!mocks.enabled) return original.useId();
      return "search-ux-test-id";
    },
    useContext<T>(ctx: Parameters<typeof original.useContext>[0]): T {
      if (!mocks.enabled) return original.useContext(ctx) as T;
      const idx = mocks.contextCursor++;
      if (idx === 0) return mocks.themeValue as unknown as T;
      return mocks.authValue as unknown as T;
    },
    useState<S>(initial: S | (() => S)) {
      if (!mocks.enabled) return original.useState(initial);
      const idx = mocks.stateCursor++;
      if (!(idx in mocks.stateSlots)) {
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
            mocks.needsRerender = true;
          }
        };
        mocks.stateSlots[idx] = slot as HookSlot;
      }
      const slot = mocks.stateSlots[idx] as HookSlot<S>;
      return [slot.value, slot.setter!] as const;
    },
    useRef<T>(initial: T) {
      if (!mocks.enabled) return original.useRef(initial);
      const idx = mocks.refCursor++;
      if (!(idx in mocks.refSlots)) {
        mocks.refSlots[idx] = { current: initial };
      }
      return mocks.refSlots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[]
    ): T {
      if (!mocks.enabled) return original.useCallback(fn, deps);
      return fn;
    },
    useEffect(create: () => (() => void) | void, deps?: readonly unknown[]) {
      if (!mocks.enabled) return original.useEffect(create, deps);
      const idx = mocks.passiveCursor++;
      const prev = mocks.passiveEffects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed = !prev || depsChanged(prev.deps, nextDeps);
      mocks.passiveEffects[idx] = {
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
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-root": "true" }, children),
  Trigger: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("span", { "data-dropdown-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-portal": "true" }, children),
  Content: ({
    children,
    align: _align,
    sideOffset: _sideOffset,
    collisionPadding: _collisionPadding,
    ...rest
  }: {
    children?: ReactNode;
    align?: string;
    sideOffset?: number;
    collisionPadding?: number;
    [key: string]: unknown;
  }) => {
    void _align;
    void _sideOffset;
    void _collisionPadding;
    return createElement("div", { role: "menu", ...rest }, children);
  },
  Item: ({
    children,
    asChild: _asChild,
    onSelect: _onSelect,
    ...rest
  }: {
    children?: ReactNode;
    asChild?: boolean;
    onSelect?: () => void;
    [key: string]: unknown;
  }) => {
    void _asChild;
    void _onSelect;
    return createElement("div", { role: "menuitem", ...rest }, children);
  },
  Separator: (rest: Record<string, unknown>) => createElement("hr", rest),
}));

vi.mock("@radix-ui/react-popover", () => ({
  Root: ({
    open,
    modal,
    children,
  }: {
    open?: boolean;
    modal?: boolean;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-popover-root": "true",
        "data-open": String(Boolean(open)),
        "data-modal": String(modal),
      },
      children
    ),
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
  Content: ({
    children,
    align,
    side,
    sideOffset,
    collisionPadding,
    onOpenAutoFocus: _onOpenAutoFocus,
    onCloseAutoFocus: _onCloseAutoFocus,
    onPointerDownOutside: _onPointerDownOutside,
    onFocusOutside: _onFocusOutside,
    ...rest
  }: {
    children?: ReactNode;
    align?: string;
    side?: string;
    sideOffset?: number;
    collisionPadding?: number;
    onOpenAutoFocus?: unknown;
    onCloseAutoFocus?: unknown;
    onPointerDownOutside?: unknown;
    onFocusOutside?: unknown;
    [key: string]: unknown;
  }) => {
    void _onOpenAutoFocus;
    void _onCloseAutoFocus;
    void _onPointerDownOutside;
    void _onFocusOutside;
    return createElement(
      "div",
      {
        "data-popover-content": "true",
        "data-align": align,
        "data-side": side,
        "data-side-offset": sideOffset,
        "data-collision-padding": collisionPadding,
        ...rest,
      },
      children
    );
  },
}));

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({
    open,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      { "data-dialog-root": "true", "data-open": String(Boolean(open)) },
      open ? children : null
    ),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dialog-portal": "true" }, children),
  Overlay: ({ className }: { className?: string }) =>
    createElement("div", { "data-dialog-overlay": "true", className }),
  Content: ({
    children,
    className,
    ...rest
  }: {
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) =>
    createElement(
      "div",
      { role: "dialog", "aria-modal": "true", className, ...rest },
      children
    ),
  Title: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) => createElement("h2", { className }, children),
  Description: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) => createElement("p", { className }, children),
  Close: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("span", { "data-dialog-close": "true" }, children),
}));

vi.mock("@/components/MasonryGrid", () => ({
  default: ({ items }: { items: GalleryListItem[] }) =>
    createElement("div", { "data-masonry-count": String(items.length) }),
}));

import { AuthContext } from "@/components/AuthProvider";
import Header from "@/components/Header";
import SearchClient from "@/components/SearchClient";
import SearchHistoryDropdown from "@/components/SearchHistoryDropdown";

const SAMPLE_GALLERY: GalleryListItem = {
  id: 447,
  title: "[XingYan星颜社] Vol.447 优香 (64P)",
  series_number: "Vol.447",
  category: "XingYan星颜社",
  image_count: 64,
  uploaded_images: 64,
  status: "ready",
  updated_at: "2026-10-05T00:00:00.000Z",
  cover: {
    image_id: 4470,
    width: 800,
    height: 1200,
    orientation: "portrait",
  },
};

const POPULAR_TAGS: TagItem[] = [
  { id: 1, name: "黑丝", normalized_name: "黑丝", gallery_count: 1200 },
  { id: 2, name: "Cosplay", normalized_name: "cosplay", gallery_count: 980 },
];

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

const ORIG_WINDOW = (globalThis as Record<string, unknown>).window;
const ORIG_DOCUMENT = (globalThis as Record<string, unknown>).document;

function resetHarness() {
  for (const eff of mocks.passiveEffects) {
    eff.cleanup?.();
  }
  mocks.stateSlots = [];
  mocks.stateCursor = 0;
  mocks.refSlots = [];
  mocks.refCursor = 0;
  mocks.passiveEffects = [];
  mocks.passiveCursor = 0;
  mocks.contextCursor = 0;
  mocks.needsRerender = false;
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

function renderSearchClientWithOpenFilterSheet(
  props: Parameters<typeof SearchClient>[0]
): string {
  resetHarness();
  mocks.enabled = true;
  let tree: ReactElement;
  try {
    mocks.stateCursor = 0;
    mocks.refCursor = 0;
    mocks.passiveCursor = 0;
    tree = SearchClient(props) as ReactElement;
    const trigger = findElement(
      tree,
      (el) => el.type === "button" && el.props["aria-label"] === "打开筛选面板"
    );
    expect(trigger).not.toBeNull();
    (trigger!.props.onClick as () => void)();

    mocks.stateCursor = 0;
    mocks.refCursor = 0;
    mocks.passiveCursor = 0;
    tree = SearchClient(props) as ReactElement;
  } finally {
    mocks.enabled = false;
  }
  return renderToStaticMarkup(tree);
}

function renderHeaderInHarness(auth: AuthContextValue): ReactElement {
  mocks.enabled = true;
  mocks.authValue = auth;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass += 1) {
      mocks.stateCursor = 0;
      mocks.refCursor = 0;
      mocks.passiveCursor = 0;
      mocks.contextCursor = 0;
      mocks.needsRerender = false;

      tree = Header() as ReactElement;

      for (const eff of mocks.passiveEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }
      if (!mocks.needsRerender) break;
    }
    return tree;
  } finally {
    mocks.enabled = false;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pathname = "/";
  resetHarness();
});

afterEach(() => {
  resetHarness();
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

describe("Search UX (exact_gallery jump bar, compact tag strip, popular guidance, persistent clear, history, and Header shortcut)", () => {
  it("renders flat zero-shadow exact_gallery banner without middot or arrow alongside minimal search + filter trigger header and omits redundant 相关标签/匹配分类 cards", () => {
    const html = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "447",
        initialSort: "relevance",
        initialData: {
          items: [SAMPLE_GALLERY],
          total: 1,
          limit: 24,
          offset: 0,
          has_next: false,
          next_offset: 1,
          sort: "relevance",
          q: "447",
          category: null,
          tags: [],
          matched_tags: POPULAR_TAGS,
          matched_categories: [{ name: "XingYan星颜社", gallery_count: 184 }],
          exact_gallery: SAMPLE_GALLERY,
        },
        popularTags: POPULAR_TAGS,
        initialError: null,
      })
    );

    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="打开筛选面板"');
    expect(html).toContain('aria-label="图集直达"');
    expect(html).toContain("#447");
    expect(html).toContain('href="/gallery/447"');
    expect(html).toContain("查看图集");
    expect(html).toContain("64P");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("清空筛选");
    expect(html).not.toContain("相关标签");
    expect(html).not.toContain("匹配分类");
    expect(html).not.toContain("热门标签");
    expect(html).not.toContain("·");
    expect(html).not.toContain("→");
    expect(html).not.toContain("shadow-");
  });

  it("keeps outer surface free of filter chips when unselected, shows active chips + filter count when active, and renders clean filter sheet without redundant 恢复全部分类", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "",
        initialSort: "relevance",
        initialData: {
          items: [SAMPLE_GALLERY],
          total: 1,
          limit: 24,
          offset: 0,
          has_next: false,
          next_offset: 1,
          sort: "relevance",
          q: "",
          category: null,
          tags: [],
        },
        popularTags: POPULAR_TAGS,
        initialError: null,
      })
    );

    expect(emptyHtml).not.toContain("热门标签");
    expect(emptyHtml).not.toContain("清空筛选");

    const withActiveFiltersHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "",
        initialCategory: "Cosplay",
        initialTags: ["黑丝"],
        initialSort: "relevance",
        initialData: {
          items: [SAMPLE_GALLERY],
          total: 1,
          limit: 24,
          offset: 0,
          has_next: false,
          next_offset: 1,
          sort: "relevance",
          q: "",
          category: "Cosplay",
          tags: ["黑丝"],
        },
        popularTags: POPULAR_TAGS,
        initialError: null,
      })
    );

    expect(withActiveFiltersHtml).toContain("overflow-x-auto");
    expect(withActiveFiltersHtml).toContain('aria-label="移除分类 Cosplay"');
    expect(withActiveFiltersHtml).toContain('aria-label="移除标签 黑丝"');
    expect(withActiveFiltersHtml).toContain("清空筛选");

    const openSheetHtml = renderSearchClientWithOpenFilterSheet({
      initialQuery: "cos",
      initialCategory: "Cosplay",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: [SAMPLE_GALLERY],
        total: 1,
        limit: 24,
        offset: 0,
        has_next: false,
        next_offset: 1,
        sort: "relevance",
        q: "cos",
        category: "Cosplay",
        tags: [],
      },
      categories: [{ name: "Cosplay", gallery_count: 7045 }],
      popularTags: POPULAR_TAGS,
      initialError: null,
    });

    expect(openSheetHtml).toContain("筛选图集");
    expect(openSheetHtml).toContain("全部分类");
    expect(openSheetHtml).toContain("热门标签");
    expect(openSheetHtml).toContain("#黑丝");
    expect(openSheetHtml).not.toContain("恢复全部分类");
    expect(openSheetHtml).not.toContain("相关标签");

    const sortedOnlyHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "",
        initialSort: "images",
        initialData: {
          items: [SAMPLE_GALLERY],
          total: 1,
          limit: 24,
          offset: 0,
          has_next: false,
          next_offset: 1,
          sort: "images",
          q: "",
          category: null,
          tags: [],
        },
        popularTags: POPULAR_TAGS,
        initialError: null,
      })
    );

    expect(sortedOnlyHtml).toContain("清空筛选");
  });

  it("renders SearchHistoryDropdown inside a non-modal Radix Popover with opaque bg-surface, collisionPadding, flat zero-shadow styling, single-item delete, and clear-all without nested buttons", () => {
    const html = renderToStaticMarkup(
      createElement(SearchHistoryDropdown, {
        items: ["星颜社", "447"],
        onSelect: () => {},
        onRemove: () => {},
        onClearAll: () => {},
      })
    );

    expect(html).toContain('data-popover-root="true"');
    expect(html).toContain('data-modal="false"');
    expect(html).toContain('data-popover-content="true"');
    expect(html).toContain('data-collision-padding="12"');
    expect(html).toContain("veil-dropdown-content");
    expect(html).toContain("bg-surface");
    expect(html).toContain("border-border");
    expect(html).toContain("最近搜索");
    expect(html).toContain("清空历史");
    expect(html).toContain("星颜社");
    expect(html).toContain('aria-label="删除搜索历史 星颜社"');
    expect(html).toContain('aria-label="删除搜索历史 447"');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain("↑↓ 选择");
    expect(html).not.toContain("shadow-");
    expect(html).not.toContain("backdrop-blur");
    expect(html).not.toMatch(/<button\b(?:(?!<\/button>)[\s\S])*<button\b/);
  });

  it("renders restrained monospace shortcut hint in Header desktop search, focuses on / shortcut, and navigates via search history", () => {
    const auth = makeAuthValue({
      authenticated: true,
      user: {
        id: 2,
        username: "Reader",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: auth },
        createElement(Header)
      )
    );

    expect(html).toContain("<kbd");
    expect(html).toContain("font-mono");
    expect(html).not.toContain("shadow-lg");

    const listeners = new Map<string, Set<EventListener>>();
    const storage = new Map<string, string>([
      [SEARCH_HISTORY_STORAGE_KEY, JSON.stringify(["星颜社"])],
    ]);
    (globalThis as Record<string, unknown>).window = {
      scrollY: 0,
      location: { origin: "https://veil.example", pathname: "/", search: "" },
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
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
    };
    (globalThis as Record<string, unknown>).document = {
      activeElement: null,
      querySelector: () => null,
    };

    let tree = renderHeaderInHarness(auth);
    const input = findElement(tree, (el) => el.type === "input");
    expect(input).not.toBeNull();

    const focusSpy = vi.fn();
    const selectSpy = vi.fn();
    const inputRef =
      (input!.props.ref as { current: unknown } | undefined) ??
      ((input as unknown as { ref?: { current: unknown } }).ref ?? undefined);
    expect(inputRef).toBeDefined();
    inputRef!.current = {
      offsetParent: {},
      value: "星颜社",
      focus: focusSpy,
      select: selectSpy,
    };

    const preventDefault = vi.fn();
    for (const cb of Array.from(listeners.get("keydown") ?? [])) {
      cb({
        key: "/",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        defaultPrevented: false,
        isComposing: false,
        target: null,
        preventDefault,
      } as unknown as Event);
    }
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(selectSpy).toHaveBeenCalledTimes(1);

    (input!.props.onFocus as () => void)();
    tree = renderHeaderInHarness(auth);
    const dropdown = findElement(
      tree,
      (el) => el.type === SearchHistoryDropdown
    );
    expect(dropdown?.props.open).toBe(true);
    expect(dropdown?.props.items).toEqual(["星颜社"]);
    (dropdown!.props.onSelect as (term: string) => void)("星颜社");
    expect(mocks.push).toHaveBeenCalledWith(
      `/search?q=${encodeURIComponent("星颜社")}`
    );
  });

  it("always exposes a link to /tags (全部标签) inside SearchClient's filter sheet both with popular tags and when no tags match", () => {
    const withPopularTagsHtml = renderSearchClientWithOpenFilterSheet({
      initialQuery: "",
      initialCategory: "",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: [SAMPLE_GALLERY],
        total: 1,
        limit: 24,
        offset: 0,
        has_next: false,
        next_offset: 1,
        sort: "relevance",
        q: "",
        category: null,
        tags: [],
        matched_tags: [],
        matched_categories: [],
      },
      categories: [],
      popularTags: POPULAR_TAGS,
      initialError: null,
    });
    expect(withPopularTagsHtml).toContain('href="/tags"');
    expect(withPopularTagsHtml).toContain("全部标签");

    const withoutTagsHtml = renderSearchClientWithOpenFilterSheet({
      initialQuery: "no-tag-match",
      initialCategory: "",
      initialTags: [],
      initialSort: "relevance",
      initialData: {
        items: [],
        total: 0,
        limit: 24,
        offset: 0,
        has_next: false,
        next_offset: 0,
        sort: "relevance",
        q: "no-tag-match",
        category: null,
        tags: [],
        matched_tags: [],
        matched_categories: [],
      },
      categories: [],
      popularTags: [],
      initialError: null,
    });
    expect(withoutTagsHtml).toContain('href="/tags"');
    expect(withoutTagsHtml).toContain("全部标签");
  });
});
