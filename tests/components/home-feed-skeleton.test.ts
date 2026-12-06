import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AuthContextValue } from "@/components/AuthProvider";

vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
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

import { AuthContext } from "@/components/AuthProvider";
import HomeFeed from "@/components/HomeFeed";
import MasonryGrid from "@/components/MasonryGrid";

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

describe("HomeFeed loading skeleton alignment with MasonryGrid", () => {
  it("shares the 1360px 5-column breakpoint with MasonryGrid and uses mixed aspect-ratio placeholders instead of fixed pixel heights", () => {
    const skeletonHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeAuthValue({ authenticated: false, loading: true }) },
        createElement(HomeFeed, {
          initialPage: null,
          initialError: null,
          categories: [],
          featuredTags: [],
          initialTab: "saved",
        })
      )
    );

    const masonryHtml = renderToStaticMarkup(
      createElement(MasonryGrid, { items: [] })
    );

    const statusDivMatch = skeletonHtml.match(
      /<div[^>]*role="status"[^>]*aria-label="正在加载图集"[^>]*>/
    );
    expect(statusDivMatch).not.toBeNull();
    const skeletonTag = statusDivMatch![0];

    expect(skeletonTag).toContain("grid-cols-2");
    expect(skeletonTag).toContain("sm:grid-cols-3");
    expect(skeletonTag).toContain("lg:grid-cols-4");
    expect(skeletonTag).toContain("min-[1360px]:grid-cols-5");
    expect(skeletonTag).not.toContain("xl:grid-cols-5");

    expect(masonryHtml).toContain("min-[1360px]:grid-cols-5");
    expect(masonryHtml).toContain("lg:grid-cols-4");
    expect(masonryHtml).toContain("sm:grid-cols-3");
    expect(masonryHtml).toContain("grid-cols-2");

    // Mixed aspect-ratio placeholders instead of hardcoded pixel heights
    expect(skeletonHtml).not.toMatch(/style="[^"]*height:\s*\d+px/);
    const ratioMatches = Array.from(
      skeletonHtml.matchAll(/aspect-ratio:\s*([^;"]+)/g),
      (m) => m[1]!.trim()
    );
    expect(ratioMatches.length).toBeGreaterThanOrEqual(8);
    expect(new Set(ratioMatches).size).toBeGreaterThanOrEqual(2);
  });
});
