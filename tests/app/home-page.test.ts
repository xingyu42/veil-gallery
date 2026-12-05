import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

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

await mocks;

describe("HomePage (/)", () => {
  it("passes trimmed category directly to HomeFeed without redirecting", async () => {
    const cjkElement = await HomePage({
      searchParams: Promise.resolve({ category: "XingYan星颜社" }),
    });
    expect(renderToStaticMarkup(cjkElement)).toContain(
      'data-initial-category="XingYan星颜社"'
    );

    const trimmedElement = await HomePage({
      searchParams: Promise.resolve({ category: "  Cosplay  " }),
    });
    expect(renderToStaticMarkup(trimmedElement)).toContain(
      'data-initial-category="Cosplay"'
    );
  });

  it("renders normally with empty initialCategory when category is absent or blank", async () => {
    const element = await HomePage({
      searchParams: Promise.resolve({ category: "   " }),
    });
    const html = renderToStaticMarkup(element);
    expect(html).toContain('data-initial-category=""');
    expect(html).toContain('data-initial-tab="feed"');
  });
});
