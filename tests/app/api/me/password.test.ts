import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { hashPassword, hashSessionToken, verifyPassword } from "@/lib/auth-crypto";
import {
  AccountDbUnavailableError,
  SESSION_COOKIE_NAME,
  SESSION_REVOKED_MARKER,
  USER_SESSION_VERSION_PREFIX,
  resetSessionCacheBypassForTests,
} from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  getSession: vi.fn(),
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

import { POST, runtime } from "@/app/api/me/password/route";

const MEMBER: AuthUser = {
  id: 31,
  username: "PwdMember",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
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
  return new NextRequest("http://localhost:3000/api/me/password", {
    method: "POST",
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
    tokenHash: hashSessionToken("current-device-token"),
    refreshedCookieValue: null,
  });
});

describe("POST /api/me/password", () => {
  it("enforces runtime, CSRF, JSON body, auth (401/503), and payload validation (400)", async () => {
    expect(runtime).toBe("nodejs");

    const badOrigin = await POST(
      makeReq(
        { currentPassword: "OldPassword1!", newPassword: "NewPassword1!" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await POST(
      makeReq(
        { currentPassword: "OldPassword1!", newPassword: "NewPassword1!" },
        { contentType: "text/plain" }
      )
    );
    expect(badType.status).toBe(400);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(unauth.status).toBe(401);

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessDown = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(sessDown.status).toBe(503);

    const missingCurrent = await POST(makeReq({ newPassword: "NewPassword1!" }));
    expect(missingCurrent.status).toBe(400);

    const badNewPw = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "short" })
    );
    expect(badNewPw.status).toBe(400);
  });

  it("rejects wrong currentPassword (403), atomically updates hash & revokes ONLY other device sessions with tombstones, and refreshes current session cache without tombstoning it", async () => {
    const oldHash = await hashPassword("OldPassword1!");
    const currentHash = hashSessionToken("current-device-token");
    const otherHash = hashSessionToken("other-device-token");
    let updatedHash = oldHash;

    const store = new Map<string, unknown>([
      [`auth:sess:${currentHash}`, JSON.stringify({ userId: 31, sessionVersion: 1 })],
      [`auth:sess:${otherHash}`, JSON.stringify({ userId: 31, sessionVersion: 1 })],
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
        if (/SELECT\s+password_hash,\s*must_change_password,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ password_hash: updatedHash, must_change_password: false, disabled_at: null }];
        }
        if (/WITH\s+locked_user\s+AS/i.test(sql)) {
          updatedHash = String(params[2] ?? "");
          return [
            {
              user_updated: true,
              session_version: 2,
              token_hashes: [otherHash],
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const wrongPw = await POST(
      makeReq({
        currentPassword: "WrongPassword!",
        newPassword: "NewPassword1!",
      })
    );
    expect(wrongPw.status).toBe(403);
    expect(updatedHash).toBe(oldHash);
    expect(redis.del).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();

    const okRes = await POST(
      makeReq({
        currentPassword: "OldPassword1!",
        newPassword: "NewStrongPassword2!",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("set-cookie")).toBeNull();
    await expect(okRes.json()).resolves.toEqual({ ok: true });
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });

    expect(await verifyPassword("NewStrongPassword2!", updatedHash)).toBe(true);
    const cteQuery = queries.find((q) => /WITH\s+locked_user\s+AS/i.test(q.sql));
    expect(cteQuery).toBeDefined();
    expect(cteQuery!.sql).toMatch(/u\.password_hash\s*=\s*\$2[\s\S]*FOR\s+UPDATE/i);
    expect(cteQuery!.sql).toMatch(/s\.session_version\s*=\s*u\.session_version/i);
    expect(cteQuery!.sql).toMatch(/must_change_password\s*=\s*FALSE/i);
    expect(cteQuery!.sql).toMatch(/session_version\s*=\s*session_version\s*\+\s*1/i);
    expect(cteQuery!.sql).toMatch(
      /upgraded_current_session\s+AS\s*\([\s\S]*UPDATE\s+user_sessions[\s\S]*SET\s+session_version\s*=\s*\(\s*SELECT\s+session_version\s+FROM\s+updated_user\s*\)[\s\S]*WHERE\s+token_hash\s*=\s*\$4[\s\S]*AND\s+user_id\s*=\s*\$1[\s\S]*AND\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+updated_user\s*\)[\s\S]*RETURNING\s+token_hash\s*\)/i
    );
    expect(cteQuery!.sql).toMatch(/DELETE\s+FROM\s+user_sessions[\s\S]*token_hash\s*<>\s*\$4/i);
    expect(cteQuery!.params).toEqual([31, oldHash, updatedHash, currentHash]);

    expect(redis.del).toHaveBeenCalledWith(`auth:sess:${currentHash}`);
    expect(store.has(`auth:sess:${currentHash}`)).toBe(false);
    expect(store.get(`auth:sess:${otherHash}`)).toBe(SESSION_REVOKED_MARKER);
    expect(store.get(`${USER_SESSION_VERSION_PREFIX}31`)).toBe("2");
  });

  it("rejects equivalent password when mustChangePassword is true (400) and rejects stale credentials when concurrent mutation fails FOR UPDATE guard (401)", async () => {
    const tempHash = await hashPassword("TempAdminPass123!");
    const queries: string[] = [];
    let mustChange = true;
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        queries.push(sql);
        if (/SELECT\s+password_hash,\s*must_change_password,\s*disabled_at/i.test(sql)) {
          return [{ password_hash: tempHash, must_change_password: mustChange, disabled_at: null }];
        }
        // Concurrent credential/session change -> locked_user empty
        return [{ user_updated: false, session_version: null, token_hashes: null }];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const samePwRes = await POST(
      makeReq({
        currentPassword: "TempAdminPass123!",
        newPassword: "TempAdminPass123!",
      })
    );
    expect(samePwRes.status).toBe(400);
    await expect(samePwRes.json()).resolves.toEqual({
      error: "新密码不能与当前临时密码相同",
    });
    expect(queries.some((sql) => /WITH\s+locked_user\s+AS/i.test(sql))).toBe(false);

    mustChange = false;
    const staleRes = await POST(
      makeReq({
        currentPassword: "TempAdminPass123!",
        newPassword: "BrandNewPassword1!",
      })
    );
    expect(staleRes.status).toBe(401);
    expect(staleRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(staleRes.json()).resolves.toEqual({
      error: "登录状态或凭据已变更，请重新登录",
    });
  });

  it("rate-limits sensitive password verification per account BEFORE querying DB", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.checkMeSensitivePasswordRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 42_000,
    });

    const res = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    await expect(res.json()).resolves.toEqual({
      error: "密码校验尝试过多，请稍后再试",
    });
    expect(mocks.checkMeSensitivePasswordRateLimit).toHaveBeenCalledWith(31);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("returns calm 503 when database is unavailable", async () => {
    mocks.getDb.mockReturnValueOnce(null);
    const res = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
