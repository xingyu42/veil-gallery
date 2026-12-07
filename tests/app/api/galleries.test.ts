import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GalleryListItem, Paginated } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  getGalleries: vi.fn(),
  resolveGalleryBoundary: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...original,
    getGalleries: mocks.getGalleries,
  };
});

vi.mock("@/lib/start-offset", () => ({
  resolveGalleryBoundary: mocks.resolveGalleryBoundary,
}));

import { GET } from "@/app/api/galleries/route";

function makeRequest(queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/galleries?${queryString}`
    : "http://localhost:3000/api/galleries";
  return new NextRequest(url);
}

function makeDbRow(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category: "Cosplay",
    image_count: 40,
    uploaded_images: 40,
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

function makeUpstreamPage(
  items: GalleryListItem[],
  offset = 80000
): Paginated<GalleryListItem> & { next_offset: number } {
  return {
    items,
    total: 100000,
    limit: 12,
    offset,
    has_prev: offset > 0,
    has_next: true,
    next_offset: offset + 12,
  };
}

function readyRedis() {
  return {
    get: vi.fn(async (key: string) => key === "gallery:hidden:ready" ? "1" : null),
    ttl: vi.fn().mockResolvedValue(300),
    smismember: vi.fn(async (_key: string, members: string[]) => members.map(() => 0)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getRedis.mockReturnValue(null);
});

describe("GET /api/galleries", () => {
  it("queries Neon index by default without touching upstream when configured and separates COUNT(*) from limit+1 paged fetch", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { lastFullSyncAt: "2026-10-05T00:00:00.000Z" } }];
      }
      if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
        return [{ total_count: 25 }];
      }
      return [
        makeDbRow(1001, { category: "XiuRen秀人网" }),
        makeDbRow(1002, { category: "Cosplay" }),
        makeDbRow(1003, { category: "Cosplay" }),
      ];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("limit=2&offset=0"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.items.map((i: GalleryListItem) => i.id)).toEqual([1001, 1002]);
    expect(body.total).toBe(25);
    expect(body.has_next).toBe(true);
    expect(body.next_offset).toBe(2);
    expect(mocks.resolveGalleryBoundary).not.toHaveBeenCalled();
    expect(mocks.getGalleries).not.toHaveBeenCalled();
    const listQueries = executed.filter(
      (q) => /FROM\s+galleries/i.test(q.sql) && !/COUNT\(\*\)/i.test(q.sql)
    );
    expect(listQueries).toHaveLength(1);
    expect(listQueries[0]!.sql).not.toMatch(/COUNT\(\*\)\s+OVER/i);
    expect(listQueries[0]!.params).toContain(3);
    expect(executed.some((q) => /SELECT\s+COUNT\(\*\)::int/i.test(q.sql))).toBe(true);

    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { lastFullSyncAt: "2026-10-05T00:00:00.000Z" } }];
        }
        if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
          return [{ total_count: 2 }];
        }
        return [makeDbRow(1001), makeDbRow(1002), makeDbRow(1003)];
      }),
    });
    const staleCountRes = await GET(makeRequest("limit=2&offset=0"));
    expect(staleCountRes.status).toBe(200);
    const staleCountBody = await staleCountRes.json();
    expect(staleCountBody.items).toHaveLength(2);
    expect(staleCountBody.total).toBe(3);
    expect(staleCountBody.has_next).toBe(true);

    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { lastFullSyncAt: "2026-10-05T00:00:00.000Z" } }];
        }
        if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
          return [{ total_count: 2 }];
        }
        return [];
      }),
    });
    const oobRes = await GET(makeRequest("limit=12&offset=999"));
    expect(oobRes.status).toBe(200);
    const oobBody = await oobRes.json();
    expect(oobBody.items).toEqual([]);
    expect(oobBody.total).toBe(2);
    expect(oobBody.has_next).toBe(false);

    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) return [];
        if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
          return [{ total_count: 0 }];
        }
        return [];
      }),
    });
    const oobCatRes = await GET(makeRequest("category=Cosplay&limit=12&offset=999"));
    expect(oobCatRes.status).toBe(503);
  });

  it("filters Neon index by exact category and aggregates categories when requested", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/GROUP\s+BY\s+category/i.test(sql)) {
        return [
          { name: "XiuRen秀人网", gallery_count: 180 },
          { name: "Cosplay", gallery_count: 64 },
        ];
      }
      return [makeDbRow(2001, { category: "Cosplay", total_count: 64 })];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(
      makeRequest("category=Cosplay&include_categories=1&limit=12&offset=0")
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].category).toBe("Cosplay");
    expect(body.categories).toEqual([
      { name: "XiuRen秀人网", gallery_count: 180 },
      { name: "Cosplay", gallery_count: 64 },
    ]);

    const listQuery = executed.find(
      (q) => /FROM\s+galleries/i.test(q.sql) && !/GROUP\s+BY/i.test(q.sql)
    );
    expect(listQuery).toBeDefined();
    expect(listQuery!.sql).toMatch(/category\s*=\s*\$/i);
    expect(listQuery!.params).toContain("Cosplay");

    const aggQuery = executed.find((q) => /GROUP\s+BY\s+category/i.test(q.sql));
    expect(aggQuery).toBeDefined();
    expect(aggQuery!.sql).toMatch(/uploaded_images\s*>\s*0/i);
    expect(aggQuery!.sql).toMatch(/cover_image_id\s+IS\s+NOT\s+NULL/i);
  });

  it("falls back to upstream direct path for unfiltered requests when Neon is unconfigured", async () => {
    mocks.getDb.mockReturnValue(null);
    mocks.getRedis.mockReturnValue(readyRedis());
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 80000,
      total: 100000,
      denseCount: 20000,
      checkedAt: Date.now(),
      source: "binary",
    });
    mocks.getGalleries.mockResolvedValue(
      makeUpstreamPage([
        {
          id: 901,
          title: "Upstream Gallery",
          series_number: null,
          category: "Cosplay",
          image_count: 30,
          uploaded_images: 30,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: {
            image_id: 9010,
            width: 800,
            height: 1200,
            orientation: "portrait",
          },
        },
      ])
    );

    const res = await GET(makeRequest("limit=12"));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items[0].id).toBe(901);
    expect(mocks.resolveGalleryBoundary).toHaveBeenCalledTimes(1);
    expect(mocks.getGalleries).toHaveBeenCalledWith(12, 80000);
  });

  it("falls back to upstream direct path for unfiltered requests when Neon query fails", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("compute quota exceeded")),
    });
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 82000,
      total: 100000,
      denseCount: 18000,
      checkedAt: Date.now(),
      source: "local",
    });
    mocks.getGalleries.mockResolvedValue(makeUpstreamPage([], 82000));

    const res = await GET(makeRequest("limit=12"));

    expect(res.status).toBe(200);
    expect(mocks.resolveGalleryBoundary).toHaveBeenCalledTimes(1);
    expect(mocks.getGalleries).toHaveBeenCalledWith(12, 82000);
  });

  it("returns 503 with friendly degraded message when category is requested and Neon is unconfigured", async () => {
    mocks.getDb.mockReturnValue(null);

    const res = await GET(makeRequest("category=Cosplay"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.error).toBe("CATEGORY_FILTER_UNAVAILABLE");
    expect(typeof body.message).toBe("string");
    expect(body.message.length).toBeGreaterThan(0);
    expect(mocks.resolveGalleryBoundary).not.toHaveBeenCalled();
    expect(mocks.getGalleries).not.toHaveBeenCalled();
  });

  it("returns 503 with friendly degraded message when category is requested and Neon query fails", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("connection timeout")),
    });

    const res = await GET(makeRequest("category=Cosplay"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.error).toBe("CATEGORY_FILTER_UNAVAILABLE");
    expect(typeof body.message).toBe("string");
    expect(mocks.resolveGalleryBoundary).not.toHaveBeenCalled();
    expect(mocks.getGalleries).not.toHaveBeenCalled();
  });

  it("resets pagination from dense-tail boundary when switching from index to upstream mid-scroll", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon outage")),
    });
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 80000,
      total: 100000,
      denseCount: 20000,
      checkedAt: Date.now(),
      source: "binary",
    });
    mocks.getGalleries.mockResolvedValue(makeUpstreamPage([], 80000));

    const res = await GET(makeRequest("limit=12&offset=12&source=index"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.resolveGalleryBoundary).toHaveBeenCalledTimes(1);
    expect(mocks.getGalleries).toHaveBeenCalledWith(12, 80000);
    const body = await res.json();
    expect(body.source).toBe("upstream");
    expect(body.reset).toBe(true);
  });

  it("resets pagination from index offset 0 when switching from upstream to index mid-scroll", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { lastFullSyncAt: "2026-10-05T00:00:00.000Z" } }];
      }
      if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
        return [{ total_count: 50 }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeDbRow(101)];
      }
      return [];
    });
    mocks.getDb.mockReturnValue({ query });

    const res = await GET(makeRequest("limit=12&offset=80012&source=upstream"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.json();
    expect(body.source).toBe("index");
    expect(body.reset).toBe(true);
    expect(body.offset).toBe(0);
    expect(body.next_offset).toBe(1);

    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { lastFullSyncAt: "2026-10-05T00:00:00.000Z" } }];
        }
        if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total_count/i.test(sql)) {
          return [{ total_count: 50 }];
        }
        return [];
      }),
    });
    const staleEmptyRes = await GET(makeRequest("limit=12&offset=48"));
    expect(staleEmptyRes.status).toBe(200);
    const staleEmptyBody = await staleEmptyRes.json();
    expect(staleEmptyBody.items).toEqual([]);
    expect(staleEmptyBody.total).toBe(50);
    expect(staleEmptyBody.has_next).toBe(false);
  });

  it("falls back to upstream for unfiltered requests even if an orphan gallery exists before initial baseline sync", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/FROM\s+sync_state/i.test(sql)) return [];
        if (/FROM\s+galleries/i.test(sql)) {
          return [makeDbRow(9999, { total_count: 1 })];
        }
        return [];
      }),
    });
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 80000,
      total: 100000,
      denseCount: 20000,
      checkedAt: Date.now(),
      source: "binary",
    });
    mocks.getGalleries.mockResolvedValue(
      makeUpstreamPage([
        {
          id: 950,
          title: "Upstream Fallback Before Baseline",
          series_number: null,
          category: "Cosplay",
          image_count: 20,
          uploaded_images: 20,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: {
            image_id: 9500,
            width: 800,
            height: 1200,
            orientation: "portrait",
          },
        },
      ])
    );

    const res = await GET(makeRequest("limit=12"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("upstream");
    expect(body.items[0].id).toBe(950);
    expect(mocks.getGalleries).toHaveBeenCalledWith(12, 80000);
  });

  it("degrades gracefully when getDb() throws synchronously on malformed connection URL", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getDb.mockImplementation(() => {
      throw new Error("Invalid DATABASE_URL");
    });
    mocks.getRedis.mockReturnValue(readyRedis());
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 80000,
      total: 100000,
      denseCount: 20000,
      checkedAt: Date.now(),
      source: "binary",
    });
    mocks.getGalleries.mockResolvedValue(
      makeUpstreamPage([
        {
          id: 951,
          title: "Upstream On Init Throw",
          series_number: null,
          category: "Cosplay",
          image_count: 10,
          uploaded_images: 10,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: {
            image_id: 9510,
            width: 800,
            height: 1200,
            orientation: "portrait",
          },
        },
      ])
    );

    const unfilteredRes = await GET(makeRequest("limit=12"));
    expect(unfilteredRes.status).toBe(200);
    expect((await unfilteredRes.json()).source).toBe("upstream");

    const categoryRes = await GET(makeRequest("category=Cosplay"));
    expect(categoryRes.status).toBe(503);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("filters hidden galleries in upstream fallback via Redis and fails closed with 503 no-store when all configured stores fail", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon outage")),
    });
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 80000,
      total: 100000,
      denseCount: 20000,
      checkedAt: Date.now(),
      source: "binary",
    });
    const upstreamItems: GalleryListItem[] = [
      {
        id: 951,
        title: "Visible Upstream",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        uploaded_images: 10,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: null,
      },
      {
        id: 952,
        title: "Hidden Upstream",
        series_number: null,
        category: "Cosplay",
        image_count: 10,
        uploaded_images: 10,
        status: "ready",
        updated_at: "2026-10-05T00:00:00.000Z",
        cover: null,
      },
    ];
    mocks.getGalleries.mockResolvedValue(makeUpstreamPage(upstreamItems));

    mocks.getRedis.mockReturnValue(null);
    const failClosedRes = await GET(makeRequest("limit=12"));
    expect(failClosedRes.status).toBe(503);
    expect(failClosedRes.headers.get("Cache-Control")).toBe("no-store");

    mocks.getRedis.mockReturnValue({
      ...readyRedis(),
      mget: vi.fn().mockResolvedValue(["visible", "hidden"]),
    });
    const filteredRes = await GET(makeRequest("limit=12"));
    expect(filteredRes.status).toBe(200);
    const filteredBody = await filteredRes.json();
    expect(filteredBody.source).toBe("upstream");
    expect(filteredBody.items.map((item: GalleryListItem) => item.id)).toEqual([
      951,
    ]);
    warnSpy.mockRestore();
  });

  it("passes directory offsets beyond 5000 to Neon without changing the cursor", async () => {
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) return [{ value: { lastFullSyncAt: "ready" } }];
      if (/COUNT\(\*\)/.test(sql)) return [{ total_count: 12000 }];
      return [makeDbRow(8001), makeDbRow(8002)];
    });
    mocks.getDb.mockReturnValue({ query });
    const res = await GET(makeRequest("source=index&limit=1&offset=8000"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ offset: 8000, next_offset: 8001, has_next: true });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/OFFSET/), [2, 8000]);
  });

  it("allows upstream browsing when neither Neon nor Redis is configured, and fails closed when getDb throws", async () => {
    mocks.getDb.mockReturnValue(null);
    mocks.getRedis.mockReturnValue(null);
    mocks.resolveGalleryBoundary.mockResolvedValue({
      status: "ready",
      offset: 0,
      total: 1,
      denseCount: 1,
      checkedAt: Date.now(),
      source: "binary",
    });
    mocks.getGalleries.mockResolvedValue(
      makeUpstreamPage([
        {
          id: 961,
          title: "Unconfigured Store Upstream",
          series_number: null,
          category: "Cosplay",
          image_count: 10,
          uploaded_images: 10,
          status: "ready",
          updated_at: "2026-10-05T00:00:00.000Z",
          cover: null,
        },
      ])
    );

    const openRes = await GET(makeRequest("limit=12"));
    expect(openRes.status).toBe(200);
    expect(await openRes.json()).toMatchObject({
      source: "upstream",
      items: [{ id: 961 }],
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getDb.mockImplementation(() => {
      throw new Error("neon init failure");
    });
    const closedRes = await GET(makeRequest("limit=12"));
    expect(closedRes.status).toBe(503);
    expect(await closedRes.json()).toMatchObject({
      error: "GALLERY_VISIBILITY_UNAVAILABLE",
    });
    warnSpy.mockRestore();
  });
});
