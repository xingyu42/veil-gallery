import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryListItem } from "@/lib/types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    getDb: vi.fn(),
    getRedis: vi.fn(),
    getGalleries: vi.fn(),
    getFeaturedTags: vi.fn(),
  };
});

vi.mock("@/components/HomeFeed", () => ({
  default: (props: Record<string, unknown>) => {
    const initialPage = props.initialPage as
      | { items?: GalleryListItem[] }
      | null
      | undefined;
    const itemIds = (initialPage?.items ?? []).map((item) => item.id).join(",");
    return createElement("div", {
      "data-initial-category": String(props.initialCategory ?? ""),
      "data-initial-tab": String(props.initialTab ?? ""),
      "data-initial-error": String(props.initialError ?? ""),
      "data-item-ids": itemIds,
    });
  },
}));
vi.mock("@/lib/db", async () => {
  const m = await mocks;
  return { getDb: m.getDb };
});
vi.mock("@/lib/redis", async () => {
  const m = await mocks;
  return { getRedis: m.getRedis };
});
vi.mock("@/lib/api", async () => {
  const m = await mocks;
  return {
    getGalleries: m.getGalleries,
    getFeaturedTags: m.getFeaturedTags,
  };
});
vi.mock("@/lib/start-offset", () => ({
  resolveGalleryBoundaryOffset: vi.fn().mockResolvedValue(0),
}));

import HomePage from "@/app/page";

const m = await mocks;

beforeEach(() => {
  vi.clearAllMocks();
  m.getDb.mockReturnValue(null);
  m.getRedis.mockReturnValue(null);
  m.getGalleries.mockResolvedValue({
    items: [],
    total: 0,
    limit: 24,
    offset: 0,
    has_next: false,
    next_offset: 0,
  });
  m.getFeaturedTags.mockResolvedValue({ items: [] });
});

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

  it("filters hidden galleries in upstream fallback via Redis and sets initialError fail-closed when all visibility stores fail", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const upstreamItems: GalleryListItem[] = [
      {
        id: 101,
        title: "Visible",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: null,
      },
      {
        id: 102,
        title: "Hidden",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: null,
      },
    ];
    m.getGalleries.mockResolvedValue({
      items: upstreamItems,
      total: 2,
      limit: 24,
      offset: 0,
      has_next: false,
      next_offset: 2,
    });
    m.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon outage")),
    });

    // DB fails, Redis available -> filters out 102
    m.getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue(["visible", "hidden"]),
    });
    const filteredHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(filteredHtml).toContain('data-item-ids="101"');
    expect(filteredHtml).toContain('data-initial-error=""');

    // DB fails and Redis unavailable -> fail-closed: sets initialError and omits unfiltered items
    m.getRedis.mockReturnValue(null);
    const failClosedHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(failClosedHtml).toContain('data-item-ids=""');
    expect(failClosedHtml).toContain('data-initial-error="当前访问较繁忙，请稍后再试"');
    warnSpy.mockRestore();
  });
});
