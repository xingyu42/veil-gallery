import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  checkMeInteractRateLimit: vi.fn(),
  applyGalleryLikeScore: vi.fn(),
  rollbackGalleryLikeScores: vi.fn(),
  enqueueGalleryEnrichment: vi.fn(),
  scheduleMissingGalleryEnrichment: vi.fn(),
  scheduleMissingGalleriesEnrichment: vi.fn(),
  isGalleryHidden: vi.fn(),
}));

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

vi.mock("@/lib/rate-limit", () => ({
  checkMeInteractRateLimit: mocks.checkMeInteractRateLimit,
}));

vi.mock("@/lib/gallery-views", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/gallery-views")>();
  return {
    ...original,
    applyGalleryLikeScore: mocks.applyGalleryLikeScore,
    rollbackGalleryLikeScores: mocks.rollbackGalleryLikeScores,
  };
});

vi.mock("@/lib/account-galleries", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/account-galleries")>();
  return {
    ...original,
    enqueueGalleryEnrichment: mocks.enqueueGalleryEnrichment,
    scheduleMissingGalleryEnrichment: mocks.scheduleMissingGalleryEnrichment,
    scheduleMissingGalleriesEnrichment: mocks.scheduleMissingGalleriesEnrichment,
  };
});

vi.mock("@/lib/gallery-hidden", () => ({
  isGalleryHidden: mocks.isGalleryHidden,
}));

import { AccountDbUnavailableError } from "@/lib/auth-session";
import { GET, runtime as listRuntime } from "@/app/api/me/likes/route";
import {
  DELETE,
  PUT,
  runtime as itemRuntime,
} from "@/app/api/me/likes/[galleryId]/route";

const MEMBER: AuthUser = {
  id: 7,
  username: "Alice_01",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeListReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost:3000/api/me/likes${query}`);
}

function makeMutateReq(
  method: "PUT" | "DELETE",
  galleryId: string,
  opts: { origin?: string | null; body?: string } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  return new NextRequest(`http://localhost:3000/api/me/likes/${galleryId}`, {
    method,
    headers,
    ...(opts.body ? { body: opts.body } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    user: MEMBER,
    tokenHash: "tok-hash",
    refreshedCookieValue: null,
  });
  mocks.checkMeInteractRateLimit.mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 59,
    resetMs: 0,
  });
  mocks.applyGalleryLikeScore.mockResolvedValue(undefined);
  mocks.rollbackGalleryLikeScores.mockResolvedValue(undefined);
  mocks.scheduleMissingGalleryEnrichment.mockResolvedValue(undefined);
  mocks.isGalleryHidden.mockResolvedValue(false);
});

