import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSessionToken } from "@/lib/auth-crypto";
import type { AuthUser } from "@/lib/account-types";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  after: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return { ...original, after: mocks.after };
});

import {
  AccountDbUnavailableError,
  buildSessionCookieOptions,
  clearSessionCookieOptions,
  createSession,
  evictSessionCaches,
  getSession,
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
  resolveSessionByToken,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeSessionByHash,
  SESSION_COOKIE_NAME,
} from "@/lib/auth-session";

function makeReq(cookieValue?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (cookieValue !== undefined) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${cookieValue}`;
  }
  return new NextRequest("http://localhost:3000/api/auth/me", { headers });
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "Alice_01",
    role: "member",
    mustChangePassword: false,
    hasEmail: true,
    emailMasked: "al***@qq.com",
    historyPaused: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRedis(overrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue("OK"),
    del: vi.fn().mockResolvedValue(1),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("auth-session", () => {
  it("returns visitor result with zero Redis or Neon queries when cookie is absent", async () => {
    const redis = makeRedis();
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    expect(await getSession(makeReq())).toEqual({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    expect(await getSession(makeReq(""))).toEqual({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    expect(redis.get).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it("reads valid sessions from Redis cache without querying Neon", async () => {
    const token = "raw-session-token-abc";
    const tokenHash = hashSessionToken(token);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();
    const redis = makeRedis({
      get: vi.fn().mockResolvedValue({
        userId: 7,
        username: "Alice_01",
        hasEmail: true,
        emailMasked: "al***@qq.com",
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
      }),
    });
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    const res = await getSession(makeReq(token));

    expect(redis.get).toHaveBeenCalledWith(`auth:sess:${tokenHash}`);
    expect(db.query).not.toHaveBeenCalled();
    expect(res).toEqual({
      user: makeUser(),
      tokenHash,
      refreshedCookieValue: null,
    });

    // Cached admin session preserves role & mustChangePassword
    const adminToken = "admin-cached-token";
    const adminHash = hashSessionToken(adminToken);
    redis.get.mockResolvedValueOnce({
      userId: 1,
      username: "admin",
      role: "admin",
      mustChangePassword: true,
      hasEmail: false,
      emailMasked: null,
      historyPaused: false,
      createdAt: "2026-10-01T00:00:00.000Z",
      expiresAt: future,
    });
    const adminRes = await resolveSessionByToken(adminToken);
    expect(adminRes.user).toEqual(
      makeUser({
        id: 1,
        username: "admin",
        role: "admin",
        mustChangePassword: true,
        hasEmail: false,
        emailMasked: null,
      })
    );
    expect(adminRes.tokenHash).toBe(adminHash);

    expect(await resolveSessionByToken(null)).toEqual({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    expect(await resolveSessionByToken("   ")).toEqual({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
  });

  it("falls back to Neon on Redis miss, fills cache capped at 600s, and throws 503 marker on Neon outage", async () => {
    const token = "raw-session-token-miss";
    const tokenHash = hashSessionToken(token);
    const futureSoon = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const redis = makeRedis({
      get: vi.fn().mockRejectedValue(new Error("redis blip")),
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getRedis.mockReturnValue(redis);

    const queries: string[] = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        queries.push(sql);
        return [
          {
            user_id: "7",
            username: "Alice_01",
            has_email: true,
            email: "alice@qq.com",
            history_paused: false,
            created_at: new Date("2026-10-01T00:00:00.000Z"),
            expires_at: new Date(futureSoon),
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await getSession(makeReq(token));
    expect(queries[0]).toMatch(/u\.disabled_at\s+IS\s+NULL/i);
    expect(queries[0]).toMatch(/u\.role/i);
    expect(queries[0]).toMatch(/u\.must_change_password/i);
    expect(res.user).toEqual(makeUser());

    expect(
      mapUserRowToAuthUser({
        id: 1,
        username: "admin",
        role: "admin",
        must_change_password: true,
        history_paused: false,
        created_at: "2026-10-01T00:00:00.000Z",
      })
    ).toMatchObject({
      role: "admin",
      mustChangePassword: true,
    });
    expect(
      mapUserRowToAuthUser({
        id: 2,
        username: "legacy",
        created_at: "2026-10-01T00:00:00.000Z",
      })
    ).toMatchObject({
      role: "member",
      mustChangePassword: false,
    });
    expect(res.tokenHash).toBe(tokenHash);
    expect(res.refreshedCookieValue).toBeNull();
    expect(redis.set).toHaveBeenCalledWith(
      `auth:sess:${tokenHash}`,
      expect.any(String),
      { ex: 600 }
    );

    // Redis miss + DB unavailable -> throws AccountDbUnavailableError
    redis.get.mockResolvedValueOnce(null);
    mocks.getDb.mockReturnValueOnce(null);
    await expect(getSession(makeReq(token))).rejects.toThrow(
      AccountDbUnavailableError
    );

    redis.get.mockResolvedValueOnce(null);
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("neon unavailable")),
    });
    await expect(getSession(makeReq(token))).rejects.toThrow(
      AccountDbUnavailableError
    );

    warnSpy.mockRestore();
  });

  it("performs sliding renewal when remaining session TTL is below 15 days", async () => {
    const token = "raw-session-token-renew";
    const tokenHash = hashSessionToken(token);
    const tenDaysLeft = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const renewedExpiry = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT/i.test(sql)) {
          return [
            {
              user_id: 7,
              username: "Alice_01",
              has_email: false,
              email: null,
              history_paused: false,
              created_at: "2026-10-01T00:00:00.000Z",
              expires_at: tenDaysLeft,
            },
          ];
        }
        return [{ expires_at: renewedExpiry }];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await getSession(makeReq(token));

    expect(res.user?.id).toBe(7);
    expect(res.tokenHash).toBe(tokenHash);
    expect(res.refreshedCookieValue).toBe(token);
    expect(queries.some((q) => /UPDATE\s+user_sessions/i.test(q.sql))).toBe(true);
    const cachedJson = JSON.parse(String(redis.set.mock.calls[0]?.[1]));
    expect(cachedJson.expiresAt).toBe(renewedExpiry);
  });

  it("creates hashed sessions, seeds Redis, schedules bounded cleanup, and revokes caches on logout/logout-all", async () => {
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/RETURNING\s+token_hash/i.test(sql) || /SELECT\s+token_hash/i.test(sql)) {
          return [{ token_hash: "h1" }, { token_hash: "h2" }];
        }
        return [];
      }),
    };

    const user = makeUser();
    const created = await createSession(db, user);

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.tokenHash).toBe(hashSessionToken(created.token));
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+user_sessions/i);
    expect(queries[0]!.params[0]).toBe(created.tokenHash);
    expect(queries[0]!.params).not.toContain(created.token);
    expect(redis.set).toHaveBeenCalledWith(
      `auth:sess:${created.tokenHash}`,
      expect.any(String),
      { ex: 600 }
    );
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await (mocks.after.mock.calls[0]![0] as () => Promise<void>)();
    expect(
      queries.some((q) => /DELETE\s+FROM\s+user_sessions[\s\S]*LIMIT\s+100/i.test(q.sql))
    ).toBe(true);

    await revokeSessionByHash(db, created.tokenHash);
    expect(redis.del).toHaveBeenCalledWith(`auth:sess:${created.tokenHash}`);

    await revokeAllUserSessions(db, 7);
    expect(redis.del).toHaveBeenCalledWith("auth:sess:h1", "auth:sess:h2");

    await invalidateUserSessionCaches(db, 7);
    expect(redis.del).toHaveBeenLastCalledWith("auth:sess:h1", "auth:sess:h2");

    const setOpts = buildSessionCookieOptions();
    expect(setOpts).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 2_592_000,
    });
    const clearOpts = clearSessionCookieOptions();
    expect(clearOpts).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
  });

  it("revokes other device sessions while preserving keepTokenHash and supports direct cache eviction", async () => {
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ token_hash: "other-1" }, { token_hash: "other-2" }]),
    };

    await revokeOtherUserSessions(db, 7, "keep-hash");
    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/DELETE\s+FROM\s+user_sessions[\s\S]*token_hash\s*<>\s*\$2/i),
      [7, "keep-hash"]
    );
    expect(redis.del).toHaveBeenCalledWith("auth:sess:other-1", "auth:sess:other-2");

    await evictSessionCaches(["h3", "h4"]);
    expect(redis.del).toHaveBeenLastCalledWith("auth:sess:h3", "auth:sess:h4");
  });
});
