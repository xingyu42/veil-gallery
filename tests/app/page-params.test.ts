import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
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
vi.mock("@/components/SearchClient", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("div", { "data-props": JSON.stringify(props) }),
}));
vi.mock("@/components/TagsCloud", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("div", { "data-props": JSON.stringify(props) }),
}));
vi.mock("@/components/FilterBar", () => ({ default: () => null }));
vi.mock("@/components/InfiniteGalleries", () => ({ default: () => null }));
vi.mock("@/components/FeaturedBar", () => ({ default: () => null }));
vi.mock("@/components/HomeGalleryPreview", () => ({ default: () => null }));
vi.mock("@/lib/db", () => ({ getDb: vi.fn(() => null) }));
vi.mock("@/lib/api", () => ({
  getGalleries: vi.fn().mockResolvedValue({
    items: [],
    total: 0,
    limit: 12,
    offset: 0,
    has_next: false,
    next_offset: 0,
  }),
  getSiteConfig: vi.fn(),
  getFeaturedTags: vi.fn(),
}));
vi.mock("@/lib/start-offset", () => ({
  resolveGalleryBoundaryOffset: vi.fn().mockResolvedValue(0),
}));

import HomePage from "@/app/page";
import GalleriesPage from "@/app/galleries/page";
import SearchPage from "@/app/search/page";
import TagsPage from "@/app/tags/page";

await mocks;

describe("RSC duplicate query param normalization", () => {
  it("does not throw when single-value searchParams arrive as string[] arrays", async () => {
    await expect(
      SearchPage({
        searchParams: Promise.resolve({
          q: ["first", "second"],
          category: ["Cosplay", "Japan"],
          sort: ["latest", "images"],
          tag: ["tagA", "tagB"],
        }),
      })
    ).resolves.toBeTruthy();

    await expect(
      TagsPage({
        searchParams: Promise.resolve({
          q: ["丝袜", "白丝"],
          sort: ["name", "popular"],
          page: ["2", "3"],
        }),
      })
    ).resolves.toBeTruthy();

    await expect(
      GalleriesPage({
        searchParams: Promise.resolve({
          category: ["Cosplay", "Japan"],
        }),
      })
    ).resolves.toBeTruthy();

    let redirectDigest = "";
    try {
      await HomePage({
        searchParams: Promise.resolve({ category: ["Cosplay", "Japan"] }),
      });
    } catch (error) {
      redirectDigest = String((error as { digest?: unknown }).digest ?? "");
    }
    expect(redirectDigest).toBe(
      "NEXT_REDIRECT;replace;/galleries?category=Cosplay;307;"
    );
  });
});
