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
const dbMocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(() => null),
}));

vi.mock("@/lib/db", () => ({ getDb: dbMocks.getDb }));
vi.mock("@/lib/redis", () => ({ getRedis: dbMocks.getRedis }));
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
    dbMocks.getDb.mockReturnValue(null);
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

  it("passes popularTags and visible exact_gallery from SearchPage SSR", async () => {
    dbMocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) return [{ value: { pg_trgm: true } }];
        if (/GROUP\s+BY\s+category/i.test(sql)) return [];
        if (/FROM\s+tags/i.test(sql)) {
          return [
            {
              id: 1,
              name: "黑丝",
              normalized_name: "黑丝",
              gallery_count: 500,
            },
          ];
        }
        if (/WHERE\s+id\s*=\s*\$1\b/i.test(sql)) {
          return [
            {
              id: 447,
              title: "[XingYan星颜社] Exact 447 (60P)",
              series_number: null,
              category: "XingYan星颜社",
              image_count: 60,
              uploaded_images: 60,
              status: "ready",
              updated_at: "2026-10-05T00:00:00.000Z",
              cover_image_id: 4470,
              cover_width: 800,
              cover_height: 1200,
              cover_orientation: "portrait",
              cover_file_name: null,
            },
          ];
        }
        return [];
      }),
    });

    const el = await SearchPage({
      searchParams: Promise.resolve({ q: "447" }),
    });
    const html = renderToStaticMarkup(el);
    expect(html).toContain("Exact 447");
    expect(html).toContain("黑丝");
  });

  it("keeps SSR results when the exact-gallery visibility query fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const query = vi.fn(async (sql: string) => {
      if (/^SELECT hidden_at/.test(sql)) throw new Error("exact visibility failed");
      if (/WHERE\s+id\s*=\s*\$1\b/i.test(sql)) return [{ id: 447, title: "Exact candidate" }];
      if (/COUNT\(\*\) OVER/.test(sql) && /FROM galleries/.test(sql)) {
        return [{ id: 448, title: "Public series result" }];
      }
      return [];
    });
    dbMocks.getDb.mockReturnValue({ query });
    const html = renderToStaticMarkup(await SearchPage({
      searchParams: Promise.resolve({ q: "447" }),
    }));
    expect(html).toContain("Public series result");
    expect(html).not.toContain("Exact candidate");
    expect(html).not.toContain("搜索服务暂不可用");
    warn.mockRestore();
  });

  it("bounds SSR queries and tags before loading search and matched tags", async () => {
    const query = vi.fn<(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>>(
      async () => []
    );
    dbMocks.getDb.mockReturnValue({ query });
    const q = "甲 乙 丙 丁 戊 己 庚 辛";
    const tags = Array.from({ length: 9 }, (_, i) => `label_${i + 1}`);
    const html = renderToStaticMarkup(await SearchPage({
      searchParams: Promise.resolve({ q: `${q} ${"越界".repeat(100)}`, tag: tags }),
    }));
    expect(html).toContain(q);
    expect(html).toContain("label_8");
    expect(html).not.toContain("label_9");
    const statements = query.mock.calls;
    expect(statements.find(([sql]) => /GROUP BY model_name\b/.test(sql))?.[1])
      .toContainEqual(q.split(" "));
    expect(statements.some(([sql, params]) => /FROM tags/.test(sql) && params?.includes(`%${q}%`)))
      .toBe(true);
    expect(JSON.stringify(statements)).not.toMatch(/label_9|越界/);
  });
});
