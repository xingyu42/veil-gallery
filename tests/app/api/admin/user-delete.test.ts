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

vi.mock("@/lib/gallery-views", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/gallery-views")>();
  return {
    ...original,
    rollbackGalleryLikeScores: mocks.rollbackGalleryLikeScores,
  };
});

import { DELETE, runtime } from "@/app/api/admin/users/[id]/route";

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
  opts: { origin?: string | null } = {}
): [NextRequest, { params: Promise<{ id: string }> }] {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  return [
    new NextRequest(`http://localhost:3000/api/admin/users/${id}`, {
      method: "DELETE",
      headers,
    }),
    { params: Promise.resolve({ id }) },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.evictSessionCaches.mockResolvedValue(undefined);
  mocks.rollbackGalleryLikeScores.mockResolvedValue(undefined);
});

describe("DELETE /api/admin/users/[id]", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await DELETE(...makeReq("12", { origin: null }));
    expect(visitor.status).toBe(404);
    expect(visitor.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await DELETE(...makeReq("12"));
    expect(member.status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("enforces CSRF, validates id, blocks self and admin deletion, and returns 404 for missing user", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    const db: DbClient = {
      query: vi.fn(async (_sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (params[0] === 2) {
          return [{ id: 2, username: "admin2", role: "admin", disabled_at: null }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    expect((await DELETE(...makeReq("12", { origin: "https://evil.example" }))).status).toBe(403);
    expect((await DELETE(...makeReq("invalid"))).status).toBe(400);

    const selfRes = await DELETE(...makeReq("1"));
    expect(selfRes.status).toBe(400);
    await expect(selfRes.json()).resolves.toEqual({
      error: "不能删除管理员或当前账号",
    });

    const adminRes = await DELETE(...makeReq("2"));
    expect(adminRes.status).toBe(400);
    await expect(adminRes.json()).resolves.toEqual({
      error: "不能删除管理员或当前账号",
    });

    const missingRes = await DELETE(...makeReq("999"));
    expect(missingRes.status).toBe(404);
    await expect(missingRes.json()).resolves.toEqual({
      error: "用户不存在",
    });

    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();
  });

  it("deletes member in single atomic CTE (no BEGIN/COMMIT), rolls back likes, evicts sessions, and records audit log", async () => {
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
          return [{ id: 18, username: "ByeUser", role: "member", disabled_at: null }];
        }
        if (/DELETE\s+FROM\s+users/i.test(sql)) {
          return [
            {
              user_deleted: true,
              token_hashes: ["sess-a", "sess-b"],
              likes: [
                { gallery_id: 300, created_at: "2026-12-06T00:00:00.000Z" },
              ],
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await DELETE(...makeReq("18"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(res.json()).resolves.toEqual({ ok: true });

    const cteCall = queries.find((q) => /DELETE\s+FROM\s+users/i.test(q.sql));
    expect(cteCall).toBeDefined();
    expect(cteCall!.sql).not.toMatch(/\bBEGIN\b|\bCOMMIT\b/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_likes/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+users/i);
    expect(cteCall!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(cteCall!.sql).toMatch(/WHERE\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+deleted_user\s*\)/i);
    expect(cteCall!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(cteCall!.params).toEqual([
      18,
      1,
      "admin",
      "user.delete",
      "user",
      "18",
      "删除成员 ByeUser",
      JSON.stringify({ targetUsername: "ByeUser" }),
      999,
    ]);

    expect(mocks.rollbackGalleryLikeScores).toHaveBeenCalledWith(
      [{ userId: 18, galleryId: 300, createdAt: "2026-12-06T00:00:00.000Z" }],
      { recordWindowLock: false }
    );
    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(["sess-a", "sess-b"], {
      userId: 18,
      userDisabled: true,
    });
  });

  it("returns calm 503 when database fails during deletion", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon error")),
    });

    const res = await DELETE(...makeReq("18"));
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });
});
