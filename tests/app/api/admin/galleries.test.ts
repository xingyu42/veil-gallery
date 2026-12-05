import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  getGallery: vi.fn(),
  upsertGalleryEnrichmentFromDetail: vi.fn(),
  hideGallery: vi.fn(),
  unhideGallery: vi.fn(),
  safeRevalidateCatalogCaches: vi.fn(),
  recordAdminAuditLog: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return { ...original, getSession: mocks.getSession };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/api", () => ({
  getGallery: mocks.getGallery,
}));

vi.mock("@/lib/search-enrichment", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/search-enrichment")>();
  return {
    ...original,
    upsertGalleryEnrichmentFromDetail: mocks.upsertGalleryEnrichmentFromDetail,
  };
});

vi.mock("@/lib/gallery-hidden", () => ({
  hideGallery: mocks.hideGallery,
  unhideGallery: mocks.unhideGallery,
  safeRevalidateCatalogCaches: mocks.safeRevalidateCatalogCaches,
}));

vi.mock("@/lib/admin-audit", () => ({
  recordAdminAuditLog: mocks.recordAdminAuditLog,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));

import { GET as listGalleries, runtime as listRuntime } from "@/app/api/admin/galleries/route";
import { POST as refreshGallery, runtime as refreshRuntime } from "@/app/api/admin/galleries/[id]/refresh/route";
import {
  DELETE as unhideGalleryHandler,
  POST as hideGalleryHandler,
  runtime as hideRuntime,
} from "@/app/api/admin/galleries/[id]/hide/route";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const MEMBER_USER: AuthUser = {
  ...ADMIN_USER,
  id: 7,
  username: "Alice_01",
  role: "member",
};

function makeListReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost:3000/api/admin/galleries${query}`);
}

function makeMutateReq(
  method: "POST" | "DELETE",
  path: string,
  opts: { origin?: string | null; contentType?: string | null; body?: string } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType) {
    headers["content-type"] = opts.contentType;
  }
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    user: ADMIN_USER,
    tokenHash: "admin-hash",
    refreshedCookieValue: null,
  });
  mocks.hideGallery.mockResolvedValue(undefined);
  mocks.unhideGallery.mockResolvedValue(undefined);
  mocks.recordAdminAuditLog.mockResolvedValue(undefined);
  mocks.upsertGalleryEnrichmentFromDetail.mockResolvedValue(true);
});

describe("/api/admin/galleries/*", () => {
  it("runs on nodejs runtime and enforces stealth 404 across all routes for Visitor and non-admin Member", async () => {
    expect(listRuntime).toBe("nodejs");
    expect(refreshRuntime).toBe("nodejs");
    expect(hideRuntime).toBe("nodejs");

    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    for (const user of [null, MEMBER_USER]) {
      mocks.getSession.mockResolvedValue({
        user,
        tokenHash: user ? "tok" : null,
        refreshedCookieValue: null,
      });

      const r1 = await listGalleries(makeListReq());
      expect(r1.status).toBe(404);
      expect(r1.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(r1.json()).resolves.toEqual({ error: "Not Found" });

      const r2 = await refreshGallery(
        makeMutateReq("POST", "/api/admin/galleries/447/refresh", {
          origin: "https://evil.example",
        }),
        { params: Promise.resolve({ id: "447" }) }
      );
      expect(r2.status).toBe(404);

      const r3 = await hideGalleryHandler(
        makeMutateReq("POST", "/api/admin/galleries/447/hide"),
        { params: Promise.resolve({ id: "447" }) }
      );
      expect(r3.status).toBe(404);

      const r4 = await unhideGalleryHandler(
        makeMutateReq("DELETE", "/api/admin/galleries/447/hide"),
        { params: Promise.resolve({ id: "447" }) }
      );
      expect(r4.status).toBe(404);
    }

    expect(db.query).not.toHaveBeenCalled();
  });

  it("GET /api/admin/galleries prioritizes exact numeric ID match, supports filters, and escapes LIKE wildcards", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) {
          return [{ total: 2 }];
        }
        return [
          {
            id: 447,
            title: "Vol.447 星之迟迟",
            category: "XingYan",
            image_count: 70,
            uploaded_images: 70,
            cover_image_id: 9001,
            like_count: 14,
            hidden_at: null,
            enriched_at: new Date("2026-10-10T12:00:00.000Z"),
            updated_at: new Date("2026-10-10T12:00:00.000Z"),
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin",
    });

    const res = await listGalleries(makeListReq("?q=447&filter=all&limit=24&offset=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=renewed-admin`);

    const listQ = queries.find((q) => /LIMIT\s+\$\d+\s+OFFSET/i.test(q.sql));
    expect(listQ?.sql).toMatch(/ORDER\s+BY\s+\(CASE\s+WHEN\s+g\.id\s*=\s*\$\d+\s+THEN\s+0\s+ELSE\s+1\s+END\)\s+ASC/i);
    expect(listQ?.params).toContain(447);
    expect(listQ?.params).toContain("%447%");

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 447,
          title: "Vol.447 星之迟迟",
          category: "XingYan",
          imageCount: 70,
          uploadedImages: 70,
          coverImageId: 9001,
          likeCount: 14,
          hiddenAt: null,
          enrichedAt: "2026-10-10T12:00:00.000Z",
          updatedAt: "2026-10-10T12:00:00.000Z",
        },
      ],
      total: 2,
      has_next: true,
      next_offset: 1,
    });

    // Hidden & unenriched filters + escaped wildcard
    queries.length = 0;
    await listGalleries(makeListReq("?q=100%25_test&filter=hidden"));
    expect(queries[0]!.sql).toMatch(/g\.hidden_at\s+IS\s+NOT\s+NULL/i);
    expect(queries[0]!.params).toContain("%100\\%\\_test%");

    queries.length = 0;
    await listGalleries(makeListReq("?filter=unenriched"));
    expect(queries[0]!.sql).toMatch(/g\.enriched_at\s+IS\s+NULL/i);
    expect(queries[0]!.sql).toMatch(/hidden_at\s+IS\s+NULL/i);

    // Invalid or oversized paging params return 400 before querying Neon
    queries.length = 0;
    const badOffset = await listGalleries(makeListReq("?offset=100001"));
    expect(badOffset.status).toBe(400);
    await expect(badOffset.json()).resolves.toEqual({ error: "无效的分页参数" });
    expect(queries).toHaveLength(0);
  });

  it("POST /api/admin/galleries/[id]/refresh enforces CSRF, updates metadata without touching hidden_at, revalidates, and logs audit", async () => {
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([
        {
          id: 447,
          title: "Refreshed Title",
          category: "XingYan",
          image_count: 70,
          uploaded_images: 70,
          cover_image_id: 9001,
          like_count: 3,
          hidden_at: new Date("2026-12-01T00:00:00.000Z"),
          enriched_at: new Date("2026-12-06T02:00:00.000Z"),
          updated_at: new Date("2026-10-10T12:00:00.000Z"),
        },
      ]),
    };
    mocks.getDb.mockReturnValue(db);

    const badOrigin = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/447/refresh", {
        origin: "https://evil.example",
      }),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(badOrigin.status).toBe(403);

    const badId = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/abc/refresh"),
      { params: Promise.resolve({ id: "abc" }) }
    );
    expect(badId.status).toBe(400);

    mocks.getGallery.mockResolvedValueOnce({
      id: 447,
      title: "Refreshed Title",
      series_number: "Vol.447",
      category: "XingYan",
      image_count: 70,
      uploaded_images: 70,
      status: "ready",
      updated_at: "2026-10-10T12:00:00.000Z",
      cover: { image_id: 9001, width: 1200, height: 1800, orientation: "portrait" },
      tags: ["丝袜"],
      images: [],
    });

    const okRes = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/447/refresh"),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getGallery).toHaveBeenCalledWith("447", {
      bypassCache: true,
      timeoutMs: 15_000,
    });
    expect(mocks.upsertGalleryEnrichmentFromDetail).toHaveBeenCalledWith(
      expect.objectContaining({ id: 447 }),
      db,
      { throwOnDbError: true }
    );
    expect(mocks.safeRevalidateCatalogCaches).toHaveBeenCalledWith(447);
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "gallery.refresh",
        targetType: "gallery",
        targetId: "447",
      })
    );
    const okBody = await okRes.json();
    expect(okBody.ok).toBe(true);
    expect(okBody.gallery.hiddenAt).toBe("2026-12-01T00:00:00.000Z");

    // 404 & upstream failures return clear 404/502 without leaking internal paths
    mocks.getGallery.mockRejectedValueOnce(new Error("API 404: /v1/gallery/9999"));
    const notFoundRes = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/9999/refresh"),
      { params: Promise.resolve({ id: "9999" }) }
    );
    expect(notFoundRes.status).toBe(404);
    expect(JSON.stringify(await notFoundRes.json())).not.toContain("/v1/gallery/");

    mocks.getGallery.mockRejectedValueOnce(new Error("API 502: /v1/gallery/447"));
    const badGwRes = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/447/refresh"),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(badGwRes.status).toBe(502);
    expect(JSON.stringify(await badGwRes.json())).not.toContain("/v1/gallery/");
  });

  it("POST and DELETE /api/admin/galleries/[id]/hide enforce CSRF, validate input, call hideGallery/unhideGallery, and record audit logs", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const csrfFail = await hideGalleryHandler(
      makeMutateReq("POST", "/api/admin/galleries/447/hide", {
        origin: null,
        contentType: "application/json",
        body: JSON.stringify({ reason: "bad" }),
      }),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(csrfFail.status).toBe(403);

    const badCt = await hideGalleryHandler(
      makeMutateReq("POST", "/api/admin/galleries/447/hide", {
        contentType: "text/plain",
        body: "bad",
      }),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(badCt.status).toBe(400);

    const hideRes = await hideGalleryHandler(
      makeMutateReq("POST", "/api/admin/galleries/447/hide", {
        contentType: "application/json",
        body: JSON.stringify({ reason: "坏图待修复" }),
      }),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(hideRes.status).toBe(200);
    await expect(hideRes.json()).resolves.toEqual({ ok: true, hidden: true });
    expect(mocks.hideGallery).toHaveBeenCalledWith(db, 447, {
      audit: expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "gallery.hide",
        targetType: "gallery",
        targetId: "447",
        summary: expect.stringContaining("坏图待修复"),
        metadata: { reason: "坏图待修复" },
      }),
    });
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();

    const unhideRes = await unhideGalleryHandler(
      makeMutateReq("DELETE", "/api/admin/galleries/447/hide"),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(unhideRes.status).toBe(200);
    await expect(unhideRes.json()).resolves.toEqual({ ok: true, hidden: false });
    expect(mocks.unhideGallery).toHaveBeenCalledWith(db, 447, {
      audit: expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "gallery.unhide",
        targetType: "gallery",
        targetId: "447",
      }),
    });
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();
  });

  it("recovers full metadata via upsertGalleryEnrichmentFromDetail for a gallery hidden as a placeholder before sync", async () => {
    const actualHidden = await vi.importActual<typeof import("@/lib/gallery-hidden")>(
      "@/lib/gallery-hidden"
    );
    const actualEnrichment = await vi.importActual<
      typeof import("@/lib/search-enrichment")
    >("@/lib/search-enrichment");

    const rows = new Map<
      number,
      {
        id: number;
        title: string;
        category: string | null;
        image_count: number;
        uploaded_images: number;
        cover_image_id: number | null;
        updated_at: string;
        enriched_at: string | null;
        hidden_at: string | null;
      }
    >();

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/INSERT\s+INTO\s+galleries[\s\S]*hidden_at/i.test(sql) && /VALUES\s*\(/i.test(sql) && params.length === 2) {
          const id = Number(params[0]);
          const title = String(params[1]);
          // Simulate PostgreSQL DEFAULT NOW() if updated_at is omitted from INSERT.
          const hasEpochUpdatedAt = /'1970-01-01T00:00:00\.000Z'::timestamptz/i.test(sql);
          const placeholderUpdatedAt = hasEpochUpdatedAt
            ? "1970-01-01T00:00:00.000Z"
            : new Date().toISOString();
          if (!rows.has(id)) {
            rows.set(id, {
              id,
              title,
              category: null,
              image_count: 0,
              uploaded_images: 0,
              cover_image_id: null,
              updated_at: placeholderUpdatedAt,
              enriched_at: null,
              hidden_at: "2026-12-06T00:00:00.000Z",
            });
          }
          return [];
        }
        if (/INSERT\s+INTO\s+galleries/i.test(sql) && /ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i.test(sql)) {
          const id = Number(params[0]);
          const existing = rows.get(id);
          const incomingUpdatedAt = String(params[14]);
          if (existing) {
            const incomingMs = Date.parse(incomingUpdatedAt);
            const existingMs = Date.parse(existing.updated_at);
            const fresher = incomingMs >= existingMs;
            const strictlyFresher = incomingMs > existingMs;
            const existingDisplayable =
              existing.uploaded_images > 0 && existing.cover_image_id !== null;
            const canUpdateDisplay =
              strictlyFresher || (existingDisplayable && fresher);
            if (existing.enriched_at === null || fresher) {
              rows.set(id, {
                id,
                title: fresher ? String(params[1]) : existing.title,
                category: fresher
                  ? (params[5] as string | null)
                  : existing.category,
                image_count: canUpdateDisplay
                  ? Number(params[6])
                  : existing.image_count,
                uploaded_images: canUpdateDisplay
                  ? Number(params[7])
                  : existing.uploaded_images,
                cover_image_id: canUpdateDisplay
                  ? (params[9] as number | null)
                  : existing.cover_image_id,
                updated_at:
                  incomingMs > existingMs ? incomingUpdatedAt : existing.updated_at,
                enriched_at: fresher ? "2026-12-06T02:00:00.000Z" : existing.enriched_at,
                hidden_at: existing.hidden_at,
              });
            }
          }
          return [];
        }
        if (/SELECT[\s\S]*FROM\s+galleries\s+g/i.test(sql)) {
          const row = rows.get(Number(params[0]));
          return row ? [{ ...row, like_count: 0 }] : [];
        }
        return [];
      }),
    };

    await actualHidden.hideGallery(db, 447);
    expect(rows.get(447)).toMatchObject({
      id: 447,
      title: "Gallery #447",
      uploaded_images: 0,
      cover_image_id: null,
      updated_at: "1970-01-01T00:00:00.000Z",
      hidden_at: "2026-12-06T00:00:00.000Z",
    });

    const detail = {
      id: 447,
      title: "Recovered Gallery Title",
      series_number: "Vol.447",
      category: "XingYan",
      image_count: 70,
      uploaded_images: 70,
      status: "ready",
      updated_at: "2026-10-10T12:00:00.000Z",
      cover: { image_id: 9001, width: 1200, height: 1800, orientation: "portrait" as const },
      tags: ["丝袜"],
      images: [],
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getGallery.mockResolvedValueOnce(detail);
    mocks.upsertGalleryEnrichmentFromDetail.mockImplementationOnce((d, client, opts) =>
      actualEnrichment.upsertGalleryEnrichmentFromDetail(d, client, opts)
    );

    const res = await refreshGallery(
      makeMutateReq("POST", "/api/admin/galleries/447/refresh"),
      { params: Promise.resolve({ id: "447" }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.gallery).toMatchObject({
      id: 447,
      title: "Recovered Gallery Title",
      category: "XingYan",
      imageCount: 70,
      uploadedImages: 70,
      coverImageId: 9001,
      hiddenAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-10-10T12:00:00.000Z",
    });
    expect(body.gallery.enrichedAt).not.toBeNull();
  });
});