describe("GET /api/me/likes", () => {
  it("runs on nodejs runtime, requires authentication, and handles DB unavailability cleanly", async () => {
    expect(listRuntime).toBe("nodejs");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauthRes = await GET(makeListReq());
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessErrRes = await GET(makeListReq());
    expect(sessErrRes.status).toBe(503);
    expect(sessErrRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(sessErrRes.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    mocks.getDb.mockReturnValueOnce(null);
    const noDbRes = await GET(makeListReq());
    expect(noDbRes.status).toBe(503);
  });

  it("returns paginated liked galleries ordered by created_at DESC with clamped limit/offset and joined fallback", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)/i.test(sql)) {
          return [{ total: 3 }];
        }
        return [
          {
            gallery_id: 447,
            id: 447,
            title: "Liked Gallery 447",
            series_number: "Vol.447",
            category: "XingYan",
            image_count: 70,
            uploaded_images: 70,
            status: "ready",
            updated_at: "2026-10-10T12:00:00.000Z",
            cover_image_id: 9001,
            cover_width: 1200,
            cover_height: 1800,
            cover_orientation: "portrait",
            cover_file_name: null,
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
    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: "renewed-tok",
    });

    const res = await GET(makeListReq("?limit=200&offset=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-tok");

    expect(queries[0]!.sql).toMatch(/LEFT\s+JOIN\s+galleries\s+g\s+ON\s+g\.id\s*=\s*l\.gallery_id/i);
    expect(queries[0]!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);
    expect(queries[1]!.sql).toMatch(/FROM\s+user_likes\s+l/i);
    expect(queries[1]!.sql).toMatch(/LEFT\s+JOIN\s+galleries\s+g\s+ON\s+g\.id\s*=\s*l\.gallery_id/i);
    expect(queries[1]!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);
    expect(queries[1]!.sql).toMatch(/ORDER\s+BY\s+l\.created_at\s+DESC/i);
    expect(queries[1]!.params).toEqual([7, 48, 0]);

    const body = await res.json();
    expect(body).toEqual({
      items: [
        expect.objectContaining({
          id: 447,
          title: "Liked Gallery 447",
          cover: expect.objectContaining({ image_id: 9001 }),
        }),
        expect.objectContaining({
          id: 999,
          title: "图集 #999",
          cover: null,
        }),
      ],
      total: 3,
      has_next: true,
      next_offset: 2,
    });
    expect(mocks.scheduleMissingGalleriesEnrichment).toHaveBeenCalledWith(
      db,
      expect.arrayContaining([expect.objectContaining({ gallery_id: 999, id: null })])
    );
  });

  it("rejects invalid or oversized paging params with 400 before querying Neon", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    for (const q of [
      "?offset=-5",
      "?offset=100001",
      "?offset=999999999999999999999",
      "?limit=0",
      "?limit=abc",
    ]) {
      const bad = await GET(makeListReq(q));
      expect(bad.status).toBe(400);
      await expect(bad.json()).resolves.toEqual({ error: "无效的分页参数" });
    }
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe("PUT / DELETE /api/me/likes/[galleryId]", () => {
  it("enforces runtime, same-origin CSRF, authentication, per-user rate limit, and galleryId validation", async () => {
    expect(itemRuntime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const badOrigin = await PUT(
      makeMutateReq("PUT", "447", { origin: "https://evil.example" }),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await DELETE(makeMutateReq("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(unauth.status).toBe(401);
    expect(mocks.checkMeInteractRateLimit).not.toHaveBeenCalled();

    mocks.checkMeInteractRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 60,
      remaining: 0,
      resetMs: 15_000,
    });
    const limited = await PUT(makeMutateReq("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("15");
    expect(mocks.checkMeInteractRateLimit).toHaveBeenCalledWith(7);
    expect(db.query).not.toHaveBeenCalled();

    for (const invalidId of ["0", "-3", "abc", "1.5", "9999999999"]) {
      const badId = await PUT(makeMutateReq("PUT", invalidId), {
        params: Promise.resolve({ galleryId: invalidId }),
      });
      expect(badId.status).toBe(400);
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it("inserts new like, applies +5 score with server catalog snapshot (ignoring client body), and stays idempotent on duplicate PUT", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/INSERT\s+INTO\s+user_likes/i.test(sql)) {
          return [{ created_at: "2026-12-06T01:00:00.000Z" }];
        }
        if (/FROM\s+galleries/i.test(sql)) {
          return [
            {
              title: "Authoritative Title",
              category: "Cat",
              image_count: 42,
              cover_image_id: 7777,
            },
          ];
        }
        if (/COUNT\(\*\)/i.test(sql)) {
          return [{ like_count: 5 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await PUT(
      makeMutateReq("PUT", "447", {
        body: JSON.stringify({ title: "Poisoned Client Title", coverId: 999999 }),
      }),
      { params: Promise.resolve({ galleryId: "447" }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      liked: true,
      likeCount: 5,
    });
    expect(mocks.applyGalleryLikeScore).toHaveBeenCalledWith(
      7,
      447,
      {
        title: "Authoritative Title",
        category: "Cat",
        imageCount: 42,
        coverId: 7777,
      },
      { createdAt: "2026-12-06T01:00:00.000Z" }
    );
    expect(mocks.enqueueGalleryEnrichment).not.toHaveBeenCalled();
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: null,
    });
    mocks.checkMeInteractRateLimit.mockResolvedValue({
      allowed: true,
      limit: 60,
      remaining: 58,
      resetMs: 0,
    });
    const dupDb: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/INSERT\s+INTO\s+user_likes/i.test(sql)) return [];
        if (/COUNT\(\*\)/i.test(sql)) return [{ like_count: 5 }];
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(dupDb);

    const dupRes = await PUT(makeMutateReq("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(dupRes.status).toBe(200);
    await expect(dupRes.json()).resolves.toEqual({
      galleryId: 447,
      liked: true,
      likeCount: 5,
    });
    expect(mocks.applyGalleryLikeScore).not.toHaveBeenCalled();
  });

  it("schedules server-side missing gallery enrichment when PUT targets an unindexed gallery", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/INSERT\s+INTO\s+user_likes/i.test(sql)) {
          return [{ created_at: "2026-12-06T01:00:00.000Z" }];
        }
        if (/FROM\s+galleries/i.test(sql)) return [];
        if (/COUNT\(\*\)/i.test(sql)) return [{ like_count: 1 }];
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await PUT(makeMutateReq("PUT", "888"), {
      params: Promise.resolve({ galleryId: "888" }),
    });

    expect(res.status).toBe(200);
    expect(mocks.applyGalleryLikeScore).toHaveBeenCalledWith(
      7,
      888,
      undefined,
      { createdAt: "2026-12-06T01:00:00.000Z" }
    );
    expect(mocks.enqueueGalleryEnrichment).toHaveBeenCalledWith(db, 888);
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();
  });

  it("blocks PUT with 404 before DB write or applyGalleryLikeScore when gallery is hidden, while leaving DELETE idempotent", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/DELETE\s+FROM\s+user_likes/i.test(sql)) {
          return [{ created_at: "2026-12-05T14:00:00.000Z" }];
        }
        if (/COUNT\(\*\)/i.test(sql)) return [{ like_count: 0 }];
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.isGalleryHidden.mockResolvedValueOnce(true);

    const hiddenPut = await PUT(makeMutateReq("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(hiddenPut.status).toBe(404);
    expect(hiddenPut.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(hiddenPut.json()).resolves.toEqual({ error: "图集不存在" });
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447, db);
    expect(db.query).not.toHaveBeenCalled();
    expect(mocks.applyGalleryLikeScore).not.toHaveBeenCalled();
    expect(mocks.enqueueGalleryEnrichment).not.toHaveBeenCalled();
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();

    mocks.isGalleryHidden.mockResolvedValue(true);
    const delRes = await DELETE(makeMutateReq("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(delRes.status).toBe(200);
    await expect(delRes.json()).resolves.toEqual({
      galleryId: 447,
      liked: false,
      likeCount: 0,
    });
  });

  it("deletes like with created_at rollback and returns 503 on Neon failure", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/DELETE\s+FROM\s+user_likes/i.test(sql)) {
          return [{ created_at: "2026-12-05T14:00:00.000Z" }];
        }
        if (/COUNT\(\*\)/i.test(sql)) return [{ like_count: 2 }];
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await DELETE(makeMutateReq("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      liked: false,
      likeCount: 2,
    });
    expect(mocks.rollbackGalleryLikeScores).toHaveBeenCalledWith([
      { userId: 7, galleryId: 447, createdAt: "2026-12-05T14:00:00.000Z" },
    ]);

    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: null,
    });
    mocks.checkMeInteractRateLimit.mockResolvedValue({
      allowed: true,
      limit: 60,
      remaining: 58,
      resetMs: 0,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/DELETE\s+FROM\s+user_likes/i.test(sql)) return [];
        if (/COUNT\(\*\)/i.test(sql)) return [{ like_count: 2 }];
        return [];
      }),
    });
    const noopRes = await DELETE(makeMutateReq("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(noopRes.status).toBe(200);
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();

    mocks.getDb.mockReturnValue(null);
    const unavailableRes = await DELETE(makeMutateReq("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(unavailableRes.status).toBe(503);
    await expect(unavailableRes.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
