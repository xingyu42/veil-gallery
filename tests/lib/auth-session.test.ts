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
  clearUserDisabledCache,
  createSession,
  evictSessionCaches,
  getSession,
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
  markSessionsRevoked,
  resetSessionCacheBypassForTests,
  resolveSessionByToken,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeSessionByHash,
  SESSION_COOKIE_NAME,
  SESSION_REVOKED_MARKER,
  SessionCreationRejectedError,
  USER_DISABLED_MARKER,
  USER_SESSION_VERSION_PREFIX,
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
  resetSessionCacheBypassForTests();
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
      get: vi.fn(async (key: string) => {
        if (key === `auth:sess:${tokenHash}`) {
          return {
            userId: 7,
            username: "Alice_01",
            hasEmail: true,
            emailMasked: "al***@qq.com",
            historyPaused: false,
            createdAt: "2026-10-01T00:00:00.000Z",
            expiresAt: future,
            sessionVersion: 1,
          };
        }
        return null;
      }),
    });
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    const res = await getSession(makeReq(token));

    expect(redis.get).toHaveBeenCalledWith(`auth:sess:${tokenHash}`);
    expect(redis.get).toHaveBeenCalledWith(`${USER_SESSION_VERSION_PREFIX}7`);
    expect(db.query).not.toHaveBeenCalled();
    expect(res).toEqual({
      user: makeUser(),
      tokenHash,
      refreshedCookieValue: null,
    });

    // Cached admin session preserves role & mustChangePassword
    const adminToken = "admin-cached-token";
    const adminHash = hashSessionToken(adminToken);
    redis.get.mockImplementation(async (key: string) => {
      if (key === `auth:sess:${adminHash}`) {
        return {
          userId: 1,
          username: "admin",
          role: "admin",
          mustChangePassword: true,
          hasEmail: false,
          emailMasked: null,
          historyPaused: false,
          createdAt: "2026-10-01T00:00:00.000Z",
          expiresAt: future,
          sessionVersion: 2,
        };
      }
      if (key === `${USER_SESSION_VERSION_PREFIX}1`) {
        return "2";
      }
      return null;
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
    expect(queries[0]).toMatch(/s\.session_version\s*=\s*u\.session_version/i);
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
      { ex: 600, nx: true }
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

  it("skips sliding renewal and renew locks when allowRenew is false (read-only server page checks)", async () => {
    const token = "raw-session-token-readonly";
    const tokenHash = hashSessionToken(token);
    const tenDaysLeft = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);

    // 1. Authoritative DB read path (used by resolveServerAdmin): must NOT UPDATE user_sessions
    const dbQueries: string[] = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        dbQueries.push(sql);
        return [
          {
            user_id: 1,
            username: "admin",
            role: "admin",
            must_change_password: false,
            has_email: false,
            email: null,
            history_paused: false,
            created_at: "2026-10-01T00:00:00.000Z",
            session_version: 2,
            expires_at: tenDaysLeft,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const dbRes = await resolveSessionByToken(token, {
      authoritative: true,
      allowRenew: false,
    });
    expect(dbRes.user?.role).toBe("admin");
    expect(dbRes.refreshedCookieValue).toBeNull();
    expect(dbQueries.some((sql) => /UPDATE\s+user_sessions/i.test(sql))).toBe(false);

    // 2. Redis cache hit path with allowRenew: false: must NOT acquire auth:renew:* lock or hit DB
    const cachedPayload = String(redis.set.mock.calls[0]?.[1]);
    redis.set.mockClear();
    redis.get.mockImplementation(async (key: string) =>
      key === `auth:sess:${tokenHash}` ? cachedPayload : null
    );
    dbQueries.length = 0;
    const cacheRes = await resolveSessionByToken(token, { allowRenew: false });
    expect(cacheRes.user?.role).toBe("admin");
    expect(cacheRes.tokenHash).toBe(tokenHash);
    expect(cacheRes.refreshedCookieValue).toBeNull();
    expect(dbQueries).toHaveLength(0);
    expect(
      redis.set.mock.calls.some(([key]) => String(key).startsWith("auth:renew:"))
    ).toBe(false);
  });

  it("creates hashed sessions, seeds Redis, schedules bounded cleanup, and revokes caches on logout/logout-all", async () => {
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/WITH\s+locked_user\s+AS/i.test(sql)) {
          return [{ token_hash: params[0], expires_at: params[2], session_version: 3 }];
        }
        if (/WITH\s+bumped_user\s+AS/i.test(sql)) {
          return [{ session_version: 4, token_hashes: ["h1", "h2"] }];
        }
        if (/SELECT\s+token_hash/i.test(sql)) {
          return [{ token_hash: "h1" }, { token_hash: "h2" }];
        }
        return [];
      }),
    };

    const user = makeUser();
    const created = await createSession(db, user);

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.tokenHash).toBe(hashSessionToken(created.token));
    expect(queries[0]!.sql).toMatch(/WITH\s+locked_user\s+AS/i);
    expect(queries[0]!.sql).toMatch(/FOR\s+UPDATE/i);
    expect(queries[0]!.sql).toMatch(
      /INSERT\s+INTO\s+user_sessions\s*\(\s*token_hash,\s*user_id,\s*expires_at,\s*session_version\s*\)[\s\S]*SELECT\s+\$1,\s*id,\s*\$3::timestamptz,\s*session_version[\s\S]*RETURNING\s+token_hash,\s*expires_at,\s*session_version/i
    );
    expect(queries[0]!.params[0]).toBe(created.tokenHash);
    expect(queries[0]!.params).not.toContain(created.token);
    expect(redis.set).toHaveBeenCalledWith(
      `auth:sess:${created.tokenHash}`,
      expect.any(String),
      { ex: 600, nx: true }
    );
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await (mocks.after.mock.calls[0]![0] as () => Promise<void>)();
    expect(
      queries.some((q) => /DELETE\s+FROM\s+user_sessions[\s\S]*LIMIT\s+100/i.test(q.sql))
    ).toBe(true);

    await revokeSessionByHash(db, created.tokenHash);
    expect(redis.set).toHaveBeenCalledWith(
      `auth:sess:${created.tokenHash}`,
      SESSION_REVOKED_MARKER,
      { ex: 600 }
    );

    await revokeAllUserSessions(db, 7);
    expect(redis.set).toHaveBeenCalledWith("auth:sess:h1", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
    expect(redis.set).toHaveBeenCalledWith("auth:sess:h2", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
    expect(redis.set).toHaveBeenCalledWith(`${USER_SESSION_VERSION_PREFIX}7`, "4", {
      ex: 660,
    });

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

  it("revokes other device sessions while preserving keepTokenHash and supports direct tombstone eviction", async () => {
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([
        { session_version: 5, token_hashes: ["other-1", "other-2"] },
      ]),
    };

    await revokeOtherUserSessions(db, 7, "keep-hash");
    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(
        /UPDATE\s+user_sessions[\s\S]*SET\s+session_version\s*=\s*\(\s*SELECT\s+session_version\s+FROM\s+bumped_user\s*\)[\s\S]*token_hash\s*=\s*\$2[\s\S]*DELETE\s+FROM\s+user_sessions[\s\S]*token_hash\s*<>\s*\$2/i
      ),
      [7, "keep-hash"]
    );
    expect(redis.del).toHaveBeenCalledWith("auth:sess:keep-hash");
    expect(redis.set).toHaveBeenCalledWith("auth:sess:other-1", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
    expect(redis.set).toHaveBeenCalledWith("auth:sess:other-2", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
    expect(redis.set).toHaveBeenCalledWith(`${USER_SESSION_VERSION_PREFIX}7`, "5", {
      ex: 660,
    });

    await evictSessionCaches(["h3", "h4"]);
    expect(redis.set).toHaveBeenCalledWith("auth:sess:h3", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
    expect(redis.set).toHaveBeenCalledWith("auth:sess:h4", SESSION_REVOKED_MARKER, {
      ex: 600,
    });
  });

  it("blocks revoked tombstones with zero DB hits and prevents concurrent stale DB reads from overwriting tombstones via NX", async () => {
    const token = "revoked-race-token";
    const tokenHash = hashSessionToken(token);
    const store = new Map<string, unknown>();
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown, opts?: { ex?: number; nx?: boolean }) => {
        if (opts?.nx && store.has(key)) {
          return null;
        }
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

    let resolveDbRead!: (rows: DbRow[]) => void;
    const db: DbClient = {
      query: vi.fn(
        () =>
          new Promise<DbRow[]>((resolve) => {
            resolveDbRead = resolve;
          })
      ),
    };
    mocks.getDb.mockReturnValue(db);

    // Request A starts DB fallback read before revocation
    const pendingRead = resolveSessionByToken(token);
    await Promise.resolve();

    // Concurrent revocation writes tombstone
    await markSessionsRevoked([tokenHash]);
    expect(store.get(`auth:sess:${tokenHash}`)).toBe(SESSION_REVOKED_MARKER);

    // Stale DB read resolves and attempts NX backfill -> must NOT overwrite tombstone
    resolveDbRead([
      {
        user_id: 7,
        username: "Alice_01",
        role: "member",
        must_change_password: false,
        has_email: false,
        email: null,
        history_paused: false,
        created_at: "2026-10-01T00:00:00.000Z",
        session_version: 1,
        expires_at: new Date(Date.now() + 25 * 86_400_000).toISOString(),
      },
    ]);
    await pendingRead;
    expect(store.get(`auth:sess:${tokenHash}`)).toBe(SESSION_REVOKED_MARKER);

    // Subsequent read sees tombstone and returns null with ZERO DB calls
    (db.query as ReturnType<typeof vi.fn>).mockClear();
    const afterRevoke = await resolveSessionByToken(token);
    expect(afterRevoke).toEqual({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    expect(db.query).not.toHaveBeenCalled();
  });

  it("verifies stale cached sessionVersion against DB (refreshing kept sessions without tombstone, tombstoning revoked ones), immediately rejects disabled users, and treats missing sessionVersion as cache miss", async () => {
    const token = "stale-version-token";
    const tokenHash = hashSessionToken(token);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();
    const store = new Map<string, unknown>([
      [
        `auth:sess:${tokenHash}`,
        JSON.stringify({
          userId: 7,
          username: "Alice_01",
          role: "member",
          mustChangePassword: false,
          hasEmail: false,
          emailMasked: null,
          historyPaused: false,
          createdAt: "2026-10-01T00:00:00.000Z",
          expiresAt: future,
          sessionVersion: 2,
        }),
      ],
      [`${USER_SESSION_VERSION_PREFIX}7`, "3"],
    ]);
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(
        async (key: string, val: unknown, opts?: { ex?: number; nx?: boolean }) => {
          if (opts?.nx && store.has(key)) {
            return null;
          }
          store.set(key, val);
          return "OK";
        }
      ),
      del: vi.fn(async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (store.delete(k)) count += 1;
        }
        return count;
      }),
    };
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([
        {
          user_id: 7,
          username: "Alice_01",
          role: "member",
          must_change_password: false,
          has_email: false,
          email: null,
          history_paused: false,
          created_at: "2026-10-01T00:00:00.000Z",
          session_version: 3,
          expires_at: future,
        },
      ]),
    };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    // 1. Kept session after password change (cached v2 < user-ver v3, DB confirms active at v3):
    //    must allow request, overwrite cache WITHOUT NX to v3, and NEVER write __REVOKED__ tombstone!
    const keptRes = await resolveSessionByToken(token);
    expect(keptRes.user?.id).toBe(7);
    expect(keptRes.tokenHash).toBe(tokenHash);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(store.get(`auth:sess:${tokenHash}`)).not.toBe(SESSION_REVOKED_MARKER);
    expect(JSON.parse(String(store.get(`auth:sess:${tokenHash}`)))).toMatchObject({
      userId: 7,
      sessionVersion: 3,
    });
    expect(redis.set).toHaveBeenCalledWith(
      `auth:sess:${tokenHash}`,
      expect.any(String),
      { ex: 600 }
    );

    // Subsequent call hits refreshed v3 Redis cache with zero DB queries
    (db.query as ReturnType<typeof vi.fn>).mockClear();
    const cachedAfterRefresh = await resolveSessionByToken(token);
    expect(cachedAfterRefresh.user?.id).toBe(7);
    expect(db.query).not.toHaveBeenCalled();

    // 2. Revoked session (cached v2 < user-ver v3, DB returns empty):
    //    must confirm via DB, write __REVOKED__ tombstone, and return null
    store.set(
      `auth:sess:${tokenHash}`,
      JSON.stringify({
        userId: 7,
        username: "Alice_01",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 2,
      })
    );
    (db.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    const staleRes = await resolveSessionByToken(token);
    expect(staleRes.user).toBeNull();
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(store.get(`auth:sess:${tokenHash}`)).toBe(SESSION_REVOKED_MARKER);

    // 3. Disabled user marker rejects cached session immediately with zero DB queries
    (db.query as ReturnType<typeof vi.fn>).mockClear();
    store.set(
      `auth:sess:${tokenHash}`,
      JSON.stringify({
        userId: 7,
        username: "Alice_01",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 99,
      })
    );
    store.set(`${USER_SESSION_VERSION_PREFIX}7`, USER_DISABLED_MARKER);
    const disabledRes = await resolveSessionByToken(token);
    expect(disabledRes.user).toBeNull();
    expect(db.query).not.toHaveBeenCalled();
    expect(store.get(`auth:sess:${tokenHash}`)).toBe(SESSION_REVOKED_MARKER);

    // clearUserDisabledCache updates marker to current version on unban
    await clearUserDisabledCache(7, 4);
    expect(store.get(`${USER_SESSION_VERSION_PREFIX}7`)).toBe("4");

    // Legacy cached payload without sessionVersion -> treated as miss -> falls back to DB
    store.set(`auth:sess:${tokenHash}`, {
      userId: 7,
      username: "Alice_01",
      expiresAt: future,
    });
    (db.query as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
    const missRes = await resolveSessionByToken(token);
    expect(missRes.user).toBeNull();
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("activates process-local read-cache bypass when revocation Redis writes fail and supports authoritative DB lookups", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const token = "bypass-token";
    const tokenHash = hashSessionToken(token);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();

    const redis = {
      get: vi.fn().mockResolvedValue({
        userId: 7,
        username: "Alice_01",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 1,
      }),
      set: vi.fn().mockRejectedValue(new Error("redis write down")),
      del: vi.fn().mockResolvedValue(1),
    };
    const db: DbClient = { query: vi.fn().mockResolvedValue([]) };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    // Authoritative lookup bypasses Redis even before any failure
    const authRes = await resolveSessionByToken(token, { authoritative: true });
    expect(authRes.user).toBeNull();
    expect(redis.get).not.toHaveBeenCalled();
    expect(db.query).toHaveBeenCalledTimes(1);

    // Revocation failure retries once (2 attempts) then activates local read-cache bypass
    await markSessionsRevoked([tokenHash]);
    expect(redis.set).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalled();

    // Subsequent non-authoritative lookup skips Redis and queries DB directly
    redis.get.mockClear();
    (db.query as ReturnType<typeof vi.fn>).mockClear();
    const afterFailure = await resolveSessionByToken(token);
    expect(afterFailure.user).toBeNull();
    expect(redis.get).not.toHaveBeenCalled();
    expect(db.query).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it("throws SessionCreationRejectedError without writing Redis when createSession CTE rejects stale password/session version", async () => {
    const redis = makeRedis();
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([]),
    };

    await expect(
      createSession(db, makeUser(), {
        expectedPasswordHash: "old-hash",
        expectedSessionVersion: 2,
      })
    ).rejects.toThrow(SessionCreationRejectedError);
    expect(redis.set).not.toHaveBeenCalled();
    expect(db.query).toHaveBeenCalledWith(
      expect.stringMatching(/password_hash\s*=\s*\$4[\s\S]*session_version\s*=\s*\$5[\s\S]*FOR\s+UPDATE/i),
      [expect.any(String), 7, expect.any(String), "old-hash", 2]
    );
  });
});
