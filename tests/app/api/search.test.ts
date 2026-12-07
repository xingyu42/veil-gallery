import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  unstableCache: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("next/cache", () => ({ unstable_cache: mocks.unstableCache }));

import { GET } from "@/app/api/search/route";
import { loadCachedExactGalleryByQuery } from "@/lib/search-galleries";

function makeRequest(queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/search?${queryString}`
    : "http://localhost:3000/api/search";
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRedis.mockReturnValue(null);
  mocks.unstableCache.mockImplementation((loader) => loader);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mockSearchDb(query: DbClient["query"], batchVisibility: DbClient["query"] = async () => []) {
  mocks.getDb.mockReturnValue({
    query: (sql: string, params?: unknown[]) =>
      /^SELECT id FROM galleries WHERE id = ANY/i.test(sql)
        ? batchVisibility(sql, params)
        : query(sql, params),
  });
}

function makeDbRow(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category: "Cosplay",
    image_count: 60,
    uploaded_images: 60,
    status: "ready",
    updated_at: "2026-10-05T00:00:00.000Z",
    cover_image_id: id * 10,
    cover_width: 800,
    cover_height: 1200,
    cover_orientation: "portrait",
    cover_file_name: null,
    total_count: 1,
    ...overrides,
  };
}

function isCategoryAggSql(sql: string): boolean {
  return /GROUP\s+BY\s+category/i.test(sql);
}

function isAliasLookupSql(sql: string): boolean {
  return /GROUP\s+BY\s+model_name/i.test(sql);
}

function isExactIdLookupSql(sql: string): boolean {
  return /WHERE\s+id\s*=\s*\$1\b/i.test(sql);
}

describe("GET /api/search", () => {
  it("returns 503 with Cache-Control: no-store when Neon is not configured", async () => {
    mocks.getDb.mockReturnValue(null);

    const res = await GET(makeRequest("q=coser"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "SEARCH_UNAVAILABLE",
      message: "搜索服务暂不可用，请稍后再试",
    });
  });

  it("returns 503 with Cache-Control: no-store when database query fails", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("connection refused")),
    });

    const res = await GET(makeRequest("q=coser"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "SEARCH_UNAVAILABLE",
      message: "搜索服务暂不可用，请稍后再试",
    });
  });

  it("validates sort, limit, and offset query parameters and returns 400 on invalid inputs", async () => {
    const query = vi.fn().mockResolvedValue([]);
    mockSearchDb(query);

    const invalidSort = await GET(makeRequest("q=test&sort=random"));
    expect(invalidSort.status).toBe(400);
    expect(invalidSort.headers.get("Cache-Control")).toBe("no-store");

    const invalidLimit = await GET(makeRequest("q=test&limit=0"));
    expect(invalidLimit.status).toBe(400);

    const nonNumericLimit = await GET(makeRequest("q=test&limit=abc"));
    expect(nonNumericLimit.status).toBe(400);

    const negativeOffset = await GET(makeRequest("q=test&offset=-1"));
    expect(negativeOffset.status).toBe(400);

    const deepOffset = await GET(makeRequest("q=test&offset=5001"));
    expect(deepOffset.status).toBe(400);

    const tooLongQuery = await GET(makeRequest(`q=${"a".repeat(121)}`));
    expect(tooLongQuery.status).toBe(400);

    const tooManyTags = await GET(
      makeRequest(
        Array.from({ length: 9 }, (_, idx) => `tag=t${idx + 1}`).join("&")
      )
    );
    expect(tooManyTags.status).toBe(400);

    expect(query).not.toHaveBeenCalled();
  });

  it("returns paginated GalleryListItem rows with CDN Cache-Control and ILIKE/trgm ranking", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [
          { name: "XingYan星颜社", gallery_count: 142 },
          { name: "Cosplay", gallery_count: 310 },
        ];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [
          makeDbRow(301, { title: "[XingYan星颜社] Vol.447 (70P)", total_count: 6 }),
          makeDbRow(302, { title: "XingYan星颜社 Vol.448 (65P)", total_count: 6 }),
        ];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(
      makeRequest(
        `q=${encodeURIComponent("XingYan星颜社")}&sort=relevance&limit=2&offset=0`
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 301,
          title: "[XingYan星颜社] Vol.447 (70P)",
          series_number: null,
          category: "Cosplay",
          image_count: 60,
          uploaded_images: 60,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: {
            image_id: 3010,
            width: 800,
            height: 1200,
            orientation: "portrait",
          },
        },
        {
          id: 302,
          title: "XingYan星颜社 Vol.448 (65P)",
          series_number: null,
          category: "Cosplay",
          image_count: 60,
          uploaded_images: 60,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: {
            image_id: 3020,
            width: 800,
            height: 1200,
            orientation: "portrait",
          },
        },
      ],
      total: 6,
      limit: 2,
      offset: 0,
      has_next: true,
      next_offset: 2,
      sort: "relevance",
      q: "XingYan星颜社",
      matched_tags: [],
      category: null,
      tags: [],
      matched_categories: [{ name: "XingYan星颜社", gallery_count: 142 }],
    });

    const searchSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    );
    expect(searchSql).toBeDefined();
    expect(searchSql!.sql).toMatch(/ILIKE/i);
    expect(searchSql!.sql).toMatch(/similarity\(/i);
    expect(searchSql!.params).toContain("xingyan 星颜社");
  });

  it("supports latest and images sort modes when browsing or searching", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      return [makeDbRow(101, { total_count: 1 })];
    });
    mockSearchDb(query);

    const latestRes = await GET(makeRequest("sort=latest&limit=12&offset=0"));
    expect(latestRes.status).toBe(200);
    const latestSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(latestSql.sql).toMatch(/ORDER\s+BY\s+updated_at\s+DESC,\s*id\s+DESC/i);

    executed.length = 0;
    const imagesRes = await GET(
      makeRequest("q=cosplay&sort=images&limit=12&offset=0")
    );
    expect(imagesRes.status).toBe(200);
    const imagesSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(imagesSql.sql).toMatch(/ORDER\s+BY\s+uploaded_images\s+DESC/i);
  });

  it("supports category-only browsing and combined q + category filtering, capping matched_categories at 6", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [
          { name: "Cosplay正片", gallery_count: 10 },
          { name: "Cosplay日常", gallery_count: 20 },
          { name: "Cosplay漫展", gallery_count: 30 },
          { name: "Cosplay私房", gallery_count: 40 },
          { name: "Cosplay精选", gallery_count: 50 },
          { name: "Cosplay合集", gallery_count: 60 },
          { name: "Cosplay", gallery_count: 200 },
          { name: "Cosplay番外", gallery_count: 5 },
          { name: "XiuRen秀人网", gallery_count: 500 },
        ];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(701, { category: "Cosplay", total_count: 6 })];
      }
      return [];
    });
    mockSearchDb(query);

    const categoryOnlyRes = await GET(makeRequest("category=Cosplay&limit=12&offset=0"));
    expect(categoryOnlyRes.status).toBe(200);
    const categoryOnlyBody = await categoryOnlyRes.json();
    expect(categoryOnlyBody.category).toBe("Cosplay");
    expect(categoryOnlyBody.matched_categories).toBeUndefined();
    const categoryOnlySql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(categoryOnlySql.sql).toMatch(/category\s*=\s*\$1/i);
    expect(categoryOnlySql.params).toEqual(["Cosplay", 13, 0]);

    executed.length = 0;
    const combinedRes = await GET(
      makeRequest(`q=${encodeURIComponent("Cosplay")}&category=Cosplay&limit=12&offset=0`)
    );
    expect(combinedRes.status).toBe(200);
    const combinedBody = await combinedRes.json();
    expect(combinedBody.category).toBe("Cosplay");
    expect(combinedBody.matched_categories).toHaveLength(6);
    expect(combinedBody.matched_categories[0]).toEqual({
      name: "Cosplay",
      gallery_count: 200,
    });
    expect(
      combinedBody.matched_categories.some(
        (c: { name: string }) => c.name === "XiuRen秀人网"
      )
    ).toBe(false);

    const combinedSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(combinedSql.sql).toMatch(/AND\s+\(?category\s*=\s*\$\d+/i);
    expect(combinedSql.params).toContain("Cosplay");
  });

  it("triggers pg_trgm similarity fallback when primary recall returns fewer than 5 hits", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let galleryCalls = 0;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        galleryCalls += 1;
        if (galleryCalls === 1) {
          return [makeDbRow(501, { title: "Xingy Match", total_count: 1 })];
        }
        return [
          makeDbRow(502, { title: "XingYan Studio", total_count: 2 }),
          makeDbRow(503, { title: "XingYan Vol.12", total_count: 2 }),
        ];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(makeRequest("q=xingy&limit=12&offset=0"));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([501, 502, 503]);
    expect(body.total).toBe(3);
    expect(body.has_next).toBe(false);

    const galleryQueries = executed.filter(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    );
    expect(galleryQueries).toHaveLength(2);
    expect(galleryQueries[1]!.sql).toMatch(/word_similarity/i);
  });

  it("works cleanly with ILIKE even when pg_trgm is disabled", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: false } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(601, { title: "Fallback Match", total_count: 1 })];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(makeRequest("q=Fallback&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([601]);

    const galleryQueries = executed.filter(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    );
    expect(galleryQueries).toHaveLength(1);
    expect(galleryQueries[0]!.sql).toMatch(/ILIKE/i);
    expect(galleryQueries[0]!.sql).not.toMatch(/similarity/i);
  });

  it("returns up to 12 matched_tags when q is non-empty and skips tag query when q is empty", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(701, { total_count: 1 })];
      }
      if (/FROM\s+tags/i.test(sql)) {
        return Array.from({ length: 12 }, (_, idx) => ({
          id: idx + 1,
          name: `丝袜-${idx + 1}`,
          normalized_name: `丝袜-${idx + 1}`,
          gallery_count: 100 - idx,
          total_count: 30,
        }));
      }
      return [];
    });
    mockSearchDb(query);

    const withQueryRes = await GET(
      makeRequest(`q=${encodeURIComponent("丝袜")}&limit=12&offset=0`)
    );
    expect(withQueryRes.status).toBe(200);
    const withQueryBody = await withQueryRes.json();
    expect(withQueryBody.matched_tags).toHaveLength(12);
    expect(withQueryBody.matched_tags[0]).toEqual({
      id: 1,
      name: "丝袜-1",
      normalized_name: "丝袜-1",
      gallery_count: 100,
    });
    const tagSql = executed.find((e) => /FROM\s+tags/i.test(e.sql))!;
    expect(tagSql.params).toContain(12);

    executed.length = 0;
    const emptyQueryRes = await GET(makeRequest("limit=12&offset=0"));
    expect(emptyQueryRes.status).toBe(200);
    const emptyQueryBody = await emptyQueryRes.json();
    expect(emptyQueryBody.matched_tags).toEqual([]);
    expect(executed.some((e) => /FROM\s+tags/i.test(e.sql))).toBe(false);
  });

  it("supports tag-only browsing and multi-tag AND intersection alongside q and category", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [{ name: "Cosplay", gallery_count: 50 }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(901, { title: "优香 丝袜 Cosplay", total_count: 6 })];
      }
      return [];
    });
    mockSearchDb(query);

    const singleTagRes = await GET(
      makeRequest(`tag=${encodeURIComponent("丝袜")}&limit=12&offset=0`)
    );
    expect(singleTagRes.status).toBe(200);
    const singleSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(singleSql.sql).toMatch(/tags\s*@>\s*ARRAY\[\$\d+\]::text\[\]/i);
    expect(singleSql.params).toContain("%丝袜%");

    executed.length = 0;
    const res = await GET(
      makeRequest(
        `q=${encodeURIComponent("优香")}&category=Cosplay&tag=${encodeURIComponent("开裆丝袜")}&tag=${encodeURIComponent("Cosplay")}&tag=${encodeURIComponent(" 开裆丝袜 ")}`
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tags).toEqual(["开裆丝袜", "Cosplay"]);
    expect(body.category).toBe("Cosplay");
    expect(body.q).toBe("优香");

    const multiSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    const arrayMatches =
      multiSql.sql.match(/tags\s*@>\s*ARRAY\[\$\d+\]::text\[\]/gi) ?? [];
    expect(arrayMatches).toHaveLength(2);
    expect(multiSql.sql).toMatch(/\bsearch_title\s+ILIKE\s+\$\d+\s+ESCAPE/i);
    expect(multiSql.sql).toMatch(
      /\(' '\s*\|\|\s*search_title\s*\|\|\s*' '\)\s+ILIKE\s+\$\d+\s+ESCAPE/i
    );
    expect(multiSql.sql).toMatch(
      /REGEXP_REPLACE\([\s\S]*NORMALIZE\(LOWER\(COALESCE\(category,\s*''\)\),\s*NFKC\)/i
    );
    expect(multiSql.params).toContain("%开裆丝袜%");
    expect(multiSql.params).not.toContain("% 开裆丝袜 %");
    expect(multiSql.params).toContain("% cosplay %");

    executed.length = 0;
    await GET(makeRequest(`tag=${encodeURIComponent("XingYan星颜社")}`));
    const mixedBrandSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(mixedBrandSql.sql).toMatch(/\\u3040-\\u30ff/i);
    expect(mixedBrandSql.params).toContain("%xingyan 星颜社%");
  });

  it("applies tiered relevance ordering: model_name_cn / model_name > search_title > search_tags > category", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1001, { total_count: 6 })];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(makeRequest("q=hoshilily%20cosplay&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const searchSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!.sql;
    expect(searchSql).toMatch(
      /ORDER\s+BY[\s\S]*model_name_cn[\s\S]*search_title[\s\S]*search_tags[\s\S]*category/i
    );
    expect(executed[executed.length - 1]!.params).toContain("%hoshilily%");
    expect(executed[executed.length - 1]!.params).toContain("%cosplay%");
  });

  it("expands Chinese model queries via Model Alias Expansion with direct hits ranked before alias hits", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (isAliasLookupSql(sql)) {
        return [{ model_name: "Li Li Sha", alias_count: 2 }];
      }
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [
          makeDbRow(1101, {
            title: "XingYan星颜社 Vol.447 Li Li Sha (77P)",
            total_count: 1,
          }),
        ];
      }
      if (
        /FROM\s+galleries/i.test(sql) &&
        /AND\s+NOT\s*\(/i.test(sql) &&
        !/word_similarity/i.test(sql)
      ) {
        return [
          makeDbRow(1102, {
            title: "YiTuYu Li Li Sha Vol.10 (60P)",
            category: "YiTuYu",
            total_count: 4,
          }),
        ];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(
      makeRequest(`q=${encodeURIComponent("李丽莎")}&limit=12&offset=0`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([1101, 1102]);
    expect(body.total).toBe(5);
  });

  it("matches tags NFKC case-insensitively, skips redundant metadata on pagination, and redacts credentials in error logs", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (/FROM\s+tags/i.test(sql)) {
        return [{ id: 1, name: "丝袜", normalized_name: "丝袜", gallery_count: 10 }];
      }
      if (isCategoryAggSql(sql)) {
        return [{ name: "Cosplay", gallery_count: 10 }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1301, { total_count: 24 })];
      }
      return [];
    });
    mockSearchDb(query);

    const page1Res = await GET(
      makeRequest(`q=${encodeURIComponent("丝袜")}&tag=${encodeURIComponent("ＣｏｓＰｌａｙ")}&limit=12&offset=0`)
    );
    expect(page1Res.status).toBe(200);
    expect(
      executed.some(
        (e) =>
          /LOWER\(NORMALIZE\(BTRIM\(_t\),\s*NFKC\)\)/i.test(e.sql) &&
          e.params.includes("cosplay")
      )
    ).toBe(true);
    expect(executed.some((e) => /FROM\s+tags/i.test(e.sql))).toBe(true);
    expect(executed.some((e) => isCategoryAggSql(e.sql))).toBe(true);

    executed.length = 0;
    const page2Res = await GET(
      makeRequest(`q=${encodeURIComponent("丝袜")}&limit=12&offset=12&include_meta=0`)
    );
    expect(page2Res.status).toBe(200);
    const page2Body = await page2Res.json();
    expect(page2Body.matched_tags).toEqual([]);
    expect(page2Body.matched_categories).toEqual([]);
    expect(executed.some((e) => /FROM\s+tags/i.test(e.sql))).toBe(false);
    expect(executed.some((e) => isCategoryAggSql(e.sql))).toBe(false);

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValue({
      query: vi
        .fn()
        .mockRejectedValue(
          new Error(
            "Error connecting to database: fetch failed for postgresql://myuser:s3cr3tPass@ep-test.neon.tech/neondb"
          )
        ),
    });
    const errRes = await GET(makeRequest("q=coser"));
    expect(errRes.status).toBe(503);
    const logged = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("s3cr3tPass");
    expect(logged).toContain("postgresql://***@ep-test.neon.tech/neondb");
    errorSpy.mockRestore();
  });

  it("keeps numeric series numbers word-bounded in primary and pg_trgm fuzzy queries", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1401, { total_count: 1 })];
      }
      return [];
    });
    mockSearchDb(query);

    const galleryQueries = () =>
      executed.filter(
        (e) =>
          /FROM\s+galleries/i.test(e.sql) &&
          !isCategoryAggSql(e.sql) &&
          !isAliasLookupSql(e.sql) &&
          !isExactIdLookupSql(e.sql)
      );

    await GET(makeRequest("q=447&sort=latest&limit=12&offset=0"));
    const numPrimary = galleryQueries()[0]!;
    expect(numPrimary.sql).toMatch(/series_number\s+IS\s+NOT\s+NULL/i);
    expect(numPrimary.params).toContain("% 447 %");
    expect(numPrimary.params).not.toContain("%447%");
    expect(executed.some((e) => /word_similarity|search_title\s+%/i.test(e.sql))).toBe(false);

    executed.length = 0;
    await GET(makeRequest("q=Vol.447&sort=relevance&limit=12&offset=0"));
    const trgmFuzzy = galleryQueries().find((e) => /word_similarity/i.test(e.sql));
    expect(trgmFuzzy).toBeDefined();
    expect(trgmFuzzy!.params).toContain("vol");
    expect(trgmFuzzy!.params).toContain("% 447 %");
    expect(trgmFuzzy!.params).not.toContain("%447%");
  });

  it("strips freshly hidden galleries from search results via Redis visibility cache without breaking Cache-Control", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [
          makeDbRow(301, { total_count: 6 }),
          makeDbRow(302, { total_count: 6 }),
        ];
      }
      return [];
    });
    mockSearchDb(query);
    mocks.getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue(["visible", "hidden"]),
    });

    const res = await GET(makeRequest("q=cosplay&limit=12&offset=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([301]);
  });

  it("attaches exact_gallery for pure positive integer q at offset 0 without disrupting series-number search", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (isExactIdLookupSql(sql)) {
        return [
          makeDbRow(447, {
            title: "[XingYan星颜社] Exact Gallery 447 (64P)",
            uploaded_images: 64,
            image_count: 64,
          }),
        ];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [
          makeDbRow(1401, {
            title: "[XiuRen秀人网] Vol.447 Model A (70P)",
            series_number: "Vol.447",
            total_count: 1,
          }),
        ];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(makeRequest("q=447&sort=latest&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.exact_gallery).toEqual({
      id: 447,
      title: "[XingYan星颜社] Exact Gallery 447 (64P)",
      series_number: null,
      category: "Cosplay",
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
    });
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([1401]);

    const exactSql = executed.find((e) => isExactIdLookupSql(e.sql));
    expect(exactSql).toBeDefined();
    expect(exactSql!.sql).toMatch(/uploaded_images\s*>\s*0/i);
    expect(exactSql!.sql).toMatch(/cover_image_id\s+IS\s+NOT\s+NULL/i);
    expect(exactSql!.sql).toMatch(/hidden_at\s+IS\s+NULL/i);
    expect(exactSql!.params).toEqual([447]);
  });

  it("strips hidden exact_gallery via Redis visibility cache and skips exact lookup on pagination, include_meta=0, or invalid integer q", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (isExactIdLookupSql(sql)) {
        return [makeDbRow(8888, { title: "Hidden Exact 8888" })];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(2001, { title: "Vol.8888 Public", total_count: 24 })];
      }
      return [];
    });
    mockSearchDb(query);
    mocks.getRedis.mockReturnValue({
      mget: vi.fn(async (...keys: string[]) =>
        keys.map((key) => (key.endsWith(":8888") ? "hidden" : "visible"))
      ),
      get: vi.fn(async (key: string) => key === "gallery:vis:8888" ? "hidden" : null),
    });

    const hiddenRes = await GET(makeRequest("q=8888&limit=12&offset=0"));
    expect(hiddenRes.status).toBe(200);
    const hiddenBody = await hiddenRes.json();
    expect(hiddenBody.exact_gallery).toBeUndefined();
    expect(hiddenBody.items.map((item: { id: number }) => item.id)).toEqual([2001]);

    executed.length = 0;
    const pagedRes = await GET(makeRequest("q=8888&limit=12&offset=12"));
    expect(pagedRes.status).toBe(200);
    expect((await pagedRes.json()).exact_gallery).toBeUndefined();
    expect(executed.some((e) => isExactIdLookupSql(e.sql))).toBe(false);

    executed.length = 0;
    const skipMetaRes = await GET(
      makeRequest("q=8888&limit=12&offset=0&include_meta=0")
    );
    expect(skipMetaRes.status).toBe(200);
    expect((await skipMetaRes.json()).exact_gallery).toBeUndefined();
    expect(executed.some((e) => isExactIdLookupSql(e.sql))).toBe(false);

    executed.length = 0;
    const overflowRes = await GET(
      makeRequest("q=99999999999999&limit=12&offset=0")
    );
    expect(overflowRes.status).toBe(200);
    expect((await overflowRes.json()).exact_gallery).toBeUndefined();
    expect(executed.some((e) => isExactIdLookupSql(e.sql))).toBe(false);
  });

  it("isolates optional exact_gallery errors so numeric series search still succeeds with 200", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (isExactIdLookupSql(sql)) {
        throw new Error("exact_gallery point lookup timeout");
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1401, { title: "Vol.447 Series Hit", total_count: 1 })];
      }
      return [];
    });
    mockSearchDb(query);

    const res = await GET(makeRequest("q=447&sort=latest&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.exact_gallery).toBeUndefined();
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([1401]);
    warnSpy.mockRestore();
  });

  it("filters stale SWR results even when the refresh loader runs", async () => {
    vi.stubEnv("VITEST", "");
    vi.stubEnv("NODE_ENV", "development");
    const visibility = vi.fn().mockResolvedValue([{ id: 301 }]);
    const query = vi.fn(async (sql: string) => {
      if (/LIMIT[\s\S]*OFFSET/.test(sql)) return [makeDbRow(302, { total_count: 6 })];
      return [];
    });
    mockSearchDb(query, visibility);
    mocks.getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue(["visible", "visible"]),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(250),
      smismember: vi.fn().mockResolvedValue([0, 0]),
    });
    let refresh: Promise<unknown> | undefined;
    mocks.unstableCache.mockImplementation((loader, keys: string[]) => {
      if (!keys[1]?.includes("search-api")) return loader;
      return () => {
        refresh = loader();
        return Promise.resolve({ items: [{ id: 301 }, { id: 302 }] });
      };
    });

    const res = await GET(makeRequest("q=cosplay&include_meta=0"));
    expect(res.status).toBe(200);
    expect((await res.json()).items.map(({ id }: { id: number }) => id)).toEqual([302]);
    expect(visibility).toHaveBeenCalledWith(expect.any(String), [[301, 302]]);
    expect(refresh).toBeDefined();
    await refresh;
  });

  it("omits an exact hit whose visibility query fails without dropping safe search items", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const visibility = vi.fn().mockResolvedValue([]);
    mockSearchDb(async (sql) => {
      if (/^SELECT hidden_at/.test(sql)) throw new Error("exact visibility timeout");
      if (isExactIdLookupSql(sql)) return [makeDbRow(447)];
      if (/COUNT\(\*\) OVER/.test(sql)) return [makeDbRow(1401)];
      return [];
    }, visibility);

    const res = await GET(makeRequest("q=447"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.exact_gallery).toBeUndefined();
    expect(body.items.map(({ id }: { id: number }) => id)).toEqual([1401]);
    expect(visibility).toHaveBeenCalledWith(expect.any(String), [[1401]]);
  });

  it("ignores a late lookup rejection after the exact-gallery timeout", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let rejectLookup!: (error: Error) => void;
    const lookup = loadCachedExactGalleryByQuery({
      query: () => new Promise((_, reject) => { rejectLookup = reject; }),
    }, "447");
    await vi.advanceTimersByTimeAsync(2500);
    await expect(lookup).resolves.toBeNull();
    rejectLookup(new Error("late DB timeout"));
    await vi.advanceTimersByTimeAsync(0);
  });

  it("bounds alias and matched-tag inputs before cache key construction", async () => {
    vi.stubEnv("VITEST", "");
    vi.stubEnv("NODE_ENV", "development");
    const query = vi.fn<(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>>(
      async () => []
    );
    mockSearchDb(query);
    const q = "甲 乙 丙 丁 戊 己 庚 辛 越界词";
    const bounded = "甲 乙 丙 丁 戊 己 庚 辛";
    const res = await GET(makeRequest(new URLSearchParams({ q }).toString()));
    expect(res.status).toBe(200);
    expect((await res.json()).q).toBe(bounded);
    const sql = query.mock.calls;
    expect(sql.find(([statement]) => isAliasLookupSql(statement))?.[1])
      .toContainEqual(bounded.split(" "));
    expect(sql.some(([statement]) => /FROM\s+tags/i.test(statement))).toBe(true);
    expect(JSON.stringify(sql)).not.toContain("越界词");
    expect(JSON.stringify(mocks.unstableCache.mock.calls)).not.toContain("越界词");
  });

  it.each(["", "q=cosplay&"])("stops pagination at the search depth cap (%s)", async (prefix) => {
    mockSearchDb(async (sql) => {
      if (/COUNT\(\*\)::int AS total_count/.test(sql)) return [{ total_count: 7000 }];
      if (/LIMIT[\s\S]*OFFSET/.test(sql)) {
        return [makeDbRow(501, { total_count: 7000 }), makeDbRow(502, { total_count: 7000 })];
      }
      return [];
    });
    const res = await GET(makeRequest(`${prefix}offset=5000&limit=1`));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ offset: 5000, has_next: false });
  });
});
