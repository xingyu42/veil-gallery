import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

import { GET } from "@/app/api/tags/route";

function makeRequest(queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/tags?${queryString}`
    : "http://localhost:3000/api/tags";
  return new NextRequest(url);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/tags", () => {
  it("returns 503 with Cache-Control: no-store when Neon is not configured", async () => {
    mocks.getDb.mockReturnValue(null);

    const res = await GET(makeRequest("q=cosplay"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "TAGS_UNAVAILABLE",
      message: "标签列表暂不可用，请稍后再试",
    });
  });

  it("returns 503 with Cache-Control: no-store when database query fails", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("connection refused")),
    });

    const res = await GET(makeRequest("q=cosplay"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      error: "TAGS_UNAVAILABLE",
      message: "标签列表暂不可用，请稍后再试",
    });
  });

  it("validates sort, limit, and offset parameters and returns 400 on invalid inputs", async () => {
    const query = vi.fn().mockResolvedValue([]);
    mocks.getDb.mockReturnValue({ query });

    const badSort = await GET(makeRequest("sort=latest"));
    expect(badSort.status).toBe(400);
    expect(badSort.headers.get("Cache-Control")).toBe("no-store");

    const zeroLimit = await GET(makeRequest("limit=0"));
    expect(zeroLimit.status).toBe(400);

    const nonNumericLimit = await GET(makeRequest("limit=abc"));
    expect(nonNumericLimit.status).toBe(400);

    const negativeOffset = await GET(makeRequest("offset=-5"));
    expect(negativeOffset.status).toBe(400);

    expect(query).not.toHaveBeenCalled();
  });

  it("allows directory offsets beyond the gallery search depth cap", async () => {
    const query = vi.fn().mockResolvedValue([]);
    mocks.getDb.mockReturnValue({ query });
    const res = await GET(makeRequest("offset=8000"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ offset: 8000 });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/OFFSET/), expect.arrayContaining([8000]));
  });

  it("returns paginated tags sorted by popular or name with CDN Cache-Control", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      return [
        {
          id: 1,
          name: "Cosplay",
          normalized_name: "cosplay",
          gallery_count: 5400,
          total_count: 159277,
        },
        {
          id: 2,
          name: "丝袜",
          normalized_name: "丝袜",
          gallery_count: 4200,
          total_count: 159277,
        },
      ];
    });
    mocks.getDb.mockReturnValue({ query });

    const popularRes = await GET(makeRequest("sort=popular&limit=2&offset=0"));
    expect(popularRes.status).toBe(200);
    expect(popularRes.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );

    const body = await popularRes.json();
    expect(body).toEqual({
      items: [
        {
          id: 1,
          name: "Cosplay",
          normalized_name: "cosplay",
          gallery_count: 5400,
        },
        {
          id: 2,
          name: "丝袜",
          normalized_name: "丝袜",
          gallery_count: 4200,
        },
      ],
      total: 159277,
      limit: 2,
      offset: 0,
      has_prev: false,
      has_next: true,
      next_offset: 2,
      sort: "popular",
      q: "",
    });
    expect(executed[0]!.sql).toMatch(/ORDER\s+BY\s+gallery_count\s+DESC/i);
    expect(executed[0]!.sql).not.toMatch(/COUNT\(\*\)\s+OVER/i);
    expect(executed.some((e) => /SELECT\s+COUNT\(\*\)::int/i.test(e.sql))).toBe(true);

    executed.length = 0;
    const nameRes = await GET(makeRequest("sort=name&limit=2&offset=2"));
    expect(nameRes.status).toBe(200);
    const nameBody = await nameRes.json();
    expect(nameBody.has_prev).toBe(true);
    expect(nameBody.sort).toBe("name");
    expect(executed[0]!.sql).toMatch(/ORDER\s+BY\s+LOWER\(name\)\s+ASC/i);
  });

  it("supports server-side keyword search using pg_trgm and ILIKE ranking", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_trgm: true } }];
      }
      return [
        {
          id: 42,
          name: "星之迟迟",
          normalized_name: "星之迟迟",
          gallery_count: 88,
          total_count: 1,
        },
      ];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(
      makeRequest(`q=${encodeURIComponent("星之迟迟")}&limit=50&offset=0`)
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=1800"
    );
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.total).toBe(1);
    expect(body.q).toBe("星之迟迟");

    const tagSql = executed.find((e) => /FROM\s+tags/i.test(e.sql))!;
    expect(tagSql.sql).not.toContain("###");
    expect(tagSql.sql).toMatch(/ILIKE/i);
    expect(tagSql.sql).toMatch(/CASE\s+WHEN/i);
  });
});
