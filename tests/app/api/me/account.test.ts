import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { hashPassword, hashSessionToken } from "@/lib/auth-crypto";
import {
  AccountDbUnavailableError,
  SESSION_COOKIE_NAME,
  SESSION_REVOKED_MARKER,
  USER_DISABLED_MARKER,
  USER_SESSION_VERSION_PREFIX,
  resetSessionCacheBypassForTests,
} from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  getSession: vi.fn(),
  rollbackGalleryLikeScores: vi.fn(),
  checkMeSensitivePasswordRateLimit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...original,
    checkMeSensitivePasswordRateLimit: mocks.checkMeSensitivePasswordRateLimit,
  };
});

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/gallery-views", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/gallery-views")>();
  return {
    ...original,
    rollbackGalleryLikeScores: mocks.rollbackGalleryLikeScores,
  };
});

import { DELETE, runtime } from "@/app/api/me/account/route";

const MEMBER: AuthUser = {
  id: 41,
  username: "DeleteMe",
  role: "member",
  mustChangePassword: false,
  hasEmail: true,
  emailMasked: "de***@qq.com",
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeReq(
  body: unknown,
  opts: {
    origin?: string | null;
    contentType?: string | null;
    sessionToken?: string | null;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  if (opts.sessionToken) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.sessionToken}`;
  }
  return new NextRequest("http://localhost:3000/api/me/account", {
    method: "DELETE",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSessionCacheBypassForTests();
  mocks.checkMeSensitivePasswordRateLimit.mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetMs: 0,
  });
  mocks.getSession.mockResolvedValue({
    user: MEMBER,
    tokenHash: hashSessionToken("cur-session"),
    refreshedCookieValue: null,
  });
  mocks.rollbackGalleryLikeScores.mockResolvedValue(undefined);
});

describe("DELETE /api/me/account", () => {
  it("enforces runtime, CSRF, JSON body, auth (401/503), and password check (400/403)", async () => {
    expect(runtime).toBe("nodejs");

    const badOrigin = await DELETE(
      makeReq(
        { currentPassword: "Pass123456!" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await DELETE(
      makeReq({ currentPassword: "Pass123456!" }, { contentType: "text/plain" })
    );
    expect(badType.status).toBe(400);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(unauth.status).toBe(401);

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessDown = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(sessDown.status).toBe(503);

    const missingPw = await DELETE(makeReq({}));
    expect(missingPw.status).toBe(400);

    const pwHash = await hashPassword("Pass123456!");
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+password_hash,\s*role,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ password_hash: pwHash, role: "member", disabled_at: null }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const wrongPw = await DELETE(makeReq({ currentPassword: "WrongPassword!" }));
    expect(wrongPw.status).toBe(403);
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();
  });

  it("executes single atomic CTE deletion with FOR UPDATE password/session re-check, rolls back like scores, writes tombstones, and clears cookie", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const currentHash = hashSessionToken("cur-session");
    const otherHash = hashSessionToken("other-session");

    const store = new Map<string, unknown>([
      [`auth:sess:${currentHash}`, "{}"],
      [`auth:sess:${otherHash}`, "{}"],
    ]);
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown) => {
        store.set(key, val);
        return "OK";
      }),
      del: vi.fn(async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (store.delete(k)) count += 1;
        }
        return count;
      }),
    };
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+password_hash,\s*role,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ password_hash: pwHash, role: "member", disabled_at: null }];
        }
        if (/WITH\s+locked_user\s+AS/i.test(sql)) {
          return [
            {
              likes: [
                { gallery_id: 101, created_at: "2026-12-06T00:00:00.000Z" },
                { gallery_id: 202, created_at: "2026-10-01T00:00:00.000Z" },
              ],
              token_hashes: [currentHash, otherHash],
              user_deleted: true,
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await DELETE(makeReq({ currentPassword: "Pass123456!" }));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });

    const cteCall = queries.find((q) => /WITH\s+locked_user\s+AS/i.test(q.sql));
    expect(cteCall).toBeDefined();
    expect(cteCall!.sql).toMatch(/u\.role\s*<>\s*'admin'/i);
    expect(cteCall!.sql).toMatch(/u\.password_hash\s*=\s*\$2[\s\S]*FOR\s+UPDATE/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_likes/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+users/i);
    expect(cteCall!.params).toEqual([41, pwHash, currentHash]);

    expect(mocks.rollbackGalleryLikeScores).toHaveBeenCalledWith(
      [
        { userId: 41, galleryId: 101, createdAt: "2026-12-06T00:00:00.000Z" },
        { userId: 41, galleryId: 202, createdAt: "2026-10-01T00:00:00.000Z" },
      ],
      { recordWindowLock: false }
    );
    expect(store.get(`auth:sess:${currentHash}`)).toBe(SESSION_REVOKED_MARKER);
    expect(store.get(`auth:sess:${otherHash}`)).toBe(SESSION_REVOKED_MARKER);
    expect(store.get(`${USER_SESSION_VERSION_PREFIX}41`)).toBe(USER_DISABLED_MARKER);
  });

  it("handles zero likes cleanly, aborts with 401 when concurrent credential change fails FOR UPDATE guard, and returns 503 when database is unavailable", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const currentHash = hashSessionToken("cur-session");
    const store = new Map<string, unknown>();
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown) => {
        store.set(key, val);
        return "OK";
      }),
      del: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    mocks.getDb.mockReturnValueOnce({
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+password_hash/i.test(sql)) {
          return [{ password_hash: pwHash, role: "member", disabled_at: null }];
        }
        return [{ likes: null, token_hashes: null, user_deleted: true }];
      }),
    });

    const zeroLikesRes = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(zeroLikesRes.status).toBe(200);
    expect(zeroLikesRes.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.rollbackGalleryLikeScores).toHaveBeenCalledWith([], {
      recordWindowLock: false,
    });
    expect(store.get(`auth:sess:${currentHash}`)).toBe(SESSION_REVOKED_MARKER);

    // Concurrent password change / session revocation -> user_deleted: false -> 401 and NO rollback
    mocks.rollbackGalleryLikeScores.mockClear();
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+password_hash/i.test(sql)) {
          return [{ password_hash: pwHash, role: "member", disabled_at: null }];
        }
        return [{ likes: null, token_hashes: null, user_deleted: false }];
      }),
    });
    const staleRes = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(staleRes.status).toBe(401);
    expect(staleRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(staleRes.json()).resolves.toEqual({
      error: "登录状态或凭据已变更，请重新登录",
    });
    expect(mocks.rollbackGalleryLikeScores).not.toHaveBeenCalled();

    mocks.getDb.mockReturnValueOnce(null);
    const unavailable = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(unavailable.status).toBe(503);
    await expect(unavailable.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });

  it("rate-limits account deletion password verification per account BEFORE querying DB", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.checkMeSensitivePasswordRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 25_000,
    });

    const res = await DELETE(makeReq({ currentPassword: "Pass123456!" }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("25");
    await expect(res.json()).resolves.toEqual({
      error: "密码校验尝试过多，请稍后再试",
    });
    expect(mocks.checkMeSensitivePasswordRateLimit).toHaveBeenCalledWith(41);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("blocks admin self-deletion with 400 without touching the database", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValueOnce({
      user: { ...MEMBER, id: 1, username: "admin", role: "admin" },
      tokenHash: hashSessionToken("admin-session"),
      refreshedCookieValue: null,
    });

    const res = await DELETE(makeReq({ currentPassword: "AdminPassword1!" }));
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "管理员账号不能直接注销",
    });
    expect(db.query).not.toHaveBeenCalled();
  });
});
