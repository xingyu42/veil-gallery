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
    preload: vi.fn(),
  };
});

vi.mock("react-dom", async (importOriginal) => {
  const original = await importOriginal<typeof import("react-dom")>();
  const m = await mocks;
  return {
    ...original,
    preload: m.preload,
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

  it("rechecks Neon visibility before rendering results from the index", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/^SELECT id FROM galleries WHERE id = ANY/.test(sql)) return [{ id: 102 }];
      if (/LIMIT[\s\S]*OFFSET/.test(sql)) {
        return [{ id: 101, title: "Public" }, { id: 102, title: "Hidden" }];
      }
      return [];
    });
    m.getDb.mockReturnValue({ query });
    m.getRedis.mockReturnValue({ mget: vi.fn().mockResolvedValue(["visible", "visible"]) });

    const html = renderToStaticMarkup(await HomePage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('data-item-ids="101"');
    expect(m.getGalleries).not.toHaveBeenCalled();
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

    m.getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue(["visible", "hidden"]),
      smismember: vi.fn().mockResolvedValue([0]),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
    });
    const filteredHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(filteredHtml).toContain('data-item-ids="101"');
    expect(filteredHtml).toContain('data-initial-error=""');

    m.getRedis.mockReturnValue(null);
    const failClosedHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(failClosedHtml).toContain('data-item-ids=""');
    expect(failClosedHtml).toContain('data-initial-error="当前访问较繁忙，请稍后再试"');
    warnSpy.mockRestore();
  });

  it("preloads the first 4 Displayable Gallery covers with high priority Canonical Image URLs on feed render", async () => {
    const items: GalleryListItem[] = [
      {
        id: 1,
        title: "No cover",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        uploaded_images: 10,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: null,
      },
      {
        id: 2,
        title: "Placeholder zero uploaded",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        uploaded_images: 0,
        status: "pending",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9002, width: 1200, height: 1600, orientation: "portrait" },
      },
      {
        id: 3,
        title: "Displayable 1",
        series_number: null,
        category: "Cosplay",
        image_count: 20,
        uploaded_images: 20,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9003, width: 1200, height: 1600, orientation: "portrait" },
      },
      {
        id: 4,
        title: "Displayable 2",
        series_number: null,
        category: "Cosplay",
        image_count: 20,
        uploaded_images: 20,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9004, width: 1200, height: 1600, orientation: "portrait" },
      },
      {
        id: 5,
        title: "Displayable 3",
        series_number: null,
        category: "Cosplay",
        image_count: 20,
        uploaded_images: 20,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9005, width: 1200, height: 1600, orientation: "portrait" },
      },
      {
        id: 6,
        title: "Displayable 4",
        series_number: null,
        category: "Cosplay",
        image_count: 20,
        uploaded_images: 20,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9006, width: 1200, height: 1600, orientation: "portrait" },
      },
      {
        id: 7,
        title: "Displayable 5 beyond LCP cap",
        series_number: null,
        category: "Cosplay",
        image_count: 20,
        uploaded_images: 20,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: { image_id: 9007, width: 1200, height: 1600, orientation: "portrait" },
      },
    ];
    m.getGalleries.mockResolvedValue({
      items,
      total: items.length,
      limit: 24,
      offset: 0,
      has_next: false,
      next_offset: items.length,
    });
    m.getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue(items.map(() => "visible")),
      smismember: vi.fn().mockResolvedValue(items.map(() => 0)),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
    });

    await HomePage({ searchParams: Promise.resolve({}) });

    expect(m.preload).toHaveBeenCalledTimes(4);
    expect(m.preload).toHaveBeenNthCalledWith(1, "/api/image/9003", {
      as: "image",
      fetchPriority: "high",
    });
    expect(m.preload).toHaveBeenNthCalledWith(2, "/api/image/9004", {
      as: "image",
      fetchPriority: "high",
    });
    expect(m.preload).toHaveBeenNthCalledWith(3, "/api/image/9005", {
      as: "image",
      fetchPriority: "high",
    });
    expect(m.preload).toHaveBeenNthCalledWith(4, "/api/image/9006", {
      as: "image",
      fetchPriority: "high",
    });

    m.preload.mockClear();
    await HomePage({ searchParams: Promise.resolve({ tab: "saved" }) });
    expect(m.preload).not.toHaveBeenCalled();
  });

  it("allows upstream browsing when neither Neon nor Redis is configured, and fails closed when getDb throws", async () => {
    const upstreamItems: GalleryListItem[] = [
      {
        id: 201,
        title: "Public Upstream",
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
      total: 1,
      limit: 24,
      offset: 0,
      has_next: false,
      next_offset: 1,
    });
    m.getDb.mockReturnValue(null);
    m.getRedis.mockReturnValue(null);

    const openHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(openHtml).toContain('data-item-ids="201"');
    expect(openHtml).toContain('data-initial-error=""');

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.getDb.mockImplementation(() => {
      throw new Error("neon init failure");
    });
    const failClosedHtml = renderToStaticMarkup(
      await HomePage({ searchParams: Promise.resolve({}) })
    );
    expect(failClosedHtml).toContain('data-item-ids=""');
    expect(failClosedHtml).toContain('data-initial-error="当前访问较繁忙，请稍后再试"');
    warnSpy.mockRestore();
  });
});
