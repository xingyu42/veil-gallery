import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  after: vi.fn(),
  getGallery: vi.fn(),
  upsertGalleryEnrichmentFromDetail: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return { ...original, after: mocks.after };
});

vi.mock("@/lib/api", () => ({
  getGallery: mocks.getGallery,
}));

vi.mock("@/lib/search-enrichment", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/search-enrichment")>();
  return {
    ...original,
    upsertGalleryEnrichmentFromDetail: mocks.upsertGalleryEnrichmentFromDetail,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

import { GET, runtime } from "@/app/api/me/bookmarks/route";

const MEMBER_USER = {
  id: 14,
  username: "Mina_14",
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/me/bookmarks", () => {
  it("runs on nodejs runtime and returns 401 with private no-store for unauthenticated Visitors", async () => {
    expect(runtime).toBe("nodejs");
    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });

    const res = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks")
    );

    expect(res.status).toBe(401);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("validates pagination params and clamps limit between 1 and 48", async () => {
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-14",
      refreshedCookieValue: null,
    });

    const badLimit = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks?limit=abc")
    );
    expect(badLimit.status).toBe(400);
    expect(badLimit.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getDb).not.toHaveBeenCalled();

    const zeroLimit = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks?limit=0")
    );
    expect(zeroLimit.status).toBe(400);

    const negativeOffset = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks?offset=-5")
    );
    expect(negativeOffset.status).toBe(400);

    const hugeOffset = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks?offset=100001")
    );
    expect(hugeOffset.status).toBe(400);
    await expect(hugeOffset.json()).resolves.toEqual({
      error: "无效的分页参数",
    });

    const overflowOffset = await GET(
      new NextRequest(
        "http://localhost:3000/api/me/bookmarks?offset=999999999999999999999"
      )
    );
    expect(overflowOffset.status).toBe(400);
  });

  it("returns paginated bookmarks ordered by created_at DESC with placeholder fallback for unsynced galleries", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (sql.includes("COUNT(")) {
          return [{ total: 35 }];
        }
        return [
          {
            gallery_id: 447,
            id: 447,
            title: "[XingYan] Vol.447 Model",
            series_number: "Vol.447",
            category: "XingYan",
            image_count: 70,
            uploaded_images: 70,
            status: "ready",
            updated_at: new Date("2026-10-10T12:00:00.000Z"),
            cover_image_id: 9001,
            cover_width: 1200,
            cover_height: 1800,
            cover_orientation: "portrait",
            cover_file_name: "001.jpg",
          },
          {
            gallery_id: 999,
            id: null,
            title: null,
            cover_image_id: null,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-14",
      refreshedCookieValue: "renewed-14",
    });

    const res = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks?limit=99&offset=10")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-14");

    const listQuery = queries.find((q) => q.sql.includes("LEFT JOIN galleries") && /LIMIT/i.test(q.sql));
    expect(listQuery).toBeDefined();
    expect(listQuery!.sql).toMatch(/ORDER BY b\.created_at DESC,\s*b\.gallery_id DESC/i);
    expect(listQuery!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);
    expect(listQuery!.params).toEqual([14, 48, 10]);

    const countQuery = queries.find((q) => /COUNT\(\*\)/i.test(q.sql));
    expect(countQuery).toBeDefined();
    expect(countQuery!.sql).toMatch(/LEFT\s+JOIN\s+galleries\s+g\s+ON\s+g\.id\s*=\s*b\.gallery_id/i);
    expect(countQuery!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 447,
          title: "[XingYan] Vol.447 Model",
          series_number: "Vol.447",
          category: "XingYan",
          image_count: 70,
          uploaded_images: 70,
          status: "ready",
          updated_at: "2026-10-10T12:00:00.000Z",
          cover: {
            image_id: 9001,
            width: 1200,
            height: 1800,
            orientation: "portrait",
            file_name: "001.jpg",
          },
        },
        {
          id: 999,
          title: "图集 #999",
          series_number: null,
          category: null,
          image_count: 0,
          uploaded_images: 0,
          status: "ready",
          updated_at: "",
          cover: null,
        },
      ],
      total: 35,
      has_next: true,
      next_offset: 12,
    });

    // Missing gallery row (id: null) schedules after() server-side enrichment
    expect(mocks.after).toHaveBeenCalledTimes(1);
    mocks.getGallery.mockResolvedValueOnce({
      id: 999,
      title: "Recovered 999",
      series_number: null,
      category: null,
      image_count: 10,
      uploaded_images: 10,
      status: "ready",
      updated_at: "2026-10-10T12:00:00.000Z",
      cover: { image_id: 9991, width: 800, height: 1200, orientation: "portrait" },
      tags: [],
      images: [],
    });
    const afterTask = mocks.after.mock.calls[0]![0] as () => Promise<void>;
    await afterTask();
    expect(mocks.getGallery).toHaveBeenCalledWith("999");
    expect(mocks.upsertGalleryEnrichmentFromDetail).toHaveBeenCalledWith(
      expect.objectContaining({ id: 999 }),
      db
    );
  });

  it("returns calm Chinese 503 when session or database fails", async () => {
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const res1 = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks")
    );
    expect(res1.status).toBe(503);
    expect(res1.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res1.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-14",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon quota exceeded")),
    });
    const warnSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res2 = await GET(
      new NextRequest("http://localhost:3000/api/me/bookmarks")
    );
    warnSpy.mockRestore();
    expect(res2.status).toBe(503);
    await expect(res2.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
