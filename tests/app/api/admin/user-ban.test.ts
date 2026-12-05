import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  evictSessionCaches: vi.fn(),
  rollbackGalleryLikeScores: vi.fn(),
  recordAdminAuditLog: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    evictSessionCaches: mocks.evictSessionCaches,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/gallery-views", () => ({
  rollbackGalleryLikeScores: mocks.rollbackGalleryLikeScores,
}));

vi.mock("@/lib/admin-audit", () => ({
  recordAdminAuditLog: mocks.recordAdminAuditLog,
}));

import { OPTIONS, POST, PUT, runtime } from "@/app/api/admin/users/[id]/ban/route";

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

function makeReq(
  id: string,
  body: unknown = {},
  opts: { origin?: string | null; contentType?: string | null } = {}
): [NextRequest, { params: Promise<{ id: string }> }] {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  return [
    new NextRequest(`http://localhost:3000/api/admin/users/${id}/ban`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evictSessionCaches.mockResolvedValue(undefined);
  mocks.rollbackGalleryLikeScores.mockResolvedValue(undefined);
  mocks.recordAdminAuditLog.mockResolvedValue(undefined);
});

describe("POST /api/admin/users/[id]/ban", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await POST(
      ...makeReq("12", {}, { origin: null, contentType: null })
    );
    expect(visitor.status).toBe(404);
    expect(visitor.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await POST(...makeReq("12", {}));
    expect(member.status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("enforces CSRF, validates id/body, blocks self and admin accounts, and returns 404 when missing", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });

    const db: DbClient = {
      query: vi.fn(async (_sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (params[0] === 2) {
          return [{ id: 2, username: "other_admin", role: "admin", disabled_at: null }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const badOrigin = await POST(
      ...makeReq("12", {}, { origin: "https://evil.example" })
    );
    expect(badOrigin.status).toBe(403);

    const badId = await POST(...makeReq("0", {}));
    expect(badId.status).toBe(400);

    const badPayload = await POST(...makeReq("12", { rollbackLikes: "yes" }));
    expect(badPayload.status).toBe(400);

    const selfBan = await POST(...makeReq("1", { reason: "oops" }));
    expect(selfBan.status).toBe(400);
    await expect(selfBan.json()).resolves.toEqual({
      error: "不能停用管理员或当前账号",
    });

    const adminBan = await POST(...makeReq("2", { reason: "oops" }));
    expect(adminBan.status).toBe(400);
    await expect(adminBan.json()).resolves.toEqual({
      error: "不能停用管理员或当前账号",
    });

    const missing = await POST(...makeReq("999", {}));
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: "用户不存在" });

    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();
  });

  it("bans user in a single atomic CTE (no BEGIN/COMMIT), deletes likes by default, rolls back scores, evicts caches, and audits", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*username,\s*role/i.test(sql)) {
          return [
            { id: 12, username: "SpamUser", role: "member", disabled_at: null },
          ];
        }
        if (/WITH\s+banned_user\s+AS/i.test(sql)) {
          return [
            {
              user_banned: true,
              session_version: 2,
              token_hashes: ["tok-1", "tok-2"],
              likes: [
                { gallery_id: 101, created_at: "2026-12-06T00:00:00.000Z" },
                { gallery_id: 202, created_at: "2026-10-01T00:00:00.000Z" },
              ],
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await POST(...makeReq("12", { reason: "  刷赞账号  " }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(res.json()).resolves.toEqual({
      ok: true,
      revokedLikesCount: 2,
    });

    const cteCall = queries.find((q) => /WITH\s+banned_user\s+AS/i.test(q.sql));
    expect(cteCall).toBeDefined();
    expect(cteCall!.sql).not.toMatch(/\bBEGIN\b|\bCOMMIT\b/i);
    expect(cteCall!.sql).toMatch(/UPDATE\s+users/i);
    expect(cteCall!.sql).toMatch(/session_version\s*=\s*session_version\s*\+\s*1/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_likes/i);
    expect(cteCall!.sql).toMatch(/WHERE\s+user_id\s*=\s*\$1\s+AND\s+\$3::boolean/i);
    expect(cteCall!.params).toEqual([12, "刷赞账号", true]);

    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(["tok-1", "tok-2"], {
      userId: 12,
      minSessionVersion: 2,
      userDisabled: true,
    });
    expect(mocks.rollbackGalleryLikeScores).toHaveBeenCalledWith(
      [
        { userId: 12, galleryId: 101, createdAt: "2026-12-06T00:00:00.000Z" },
        { userId: 12, galleryId: 202, createdAt: "2026-10-01T00:00:00.000Z" },
      ],
      { recordWindowLock: false }
    );
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "user.ban",
        targetType: "user",
        targetId: "12",
        metadata: expect.objectContaining({
          reason: "刷赞账号",
          rollbackLikes: true,
          revokedLikesCount: 2,
        }),
      })
    );
  });

  it("supports rollbackLikes: false without deleting user_likes or calling rollbackGalleryLikeScores", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*username,\s*role/i.test(sql)) {
          return [
            { id: 15, username: "User15", role: "member", disabled_at: null },
          ];
        }
        return [
          {
            user_banned: true,
            session_version: 3,
            token_hashes: ["tok-15"],
            likes: null,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await POST(...makeReq("15", { rollbackLikes: false }));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      revokedLikesCount: 0,
    });

    const cteCall = queries.find((q) => /WITH\s+banned_user\s+AS/i.test(q.sql));
    expect(cteCall).toBeDefined();
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_likes/i);
    expect(cteCall!.sql).toMatch(/WHERE\s+user_id\s*=\s*\$1\s+AND\s+\$3::boolean/i);
    expect(cteCall!.params).toEqual([15, null, false]);
    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(["tok-15"], {
      userId: 15,
      minSessionVersion: 3,
      userDisabled: true,
    });
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        action: "user.ban",
        metadata: expect.objectContaining({
          rollbackLikes: false,
          revokedLikesCount: 0,
        }),
      })
    );
  });

  it("returns calm 503 when database fails during ban", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon error")),
    });

    const res = await POST(...makeReq("15", {}));
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });

  it("guards unsupported OPTIONS and PUT methods with stealth 404 (no Allow) for non-admins and 204/405 for admins", async () => {
    mocks.getDb.mockReturnValue({ query: vi.fn() });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const memberOptions = await OPTIONS(
      new NextRequest("http://localhost:3000/api/admin/users/12/ban", {
        method: "OPTIONS",
      })
    );
    expect(memberOptions.status).toBe(404);
    expect(memberOptions.headers.get("Allow")).toBeNull();

    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    const adminPut = await PUT(
      new NextRequest("http://localhost:3000/api/admin/users/12/ban", {
        method: "PUT",
      })
    );
    expect(adminPut.status).toBe(405);
    expect(adminPut.headers.get("Allow")).toBe("POST");
  });
});
