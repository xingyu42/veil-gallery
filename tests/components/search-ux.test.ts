import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContextValue } from "@/components/AuthProvider";
import type { GalleryListItem, TagItem } from "@/lib/types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    pathname: "/",
    push: vi.fn(),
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

vi.mock("next/navigation", async () => {
  const m = await mocks;
  return {
    usePathname: () => m.pathname,
    useRouter: () => ({ push: m.push }),
  };
});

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

beforeEach(() => {
  vi.clearAllMocks();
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

    const openSheetHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "cos",
        initialCategory: "Cosplay",
        initialTags: [],
        initialSort: "relevance",
        initialFilterOpen: true,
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
      })
    );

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

  it("renders restrained monospace shortcut hint in Header desktop search and removes heavy dropdown shadow", () => {
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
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
          }),
        },
        createElement(Header)
      )
    );

    expect(html).toContain("<kbd");
    expect(html).toContain("font-mono");
    expect(html).not.toContain("shadow-lg");

    const headerSrc = readFileSync(
      resolve(process.cwd(), "src/components/Header.tsx"),
      "utf8"
    );
    expect(headerSrc).toContain("shouldHandleSearchShortcut");
    expect(headerSrc).toContain("parseDirectGalleryJump");
    expect(headerSrc).toContain("useSearchHistory");
  });

  it("always exposes a link to /tags (全部标签) inside SearchClient's filter sheet both with popular tags and when no tags match", () => {
    const withPopularTagsHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "",
        initialCategory: "",
        initialTags: [],
        initialSort: "relevance",
        initialFilterOpen: true,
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
      })
    );
    expect(withPopularTagsHtml).toContain('href="/tags"');
    expect(withPopularTagsHtml).toContain("全部标签");

    const withoutTagsHtml = renderToStaticMarkup(
      createElement(SearchClient, {
        initialQuery: "no-tag-match",
        initialCategory: "",
        initialTags: [],
        initialSort: "relevance",
        initialFilterOpen: true,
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
      })
    );
    expect(withoutTagsHtml).toContain('href="/tags"');
    expect(withoutTagsHtml).toContain("全部标签");
  });
});
