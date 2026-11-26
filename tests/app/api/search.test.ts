import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

import { GET } from "@/app/api/search/route";

function makeRequest(queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/search?${queryString}`
    : "http://localhost:3000/api/search";
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
});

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

describe("GET /api/search", () => {
  it("returns 503 with Cache-Control: no-store when Neon is not configured", async () => {
    mocks.getDb.mockReturnValue(null);

    const res = await GET(makeRequest("q=coser"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "SEARCH_UNAVAILABLE",
      message: "搜索索引暂不可用，请稍后再试",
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
      message: "搜索索引暂不可用，请稍后再试",
    });
  });

  it("validates sort, limit, and offset query parameters and returns 400 on invalid inputs", async () => {
    const query = vi.fn().mockResolvedValue([]);
    mocks.getDb.mockReturnValue({ query });

    const invalidSort = await GET(makeRequest("q=test&sort=random"));
    expect(invalidSort.status).toBe(400);
    expect(invalidSort.headers.get("Cache-Control")).toBe("no-store");

    const invalidLimit = await GET(makeRequest("q=test&limit=0"));
    expect(invalidLimit.status).toBe(400);

    const nonNumericLimit = await GET(makeRequest("q=test&limit=abc"));
    expect(nonNumericLimit.status).toBe(400);

    const negativeOffset = await GET(makeRequest("q=test&offset=-1"));
    expect(negativeOffset.status).toBe(400);

    expect(query).not.toHaveBeenCalled();
  });

  it("returns paginated GalleryListItem rows with CDN Cache-Control and pg_search phrase/AND ranking", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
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
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(
      makeRequest(
        `q=${encodeURIComponent("XingYan星颜社")}&sort=relevance&limit=2&offset=0`
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );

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
    expect(searchSql!.sql).toContain("###");
    expect(searchSql!.sql).toContain("&&&");
    expect(searchSql!.sql).toContain("pdb.score(id)");
    expect(searchSql!.params).toContain("xingyan 星颜社");
  });

  it("supports latest and images sort modes when browsing or searching", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      return [makeDbRow(101, { total_count: 1 })];
    });
    mocks.getDb.mockReturnValue({ query });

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
        return [{ value: { pg_search: true, pg_trgm: true } }];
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
    mocks.getDb.mockReturnValue({ query });

    // Pure category browse without q
    const categoryOnlyRes = await GET(makeRequest("category=Cosplay&limit=12&offset=0"));
    expect(categoryOnlyRes.status).toBe(200);
    const categoryOnlyBody = await categoryOnlyRes.json();
    expect(categoryOnlyBody.category).toBe("Cosplay");
    expect(categoryOnlyBody.matched_categories).toBeUndefined();
    const categoryOnlySql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(categoryOnlySql.sql).toMatch(/category\s*=\s*\$1/i);
    expect(categoryOnlySql.params).toEqual(["Cosplay", 12, 0]);

    // Combined q + category with matched_categories capped at 6 (exact match ranked first)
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

  it("triggers fuzzy / pg_trgm fallback when primary pg_search returns too few hits", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let galleryCalls = 0;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        galleryCalls += 1;
        if (galleryCalls === 1) {
          // Primary returns only 1 match (< 5 threshold)
          return [makeDbRow(501, { title: "Xingy Match", total_count: 1 })];
        }
        // Fallback returns 2 fuzzy/trgm matches
        return [
          makeDbRow(502, { title: "XingYan Studio", total_count: 2 }),
          makeDbRow(503, { title: "XingYan Vol.12", total_count: 2 }),
        ];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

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
    expect(galleryQueries[1]!.sql).toMatch(/pdb\.fuzzy|similarity/i);
  });

  it("falls back gracefully to pg_trgm / ILIKE when pg_search is unavailable", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let galleryCalls = 0;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: false, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        galleryCalls += 1;
        if (galleryCalls === 1) {
          return [makeDbRow(601, { title: "Fallback Match", total_count: 1 })];
        }
        return [];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("q=Fallback&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([601]);

    const galleryQueries = executed.filter(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    );
    expect(galleryQueries.some((q) => q.sql.includes("###"))).toBe(false);
    expect(galleryQueries[0]!.sql).toMatch(/ILIKE|similarity/i);
  });

  it("returns up to 12 matched_tags when q is non-empty and skips tag query when q is empty", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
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
    mocks.getDb.mockReturnValue({ query });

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

  it("supports tag-only browsing without q using Hybrid Tag Filter (tags @> ARRAY OR title/category phrase match)", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [
          makeDbRow(801, {
            title: "Unenriched 丝袜 Gallery (40P)",
            total_count: 1,
          }),
        ];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(
      makeRequest(`tag=${encodeURIComponent("丝袜")}&limit=12&offset=0`)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );

    const body = await res.json();
    expect(body.tags).toEqual(["丝袜"]);
    expect(body.q).toBe("");
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([801]);
    expect(body.matched_tags).toEqual([]);

    const gallerySql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(gallerySql.sql).toMatch(/tags\s*@>\s*ARRAY\[\$\d+\]::text\[\]/i);
    expect(gallerySql.sql).toMatch(/search_title\s*###\s*\$\d+/i);
    expect(gallerySql.sql).toMatch(/category\s*###\s*\$\d+/i);
    expect(gallerySql.params).toContain("丝袜");
  });

  it("intersects multiple tag filters with AND alongside q and category, and falls back to ILIKE when pg_search is unavailable", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let pgSearchEnabled = true;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: pgSearchEnabled, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) {
        return [{ name: "Cosplay", gallery_count: 50 }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(901, { title: "优香 丝袜 Cosplay", total_count: 6 })];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    // Multi-tag with duplicate tag + q + category (pg_search enabled)
    const res = await GET(
      makeRequest(
        `q=${encodeURIComponent("优香")}&category=Cosplay&tag=${encodeURIComponent("丝袜")}&tag=${encodeURIComponent("Cosplay")}&tag=${encodeURIComponent(" 丝袜 ")}`
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tags).toEqual(["丝袜", "Cosplay"]);
    expect(body.category).toBe("Cosplay");
    expect(body.q).toBe("优香");

    const pgSearchSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    const arrayMatches = pgSearchSql.sql.match(/tags\s*@>\s*ARRAY\[\$\d+\]::text\[\]/gi) ?? [];
    expect(arrayMatches).toHaveLength(2);
    expect(pgSearchSql.sql).toMatch(/AND\s+\(?category\s*=\s*\$\d+/i);
    expect(pgSearchSql.params).toContain("丝袜");
    expect(pgSearchSql.params).toContain("Cosplay");
    expect(pgSearchSql.params).toContain("cosplay");

    // Tag-only browsing when pg_search is unavailable (falls back to ILIKE phrase match)
    executed.length = 0;
    pgSearchEnabled = false;
    const fallbackRes = await GET(
      makeRequest(
        `tag=${encodeURIComponent("开裆丝袜")}&tag=${encodeURIComponent("Cosplay")}`
      )
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(fallbackSql.sql).not.toContain("###");
    const fallbackArrayMatches =
      fallbackSql.sql.match(/tags\s*@>\s*ARRAY\[\$\d+\]::text\[\]/gi) ?? [];
    expect(fallbackArrayMatches).toHaveLength(2);
    // CJK tag uses unpadded ILIKE so contiguous CJK titles (e.g. 开裆丝袜ol) match;
    // pure ASCII/Latin tag uses space-padded ILIKE to respect word boundaries.
    expect(fallbackSql.sql).toMatch(/\bsearch_title\s+ILIKE\s+\$\d+\s+ESCAPE/i);
    expect(fallbackSql.sql).toMatch(
      /\(' '\s*\|\|\s*search_title\s*\|\|\s*' '\)\s+ILIKE\s+\$\d+\s+ESCAPE/i
    );
    expect(fallbackSql.sql).toMatch(
      /REGEXP_REPLACE\([\s\S]*NORMALIZE\(LOWER\(COALESCE\(category,\s*''\)\),\s*NFKC\)/i
    );
    expect(fallbackSql.params).toContain("%开裆丝袜%");
    expect(fallbackSql.params).not.toContain("% 开裆丝袜 %");
    expect(fallbackSql.params).toContain("% cosplay %");

    executed.length = 0;
    const playFallbackRes = await GET(makeRequest("tag=play"));
    expect(playFallbackRes.status).toBe(200);
    const playFallbackSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(playFallbackSql.params).toContain("% play %");

    executed.length = 0;
    const mixedBrandFallbackRes = await GET(
      makeRequest(`tag=${encodeURIComponent("XingYan星颜社")}`)
    );
    expect(mixedBrandFallbackRes.status).toBe(200);
    const mixedBrandSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!;
    expect(mixedBrandSql.sql).toMatch(/\\u3040-\\u30ff/i);
    expect(mixedBrandSql.params).toContain("%xingyan 星颜社%");
  });

  it("applies full tiered field boost weights: model_name_cn / model_name > title phrase > title tokens > tags > category", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let pgSearchEnabled = true;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: pgSearchEnabled, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1001, { total_count: 6 })];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("q=hoshilily%20cosplay&limit=12&offset=0"));
    expect(res.status).toBe(200);
    const pgSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!.sql;

    const extractBoost = (pattern: RegExp): number => {
      const m = pgSql.match(pattern);
      expect(m).not.toBeNull();
      return Number(m![1]);
    };

    const modelCnPhrase = extractBoost(/model_name_cn\s+###\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const modelCnAnd = extractBoost(/model_name_cn\s+&&&\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const modelPhrase = extractBoost(/model_name\s+###\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const modelAnd = extractBoost(/model_name\s+&&&\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const titlePhrase = extractBoost(/search_title\s+###\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const titleAnd = extractBoost(/search_title\s+&&&\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const tagsPhrase = extractBoost(/search_tags\s+###\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const tagsAnd = extractBoost(/search_tags\s+&&&\s+\$1::pdb\.boost\(([\d.]+)\)/);
    const catPhrase = extractBoost(/category\s+###\s+\$1::pdb\.boost\(([\d.]+)\)/);
    expect(pgSql).not.toMatch(/\)::pdb\.boost\(/);

    expect(modelCnPhrase).toBeGreaterThan(titlePhrase);
    expect(modelCnAnd).toBeGreaterThan(titlePhrase);
    expect(modelPhrase).toBeGreaterThan(titlePhrase);
    expect(modelAnd).toBeGreaterThan(titlePhrase);
    expect(titlePhrase).toBeGreaterThan(titleAnd);
    expect(titleAnd).toBeGreaterThan(tagsPhrase);
    expect(tagsPhrase).toBeGreaterThanOrEqual(tagsAnd);
    expect(tagsAnd).toBeGreaterThan(catPhrase);
    // Multi-word query also emits cross-field AND clauses across search_title/category/tags/model
    expect(pgSql).toMatch(/search_title\s+&&&\s+\$\d+::pdb\.boost\(0\.8\)/);
    expect(pgSql).toMatch(/category\s+&&&\s+\$\d+::pdb\.boost\(0\.4\)/);
    expect(executed[executed.length - 1]!.params).toContain("hoshilily");
    expect(executed[executed.length - 1]!.params).toContain("cosplay");

    // Fallback mode also ranks model_name_cn / model_name > search_title > search_tags > category
    executed.length = 0;
    pgSearchEnabled = false;
    const fallbackRes = await GET(
      makeRequest("q=hoshilily%20cosplay&limit=12&offset=0")
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && !isCategoryAggSql(e.sql) && !isAliasLookupSql(e.sql)
    )!.sql;
    expect(fallbackSql).toMatch(/ORDER\s+BY[\s\S]*model_name_cn[\s\S]*search_title[\s\S]*search_tags[\s\S]*category/i);
  });

  it("expands Chinese model queries via Model Alias Expansion through GET /api/search with direct hits ranked before alias hits", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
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
        !/pdb\.fuzzy/i.test(sql)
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
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(
      makeRequest(`q=${encodeURIComponent("李丽莎")}&limit=12&offset=0`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([1101, 1102]);
    expect(body.total).toBe(5);
  });

  it("does not mask unrelated SQL syntax errors in pg_search mode, while falling back on missing pg_search schema/extension/index", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // Unrelated SQL syntax error (even if error message echoes "pdb.boost") must NOT trigger fallback
    const syntaxErrQuery = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/###/.test(sql)) {
        throw new Error('syntax error at or near "::pdb.boost"');
      }
      return [makeDbRow(1201, { total_count: 1 })];
    });
    mocks.getDb.mockReturnValue({ query: syntaxErrQuery });

    const syntaxRes = await GET(makeRequest("q=hoshilily&limit=12&offset=0"));
    expect(syntaxRes.status).toBe(503);
    expect(warnSpy).not.toHaveBeenCalled();

    // Missing pdb schema error SHOULD trigger fallback cleanly
    const schemaErrQuery = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/###/.test(sql)) {
        throw new Error('schema "pdb" does not exist');
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1202, { total_count: 6 })];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query: schemaErrQuery });

    const fallbackRes = await GET(makeRequest("q=hoshilily&limit=12&offset=0"));
    expect(fallbackRes.status).toBe(200);
    const fallbackBody = await fallbackRes.json();
    expect(fallbackBody.items.map((i: { id: number }) => i.id)).toEqual([1202]);
    expect(warnSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("matches tags NFKC case-insensitively, skips redundant tag/category metadata on pagination, and redacts credentials in error logs", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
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
    mocks.getDb.mockReturnValue({ query });

    // Page 1 (offset=0) verifies NFKC lower tag clause & metadata queries
    const page1Res = await GET(
      makeRequest(`q=${encodeURIComponent("丝袜")}&tag=${encodeURIComponent("ＣｏｓＰｌａｙ")}&limit=12&offset=0`)
    );
    expect(page1Res.status).toBe(200);
    expect(
      executed.some((e) =>
        /LOWER\(NORMALIZE\(BTRIM\(_t\),\s*NFKC\)\)/i.test(e.sql) &&
        e.params.includes("cosplay")
      )
    ).toBe(true);
    expect(executed.some((e) => /FROM\s+tags/i.test(e.sql))).toBe(true);
    expect(executed.some((e) => isCategoryAggSql(e.sql))).toBe(true);

    // Page 2 (offset=12, include_meta=0) skips both searchMatchedTags and matchSearchCategories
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

    // Credential leakage redaction in route error logging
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

  it("keeps numeric series numbers exact in low-hit fuzzy fallback for pure numeric and mixed queries", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    let pgSearchEnabled = true;
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: pgSearchEnabled, pg_trgm: true } }];
      }
      if (isCategoryAggSql(sql)) return [];
      if (/FROM\s+tags/i.test(sql)) return [];
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(1401, { total_count: 1 })];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const galleryQueries = () =>
      executed.filter(
        (e) =>
          /FROM\s+galleries/i.test(e.sql) &&
          !isCategoryAggSql(e.sql) &&
          !isAliasLookupSql(e.sql)
      );

    // 1. Pure numeric query `447` (< 5 hits) must NOT issue pdb.fuzzy(1) / pg_trgm fuzzy queries
    await GET(makeRequest("q=447&sort=latest&limit=12&offset=0"));
    expect(galleryQueries().some((e) => /pdb\.fuzzy|%/.test(e.sql))).toBe(false);

    executed.length = 0;
    await GET(makeRequest("q=447&sort=relevance&limit=12&offset=0"));
    expect(galleryQueries().some((e) => /pdb\.fuzzy|%/.test(e.sql))).toBe(false);

    // 2. Mixed query `Vol.447` (< 5 hits) widens only `vol` to fuzzy while requiring exact `447`
    executed.length = 0;
    await GET(makeRequest("q=Vol.447&sort=latest&limit=12&offset=0"));
    const pgLatestFuzzy = galleryQueries().find((e) => /pdb\.fuzzy\(1\)/i.test(e.sql));
    expect(pgLatestFuzzy).toBeDefined();
    expect(pgLatestFuzzy!.params).toContain("vol");
    expect(pgLatestFuzzy!.params).toContain("447");
    expect(pgLatestFuzzy!.sql).toMatch(/series_number\s+###/i);
    expect(pgLatestFuzzy!.sql).toMatch(
      /\(\s*search_title\s+&&&\s+\$\d+\s+OR\s+search_tags\s+&&&\s+\$\d+\s+OR\s+series_number\s+&&&\s+\$\d+\s*\)/i
    );

    // 3. Fallback pg_trgm mode:
    // - numeric token in primary query (447 / Vol.447) uses word-boundary `% 447 %` instead of substring `%447%` and checks series_number
    // - alias expansion ("李丽莎" -> "Li Li Sha") matches whole phrase `% li li sha %` instead of split `%li%`
    pgSearchEnabled = false;
    executed.length = 0;
    await GET(makeRequest("q=447&sort=latest&limit=12&offset=0"));
    const trgmNumPrimary = galleryQueries()[0]!;
    expect(trgmNumPrimary.sql).toMatch(/series_number\s+IS\s+NOT\s+NULL/i);
    expect(trgmNumPrimary.params).toContain("% 447 %");
    expect(trgmNumPrimary.params).not.toContain("%447%");
    expect(executed.some((e) => /word_similarity|search_title\s+%/i.test(e.sql))).toBe(false);

    executed.length = 0;
    await GET(makeRequest("q=Vol.447&sort=relevance&limit=12&offset=0"));
    const trgmFuzzy = galleryQueries().find((e) => /word_similarity/i.test(e.sql));
    expect(trgmFuzzy).toBeDefined();
    expect(trgmFuzzy!.params).toContain("vol");
    expect(trgmFuzzy!.params).toContain("% 447 %");
    expect(trgmFuzzy!.params).not.toContain("%447%");

    executed.length = 0;
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        executed.push({ sql, params });
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { pg_search: false, pg_trgm: true } }];
        }
        if (isAliasLookupSql(sql)) {
          return [{ model_name: "Li Li Sha", alias_count: 2 }];
        }
        if (/FROM\s+galleries/i.test(sql) && !isCategoryAggSql(sql)) {
          return [makeDbRow(1402, { total_count: 6 })];
        }
        return [];
      }),
    });
    await GET(makeRequest(`q=${encodeURIComponent("李丽莎")}&sort=latest&limit=12&offset=0`));
    const trgmAliasSql = galleryQueries()[0]!;
    expect(trgmAliasSql.params).toContain("% li li sha %");
    expect(trgmAliasSql.params).not.toContain("%li%");
  });
});
