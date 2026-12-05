import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
vi.mock("@/components/HomeFeed", () => ({
  default: (props: Record<string, unknown>) =>
    createElement("div", {
      "data-initial-category": String(props.initialCategory ?? ""),
      "data-initial-tab": String(props.initialTab ?? ""),
    }),
}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn(() => null) }));
vi.mock("@/lib/api", () => ({
  getGalleries: vi.fn().mockResolvedValue({
    items: [],
    total: 0,
    limit: 24,
    offset: 0,
    has_next: false,
    next_offset: 0,
  }),
  getFeaturedTags: vi.fn().mockResolvedValue({ items: [] }),
}));
vi.mock("@/lib/start-offset", () => ({
  resolveGalleryBoundaryOffset: vi.fn().mockResolvedValue(0),
}));

import HomePage from "@/app/page";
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

    const homeElement = await HomePage({
      searchParams: Promise.resolve({
        category: ["Cosplay", "Japan"],
        tab: ["saved", "feed"],
      }),
    });
    const html = renderToStaticMarkup(homeElement);
    expect(html).toContain('data-initial-category="Cosplay"');
    expect(html).toContain('data-initial-tab="saved"');
  });
});
