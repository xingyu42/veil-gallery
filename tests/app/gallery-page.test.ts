import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryDetail } from "@/lib/types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  // Next.js uses automatic JSX runtime, while Vitest's default esbuild transform emits React.createElement.
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    after: vi.fn(),
    getGallery: vi.fn(),
    getDb: vi.fn(),
    isGalleryHidden: vi.fn(),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
  };
});

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  const resolved = await mocks;
  return { ...original, after: resolved.after };
});
vi.mock("next/navigation", async () => {
  const resolved = await mocks;
  return {
    notFound: resolved.notFound,
  };
});
vi.mock("@/lib/gallery-hidden", async () => {
  const resolved = await mocks;
  return { isGalleryHidden: resolved.isGalleryHidden };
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
vi.mock("@/components/GalleryImages", () => ({
  default: () => null,
}));
vi.mock("@/components/GalleryViewTracker", () => ({
  default: () => null,
}));
vi.mock("@/lib/api", async () => {
  const resolved = await mocks;
  return { getGallery: resolved.getGallery };
});
vi.mock("@/lib/db", async () => {
  const resolved = await mocks;
  return { getDb: resolved.getDb };
});

import GalleryPage, {
  generateMetadata,
  revalidate,
} from "@/app/gallery/[id]/page";

function makeGallery(overrides: Partial<GalleryDetail> = {}): GalleryDetail {
  return {
    id: 447,
    title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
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
    model_name: "Hoshilily",
    model_name_cn: "星之迟迟",
    release_time: "2026-10-09T00:00:00.000Z",
    tags: [
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
      "丝袜",
      " 丝袜 ",
      "Cosplay",
    ],
    images: [],
    ...overrides,
  };
}

const m = await mocks;

beforeEach(() => {
  vi.clearAllMocks();
  m.isGalleryHidden.mockResolvedValue(false);
});

describe("GalleryPage (/gallery/[id])", () => {
  it("renders clickable category, model links, deduplicated tag pills, and schedules after() enrichment", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    m.getDb.mockReturnValue({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    });
    const detail = makeGallery();
    m.getGallery.mockResolvedValue(detail);

    const element = await GalleryPage({ params: Promise.resolve({ id: "447" }) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain(
      `href="/?category=${encodeURIComponent("XingYan星颜社")}"`
    );
    expect(html).toContain(
      `href="/search?q=${encodeURIComponent("星之迟迟")}"`
    );
    expect(html).toContain(
      `href="/search?q=${encodeURIComponent("Hoshilily")}"`
    );
    expect(html).toContain(
      `href="/search?tag=${encodeURIComponent("丝袜")}"`
    );
    expect(html).toContain(
      `href="/search?tag=${encodeURIComponent("Cosplay")}"`
    );
    const stockingMatches = html.match(/href="\/search\?tag=%E4%B8%9D%E8%A2%9C"/g) ?? [];
    expect(stockingMatches).toHaveLength(1);
    expect(html).not.toContain(
      encodeURIComponent("[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)")
    );

    expect(m.after).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(0);
    await (m.after.mock.calls[0]![0] as () => Promise<void>)();
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(queries[0]!.sql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+NOW\(\)/i
    );
  });

  it("does not schedule after() when upstream getGallery fails", async () => {
    m.getGallery.mockRejectedValue(new Error("RATE_LIMIT"));

    const element = await GalleryPage({ params: Promise.resolve({ id: "447" }) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("当前访问较繁忙");
    expect(html).not.toContain("源站");
    expect(m.after).not.toHaveBeenCalled();
  });

  it("masks raw upstream API paths when getGallery rejects with an unknown HTTP error", async () => {
    m.getGallery.mockRejectedValue(new Error("API 502: /v1/gallery/447"));

    const element = await GalleryPage({ params: Promise.resolve({ id: "447" }) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("内容加载失败");
    expect(html).not.toContain("API 502");
    expect(html).not.toContain("/v1/gallery/");
  });

  it("falls back to updateExistingEnrichmentFromDetail online when detail omits cover and uploaded_images", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    m.getDb.mockReturnValue({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    });
    m.getGallery.mockResolvedValue(
      makeGallery({
        uploaded_images: undefined,
        cover: null,
        cover_image_id: undefined,
        images: [],
      })
    );

    await GalleryPage({ params: Promise.resolve({ id: "447" }) });
    expect(m.after).toHaveBeenCalledTimes(1);
    await (m.after.mock.calls[0]![0] as () => Promise<void>)();
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/^UPDATE\s+galleries/i);
    expect(queries[0]!.sql).toMatch(/WHERE\s+id\s*=\s*\$1\s+AND\s+uploaded_images\s*>\s*0\s+AND\s+cover_image_id\s+IS\s+NOT\s+NULL/i);
  });

  it("generates metadata cleanly alongside GalleryPage", async () => {
    m.getGallery.mockResolvedValue(makeGallery());
    const meta = await generateMetadata({ params: Promise.resolve({ id: "447" }) });
    expect(meta).toEqual({
      title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
      description: "XingYan星颜社 70 张图片",
    });
  });

  it("renders GalleryEngagementBar and preserves strictly cookie-free 3600s ISR", async () => {
    expect(revalidate).toBe(3600);
    m.getGallery.mockResolvedValue(makeGallery());

    const element = await GalleryPage({ params: Promise.resolve({ id: "447" }) });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("喜欢");
    expect(html).toContain("收藏");
    expect(html).toContain("tabular-nums");

    const pageSource = readFileSync(
      resolve(process.cwd(), "src/app/gallery/[id]/page.tsx"),
      "utf8"
    );
    expect(pageSource).toContain("export const revalidate = 3600");
    expect(pageSource).toContain("GalleryEngagementBar");
    expect(pageSource).not.toContain("GalleryBookmarkButton");
    expect(pageSource).not.toMatch(/\bcookies\b|\bheaders\b/);
  });

  it("calls notFound() on hidden galleries without hitting upstream or cookies", async () => {
    m.isGalleryHidden.mockResolvedValue(true);

    await expect(
      GalleryPage({ params: Promise.resolve({ id: "447" }) })
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(m.isGalleryHidden).toHaveBeenCalledWith(447);
    expect(m.notFound).toHaveBeenCalledTimes(1);
    expect(m.getGallery).not.toHaveBeenCalled();
    expect(m.after).not.toHaveBeenCalled();

    const meta = await generateMetadata({
      params: Promise.resolve({ id: "447" }),
    });
    expect(meta).toEqual({ title: "图集" });
    expect(m.getGallery).not.toHaveBeenCalled();
  });

  it("mounts the end-of-gallery exit bar with enriched or title-parsed model link and lazy related sentinel", async () => {
    m.getGallery.mockResolvedValue(makeGallery());
    const enrichedElement = await GalleryPage({
      params: Promise.resolve({ id: "447" }),
    });
    const enrichedHtml = renderToStaticMarkup(enrichedElement);
    expect(enrichedHtml).toContain("图集末尾导航");
    expect(enrichedHtml).toContain("返回顶部");
    expect(enrichedHtml).toContain("查看 星之迟迟 全部图集");
    expect(enrichedHtml).toContain("data-related-sentinel");
    expect(enrichedHtml).not.toContain("·");
    expect(enrichedHtml).not.toContain("→");

    m.getGallery.mockResolvedValue(
      makeGallery({
        title: "YiTuYu艺图语 Vol.8077 小杜同学 (30P)",
        series_number: "Vol.8077",
        model_name: null,
        model_name_cn: null,
      })
    );
    const titleFallbackElement = await GalleryPage({
      params: Promise.resolve({ id: "448" }),
    });
    const titleFallbackHtml = renderToStaticMarkup(titleFallbackElement);
    expect(titleFallbackHtml).toContain("查看 小杜同学 全部图集");
    expect(titleFallbackHtml).toContain(
      `href="/search?q=${encodeURIComponent("小杜同学")}"`
    );
  });
});
