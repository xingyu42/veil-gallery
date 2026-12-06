import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

import { GET, runtime } from "@/app/api/gallery/[id]/related/route";

const ORIG_FETCH = globalThis.fetch;

function makeRequest(id: string, queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/gallery/${id}/related?${queryString}`
    : `http://localhost:3000/api/gallery/${id}/related`;
  return new NextRequest(url);
}

function makeDbRow(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category: "XingYan星颜社",
    image_count: 60,
    uploaded_images: 60,
    status: "ready",
    updated_at: "2026-10-05T00:00:00.000Z",
    cover_image_id: id * 10,
    cover_width: 800,
    cover_height: 1200,
    cover_orientation: "portrait",
    cover_file_name: null,
    ...overrides,
  };
}

function assertContiguousSqlParams(sql: string, params: unknown[]) {
  const refs = new Set<number>();
  for (const m of sql.matchAll(/\$(\d+)/g)) {
    refs.add(Number(m[1]));
  }
  for (let i = 1; i <= params.length; i += 1) {
    expect(refs.has(i), `Unused $${i} in SQL: ${sql}`).toBe(true);
  }
  expect(refs.size).toBe(params.length);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRedis.mockReturnValue(null);
  globalThis.fetch = vi.fn(() => {
    throw new Error("UPSTREAM_FETCH_FORBIDDEN");
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
});

describe("GET /api/gallery/[id]/related", () => {
  it("declares nodejs runtime, validates id/limit, and returns 404 for hidden target galleries with zero upstream calls", async () => {
    expect(runtime).toBe("nodejs");

    const invalidId = await GET(makeRequest("not-a-number"), {
      params: Promise.resolve({ id: "not-a-number" }),
    });
    expect(invalidId.status).toBe(404);
    expect(invalidId.headers.get("Cache-Control")).toBe("no-store");

    const invalidLimit = await GET(makeRequest("447", "limit=0"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(invalidLimit.status).toBe(400);
    expect(invalidLimit.headers.get("Cache-Control")).toBe("no-store");

    mocks.getRedis.mockReturnValue({
      get: vi.fn().mockResolvedValue("hidden"),
    });
    const hiddenRes = await GET(makeRequest("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(hiddenRes.status).toBe(404);
    expect(hiddenRes.headers.get("Cache-Control")).toBe("no-store");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("gracefully returns an empty degraded response when Neon is unavailable or errors, with zero upstream calls", async () => {
    mocks.getDb.mockReturnValue(null);

    const noDbRes = await GET(makeRequest("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(noDbRes.status).toBe(200);
    expect(noDbRes.headers.get("Cache-Control")).toBe("no-store");
    await expect(noDbRes.json()).resolves.toEqual({
      items: [],
      matched_model: null,
      same_model_count: 0,
      degraded: true,
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(
        new Error("fetch failed for postgresql://user:secret@host/db")
      ),
    });
    const errRes = await GET(makeRequest("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(errRes.status).toBe(200);
    expect(errRes.headers.get("Cache-Control")).toBe("no-store");
    await expect(errRes.json()).resolves.toEqual({
      items: [],
      matched_model: null,
      same_model_count: 0,
      degraded: true,
    });
    expect(warnSpy.mock.calls.flat().join(" ")).not.toContain("secret");
    warnSpy.mockRestore();

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("returns an empty list with standard CDN Cache-Control when the gallery is not yet in the local index", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([]),
    });

    const res = await GET(makeRequest("99999"), {
      params: Promise.resolve({ id: "99999" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );
    await expect(res.json()).resolves.toEqual({
      items: [],
      matched_model: null,
      same_model_count: 0,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("prioritizes same-model recall with Model Alias Expansion (Chinese -> Latin) and backfills with shared tags & category", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      assertContiguousSqlParams(sql, params);
      executed.push({ sql, params });

      if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [{ hidden_at: null }];
      }
      if (/SELECT\s+id,\s*title,[\s\S]*hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [
          {
            id: 447,
            title: "XingYan星颜社 Vol.447 李丽莎 (70P)",
            series_number: "Vol.447",
            category: "XingYan星颜社",
            model_name: null,
            model_name_cn: "李丽莎",
            tags: ["XingYan星颜社 Vol.447 李丽莎 (70P)", "丝袜", "旗袍"],
            hidden_at: null,
          },
        ];
      }
      if (/GROUP\s+BY\s+model_name\b/i.test(sql)) {
        return [{ model_name: "Li Li Sha", sample_cn: "李丽莎", alias_count: 4 }];
      }
      if (/AND\s+id\s*<>\s*\$1/i.test(sql)) {
        return [
          makeDbRow(501, { title: "XingYan星颜社 Vol.450 李丽莎 (65P)" }),
          makeDbRow(502, { title: "YiTuYu Vol.12 Li Li Sha (58P)", category: "YiTuYu" }),
        ];
      }
      if (/NOT\s*\(id\s*=\s*ANY\(\$1::int\[\]\)\)/i.test(sql)) {
        return [
          makeDbRow(601, { title: "XingYan星颜社 Vol.500 旗袍特辑 (50P)" }),
          makeDbRow(602, { title: "XingYan星颜社 Vol.501 丝袜写真 (48P)" }),
        ];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );

    const body = await res.json();
    expect(body.matched_model).toBe("李丽莎");
    expect(body.same_model_count).toBe(2);
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([
      501, 502, 601, 602,
    ]);

    const sameModelQuery = executed.find((e) => /AND\s+id\s*<>\s*\$1/i.test(e.sql))!;
    expect(sameModelQuery.sql).toMatch(/hidden_at\s+IS\s+NULL/i);
    expect(sameModelQuery.params).toContain("%李丽莎%");
    expect(sameModelQuery.params).toContain("% li li sha %");

    const backfillQuery = executed.find((e) =>
      /NOT\s*\(id\s*=\s*ANY\(\$1::int\[\]\)\)/i.test(e.sql)
    )!;
    expect(backfillQuery.sql).toMatch(/hidden_at\s+IS\s+NULL/i);
    expect(backfillQuery.sql).toMatch(/tags\s*&&/i);
    expect(backfillQuery.params[0]).toEqual([447, 501, 502]);
    // Redundant title-echo tag must be stripped before tag overlap query
    expect(backfillQuery.params[1]).toEqual(["丝袜", "旗袍"]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("supports reverse alias expansion (Latin -> Chinese) and title-parsed model fallback on un-enriched galleries", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      assertContiguousSqlParams(sql, params);
      executed.push({ sql, params });

      if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [{ hidden_at: null }];
      }
      if (/SELECT\s+id,\s*title,[\s\S]*hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [
          {
            id: 808,
            title: "IESS异思趣向 SXJ No.2041 Mei Ko (88P)",
            series_number: "SXJ No.2041",
            category: "IESS异思趣向",
            model_name: null,
            model_name_cn: null,
            tags: [],
            hidden_at: null,
          },
        ];
      }
      if (/GROUP\s+BY\s+model_name_cn/i.test(sql)) {
        return [{ model_name_cn: "美子", alias_count: 2 }];
      }
      if (/AND\s+id\s*<>\s*\$1/i.test(sql)) {
        return [makeDbRow(809, { title: "IESS异思趣向 Vol.2042 美子 (60P)" })];
      }
      if (/NOT\s*\(id\s*=\s*ANY\(\$1::int\[\]\)\)/i.test(sql)) {
        return [makeDbRow(810, { title: "IESS异思趣向 Vol.2043 其他模特 (55P)" })];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("808"), {
      params: Promise.resolve({ id: "808" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.matched_model).toBe("Mei Ko");
    expect(body.same_model_count).toBe(1);
    expect(body.items.map((item: { id: number }) => item.id)).toEqual([809, 810]);

    const sameModelQuery = executed.find((e) => /AND\s+id\s*<>\s*\$1/i.test(e.sql))!;
    expect(sameModelQuery.params).toContain("% mei ko %");
    expect(sameModelQuery.params).toContain("%美子%");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("strips freshly hidden galleries via Redis visibility cache, deduplicates, and caps results at 16", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [{ hidden_at: null }];
      }
      if (/SELECT\s+id,\s*title,[\s\S]*hidden_at\s+FROM\s+galleries/i.test(sql)) {
        return [
          {
            id: 447,
            title: "YiTuYu艺图语 Vol.8077 小杜同学 (30P)",
            series_number: "Vol.8077",
            category: "YiTuYu艺图语",
            model_name: null,
            model_name_cn: "小杜同学",
            tags: ["街拍"],
            hidden_at: null,
          },
        ];
      }
      if (/GROUP\s+BY\s+model_name\b/i.test(sql)) {
        return [];
      }
      if (/AND\s+id\s*<>\s*\$1/i.test(sql)) {
        return [
          makeDbRow(447), // self should always be excluded
          makeDbRow(1001),
          makeDbRow(1002), // will be marked hidden in Redis
          makeDbRow(1001), // duplicate should be collapsed
        ];
      }
      if (/NOT\s*\(id\s*=\s*ANY\(\$1::int\[\]\)\)/i.test(sql)) {
        return Array.from({ length: 18 }, (_, i) => makeDbRow(2001 + i));
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });
    mocks.getRedis.mockReturnValue({
      get: vi.fn().mockResolvedValue("visible"),
      mget: vi.fn(async (...keys: string[]) =>
        keys.map((k) =>
          k === "gallery:vis:1002" || k === "gallery:vis:2002"
            ? "hidden"
            : "visible"
        )
      ),
    });

    const res = await GET(makeRequest("447", "limit=24"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );

    const body = await res.json();
    const ids = body.items.map((item: { id: number }) => item.id);
    expect(ids).toHaveLength(16);
    expect(ids).not.toContain(447);
    expect(ids).not.toContain(1002);
    expect(ids).not.toContain(2002);
    expect(ids[0]).toBe(1001);
    expect(new Set(ids).size).toBe(16);
    expect(body.same_model_count).toBe(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
