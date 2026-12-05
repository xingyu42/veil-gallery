import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import type { GalleryListItem } from "@/lib/types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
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

import { AuthContext, AuthProvider, type AuthContextValue } from "@/components/AuthProvider";
import GalleryBookmarkButton from "@/components/GalleryBookmarkButton";
import GalleryCard from "@/components/GalleryCard";
import HomeFeed from "@/components/HomeFeed";
import {
  InteractionsContext,
  InteractionsProvider,
  type InteractionsContextValue,
  useInteractions,
} from "@/components/InteractionsProvider";
import MasonryGrid from "@/components/MasonryGrid";

await mocks;

const SAMPLE_GALLERY: GalleryListItem = {
  id: 447,
  title: "[XingYan星颜社] Vol.447 Model",
  series_number: "Vol.447",
  category: "XingYan星颜社",
  image_count: 70,
  uploaded_images: 70,
  status: "ready",
  updated_at: "2026-10-10T12:00:00.000Z",
  cover: {
    image_id: 9001,
    width: 1200,
    height: 1800,
    orientation: "portrait",
  },
};

const MEMBER_USER: AuthUser = {
  id: 7,
  username: "Alice_01",
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeAuthValue(
  overrides: Partial<AuthContextValue> = {}
): AuthContextValue {
  return {
    user: null,
    authenticated: false,
    loading: false,
    emailEnabled: false,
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

function makeInteractionsValue(
  overrides: Partial<InteractionsContextValue> = {}
): InteractionsContextValue {
  const bookmarkedIds = overrides.bookmarkedIds ?? new Set<number>();
  const likedIds = overrides.likedIds ?? new Set<number>();
  return {
    bookmarkedIds,
    likedIds,
    hydrateIds: async () => {},
    seedBookmarkedIds: () => {},
    isBookmarked: (id: number) => bookmarkedIds.has(id),
    isLiked: (id: number) => likedIds.has(id),
    toggleBookmark: async () => null,
    notifyInteractionChange: () => {},
    interactionError: null,
    ...overrides,
  };
}

function ProbeOutsideInteractions() {
  const ctx = useInteractions();
  return createElement("div", {
    "data-bookmarked-size": String(ctx.bookmarkedIds.size),
    "data-liked-size": String(ctx.likedIds.size),
    "data-is-bookmarked": String(ctx.isBookmarked(447)),
    "data-is-liked": String(ctx.isLiked(447)),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Ticket 02 Cloud Bookmarks & Batch Hydration UI", () => {
  it("provides safe Visitor defaults outside InteractionsProvider and renders inside AuthProvider", () => {
    const outsideHtml = renderToStaticMarkup(
      createElement(ProbeOutsideInteractions)
    );
    expect(outsideHtml).toContain('data-bookmarked-size="0"');
    expect(outsideHtml).toContain('data-liked-size="0"');
    expect(outsideHtml).toContain('data-is-bookmarked="false"');
    expect(outsideHtml).toContain('data-is-liked="false"');

    const mountedHtml = renderToStaticMarkup(
      createElement(
        AuthProvider,
        null,
        createElement(
          InteractionsProvider,
          null,
          createElement(MasonryGrid, { items: [SAMPLE_GALLERY] })
        )
      )
    );
    expect(mountedHtml).toContain("Model");
  });

  it("renders GalleryCard and GalleryBookmarkButton from useInteractions without adding like controls to cards", () => {
    const bookmarkedSet = new Set([447]);
    const cardHtml = renderToStaticMarkup(
      createElement(
        InteractionsContext.Provider,
        { value: makeInteractionsValue({ bookmarkedIds: bookmarkedSet }) },
        createElement(GalleryCard, { gallery: SAMPLE_GALLERY })
      )
    );
    expect(cardHtml).toContain('aria-pressed="true"');
    expect(cardHtml).toContain("fill-saved text-saved");
    expect(cardHtml).not.toContain("点赞");
    expect(cardHtml).not.toContain("喜欢");

    const btnHtml = renderToStaticMarkup(
      createElement(
        InteractionsContext.Provider,
        { value: makeInteractionsValue({ bookmarkedIds: bookmarkedSet }) },
        createElement(GalleryBookmarkButton, { gallery: SAMPLE_GALLERY })
      )
    );
    expect(btnHtml).toContain('aria-pressed="true"');
    expect(btnHtml).toContain("已收藏");

    const unbookmarkedBtnHtml = renderToStaticMarkup(
      createElement(
        InteractionsContext.Provider,
        { value: makeInteractionsValue() },
        createElement(GalleryBookmarkButton, { gallery: SAMPLE_GALLERY })
      )
    );
    expect(unbookmarkedBtnHtml).toContain('aria-pressed="false"');
    expect(unbookmarkedBtnHtml).toContain(">收藏<");
  });

  it("shows 已收藏 channel in HomeFeed only for Members and renders calm Visitor prompt on ?tab=saved", () => {
    const visitorFeedHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeAuthValue({ authenticated: false, loading: false }) },
        createElement(HomeFeed, {
          initialPage: {
            items: [SAMPLE_GALLERY],
            total: 1,
            limit: 24,
            offset: 0,
            has_next: false,
          },
          initialError: null,
          categories: [],
          featuredTags: [],
          initialTab: "feed",
        })
      )
    );
    expect(visitorFeedHtml).toContain("最新");
    expect(visitorFeedHtml).not.toContain("已收藏");

    const memberFeedHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: MEMBER_USER,
          }),
        },
        createElement(HomeFeed, {
          initialPage: {
            items: [SAMPLE_GALLERY],
            total: 1,
            limit: 24,
            offset: 0,
            has_next: false,
          },
          initialError: null,
          categories: [],
          featuredTags: [],
          initialTab: "feed",
        })
      )
    );
    expect(memberFeedHtml).toContain("已收藏");

    const visitorSavedTabHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeAuthValue({ authenticated: false, loading: false }) },
        createElement(HomeFeed, {
          initialPage: null,
          initialError: null,
          categories: [],
          featuredTags: [],
          initialTab: "saved",
        })
      )
    );
    expect(visitorSavedTabHtml).toContain("登录后查看收藏的图集");
    expect(visitorSavedTabHtml).toContain("登录");
    expect(visitorSavedTabHtml).toContain("回到最新图流");
    expect(visitorSavedTabHtml).not.toContain("本地收藏");
  });

  it("removes legacy saved-galleries, mounts InteractionsProvider in layout, and keeps client modules free of server imports and jargon", () => {
    expect(
      existsSync(resolve(process.cwd(), "src/lib/saved-galleries.ts"))
    ).toBe(false);

    const layoutSrc = readFileSync(
      resolve(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    expect(layoutSrc).toContain("InteractionsProvider");
    const authIdx = layoutSrc.indexOf("<AuthProvider>");
    const interIdx = layoutSrc.indexOf("<InteractionsProvider>");
    expect(authIdx).toBeGreaterThan(-1);
    expect(interIdx).toBeGreaterThan(authIdx);

    const clientFiles = [
      "src/components/InteractionsProvider.tsx",
      "src/components/MasonryGrid.tsx",
      "src/components/GalleryCard.tsx",
      "src/components/GalleryBookmarkButton.tsx",
      "src/components/HomeFeed.tsx",
    ];
    for (const relPath of clientFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(src.startsWith('"use client";')).toBe(true);
      expect(src).not.toContain("saved-galleries");
      expect(src).not.toContain("useSavedGalleries");
      expect(src).not.toContain("本地收藏");
      expect(src).not.toMatch(
        /from\s+["'](?:@\/lib\/(?:db|redis|auth-|account-schema|email-resend)|next\/server|node:)/
      );
      expect(src).not.toMatch(
        /Neon|Postgres|Redis|源站|数据库|索引|已上传图片|Cookie/
      );
    }

    const galleryPageSrc = readFileSync(
      resolve(process.cwd(), "src/app/gallery/[id]/page.tsx"),
      "utf8"
    );
    expect(galleryPageSrc).toContain("export const revalidate = 3600");
    expect(galleryPageSrc).not.toMatch(/\bcookies\s*\(|\bheaders\s*\(/);
  });
});
