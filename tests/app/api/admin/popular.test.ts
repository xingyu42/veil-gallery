import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  getPopularBoardWithScores: vi.fn(),
  removeGalleryFromPopular: vi.fn(),
  invalidateGalleryLikeCount: vi.fn(),
  recordAdminAuditLog: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return { ...original, getSession: mocks.getSession };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/gallery-views", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/gallery-views")>();
  return {
    ...original,
    getPopularBoardWithScores: mocks.getPopularBoardWithScores,
    removeGalleryFromPopular: mocks.removeGalleryFromPopular,
    invalidateGalleryLikeCount: mocks.invalidateGalleryLikeCount,
  };
});

vi.mock("@/lib/admin-audit", () => ({
  recordAdminAuditLog: mocks.recordAdminAuditLog,
}));

import { GET as getPopularBoard, runtime as listRuntime } from "@/app/api/admin/popular/route";
import {
  DELETE as removePopularEntry,
  runtime as removeRuntime,
} from "@/app/api/admin/popular/[galleryId]/route";
import {
  POST as recalibrateLikes,
  runtime as recalibrateRuntime,
} from "@/app/api/admin/popular/[galleryId]/recalibrate-likes/route";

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

function makeMutateReq(
  method: "POST" | "DELETE",
  path: string,
  origin: string | null = "http://localhost:3000"
): NextRequest {
  const headers: Record<string, string> = {};
  if (origin !== null) headers.origin = origin;
  return new NextRequest(`http://localhost:3000${path}`, { method, headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    user: ADMIN_USER,
    tokenHash: "admin-hash",
    refreshedCookieValue: null,
  });
  mocks.removeGalleryFromPopular.mockResolvedValue({ ok: true });
  mocks.invalidateGalleryLikeCount.mockResolvedValue(true);
  mocks.recordAdminAuditLog.mockResolvedValue(undefined);
});

describe("/api/admin/popular/*", () => {
  it("runs on nodejs runtime and enforces stealth 404 across all popular admin endpoints", async () => {
    expect(listRuntime).toBe("nodejs");
    expect(removeRuntime).toBe("nodejs");
    expect(recalibrateRuntime).toBe("nodejs");

    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    for (const user of [null, MEMBER_USER]) {
      mocks.getSession.mockResolvedValue({
        user,
        tokenHash: user ? "tok" : null,
        refreshedCookieValue: null,
      });

      const r1 = await getPopularBoard(
        new NextRequest("http://localhost:3000/api/admin/popular")
      );
      expect(r1.status).toBe(404);
      expect(r1.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(r1.json()).resolves.toEqual({ error: "Not Found" });

      const r2 = await removePopularEntry(
        makeMutateReq("DELETE", "/api/admin/popular/447", "https://evil.example"),
        { params: Promise.resolve({ galleryId: "447" }) }
      );
      expect(r2.status).toBe(404);

      const r3 = await recalibrateLikes(
        makeMutateReq("POST", "/api/admin/popular/447/recalibrate-likes"),
        { params: Promise.resolve({ galleryId: "447" }) }
      );
      expect(r3.status).toBe(404);
    }

    expect(db.query).not.toHaveBeenCalled();
  });

  it("GET /api/admin/popular returns score-sorted board with clamped limit and sliding session cookie", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-tok",
    });
    mocks.getPopularBoardWithScores.mockResolvedValueOnce({
      window: "week",
      total: 1,
      items: [
        {
          rank: 1,
          galleryId: 447,
          title: "Vol.447",
          category: "XingYan",
          coverId: 9001,
          imageCount: 70,
          score: 88,
          likeCount: 12,
          hidden: false,
        },
      ],
    });

    const res = await getPopularBoard(
      new NextRequest("http://localhost:3000/api/admin/popular?window=week&limit=500")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=renewed-tok`);
    expect(mocks.getPopularBoardWithScores).toHaveBeenCalledWith(db, "week", 100);
    const body = await res.json();
    expect(body.items).toHaveLength(1);
    expect(body.items[0].score).toBe(88);
  });

  it("DELETE /api/admin/popular/[galleryId] validates CSRF, id, and window, removes from ZSET, and logs audit", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const csrfErr = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/447?window=day", "https://evil.example"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(csrfErr.status).toBe(403);

    const badId = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/0"),
      { params: Promise.resolve({ galleryId: "0" }) }
    );
    expect(badId.status).toBe(400);

    const badWindow = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/447?window=bogus"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(badWindow.status).toBe(400);

    const res = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/447?window=all_windows"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(mocks.removeGalleryFromPopular).toHaveBeenCalledWith(447, "all_windows");
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: "popular.remove",
        targetType: "gallery",
        targetId: "447",
        metadata: { window: "all_windows" },
      })
    );

    // Redis failure or unconfigured returns 503 and must NOT write a false success audit
    mocks.recordAdminAuditLog.mockClear();
    mocks.removeGalleryFromPopular.mockResolvedValueOnce({
      ok: false,
      reason: "redis_error",
    });
    const failedRemove = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/447?window=day"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(failedRemove.status).toBe(503);
    await expect(failedRemove.json()).resolves.toEqual({
      error: "热门榜单服务暂不可用，请稍后重试",
    });
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();

    mocks.removeGalleryFromPopular.mockResolvedValueOnce({
      ok: false,
      reason: "unconfigured",
    });
    const unconfiguredRemove = await removePopularEntry(
      makeMutateReq("DELETE", "/api/admin/popular/447?window=day"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(unconfiguredRemove.status).toBe(503);
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();
  });

  it("POST /api/admin/popular/[galleryId]/recalibrate-likes evicts cache, reads authoritative user_likes COUNT(*), and logs audit", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [{ count: 12 }];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const csrfErr = await recalibrateLikes(
      makeMutateReq("POST", "/api/admin/popular/447/recalibrate-likes", null),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(csrfErr.status).toBe(403);

    const res = await recalibrateLikes(
      makeMutateReq("POST", "/api/admin/popular/447/recalibrate-likes"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({ galleryId: 447, likeCount: 12 });
    expect(mocks.invalidateGalleryLikeCount).toHaveBeenCalledWith(447);
    expect(queries[0]!.sql).toMatch(
      /SELECT\s+COUNT\(\*\)::int\s+AS\s+count\s+FROM\s+user_likes\s+WHERE\s+gallery_id\s*=\s*\$1/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: "popular.recalibrate_likes",
        targetType: "gallery",
        targetId: "447",
        metadata: { likeCount: 12 },
      })
    );

    // Cache invalidation failure returns 503 without recording false success audit
    mocks.recordAdminAuditLog.mockClear();
    mocks.invalidateGalleryLikeCount.mockResolvedValueOnce(false);
    const cacheFailRes = await recalibrateLikes(
      makeMutateReq("POST", "/api/admin/popular/447/recalibrate-likes"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(cacheFailRes.status).toBe(503);
    await expect(cacheFailRes.json()).resolves.toEqual({
      error: "缓存刷新失败，请稍后重试",
    });
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();
  });
});
