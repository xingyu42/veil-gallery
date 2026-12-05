import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

import {
  getSiteControls,
  isRegistrationPaused,
  parseSiteControlsValue,
  setRegistrationPaused,
  SITE_CONTROLS_CACHE_KEY,
  SITE_CONTROLS_CACHE_TTL_S,
  SITE_CONTROLS_DB_KEY,
  SITE_CONTROLS_LOCK_ID,
} from "@/lib/site-controls";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("site-controls", () => {
  it("exports parseSiteControlsValue handling JSON strings, objects, and invalid shapes safely", () => {
    expect(parseSiteControlsValue({ registrationPaused: true })).toEqual({
      registrationPaused: true,
    });
    expect(parseSiteControlsValue('{"registrationPaused":false}')).toEqual({
      registrationPaused: false,
    });
    expect(parseSiteControlsValue("{invalid")).toBeNull();
    expect(parseSiteControlsValue({ registrationPaused: "yes" })).toBeNull();
    expect(parseSiteControlsValue(null)).toBeNull();
  });

  it("returns cached registrationPaused immediately from Redis with zero Neon queries", async () => {
    const db: DbClient = { query: vi.fn() };
    const redis = {
      get: vi.fn().mockResolvedValue(JSON.stringify({ registrationPaused: true })),
      set: vi.fn(),
      del: vi.fn(),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getRedis.mockReturnValue(redis);

    const controls = await getSiteControls(db);
    expect(controls).toEqual({ registrationPaused: true });
    expect(redis.get).toHaveBeenCalledWith(SITE_CONTROLS_CACHE_KEY);
    expect(db.query).not.toHaveBeenCalled();

    redis.get.mockResolvedValueOnce({ registrationPaused: false });
    expect(await isRegistrationPaused()).toBe(false);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("queries sync_state on Redis miss, caches for 60s, and defaults false when row absent", async () => {
    const store = new Map<string, unknown>();
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown) => {
        store.set(key, val);
        return "OK";
      }),
      del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    };
    mocks.getRedis.mockReturnValue(redis);

    const dbWithRow: DbClient = {
      query: vi.fn(async (): Promise<DbRow[]> => [
        { value: { registrationPaused: true } },
      ]),
    };

    const first = await getSiteControls(dbWithRow);
    expect(first).toEqual({ registrationPaused: true });
    expect(dbWithRow.query).toHaveBeenCalledTimes(1);
    expect(dbWithRow.query).toHaveBeenCalledWith(
      expect.stringMatching(/SELECT\s+value\s+FROM\s+sync_state/i),
      [SITE_CONTROLS_DB_KEY]
    );
    expect(redis.set).toHaveBeenCalledWith(
      SITE_CONTROLS_CACHE_KEY,
      JSON.stringify({ registrationPaused: true }),
      { ex: SITE_CONTROLS_CACHE_TTL_S, nx: true }
    );
    expect(SITE_CONTROLS_CACHE_TTL_S).toBe(60);

    // Second read hits Redis cache without querying DB
    const second = await getSiteControls(dbWithRow);
    expect(second).toEqual({ registrationPaused: true });
    expect(dbWithRow.query).toHaveBeenCalledTimes(1);

    // Absent row defaults to { registrationPaused: false }
    store.clear();
    const dbEmpty: DbClient = {
      query: vi.fn().mockResolvedValue([]),
    };
    const emptyRes = await getSiteControls(dbEmpty);
    expect(emptyRes).toEqual({ registrationPaused: false });
    expect(redis.set).toHaveBeenLastCalledWith(
      SITE_CONTROLS_CACHE_KEY,
      JSON.stringify({ registrationPaused: false }),
      { ex: 60, nx: true }
    );
  });

  it("supports cacheOnly mode with zero Neon Postgres queries on Redis miss or error", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const redis = {
      get: vi.fn().mockResolvedValueOnce(null),
      set: vi.fn(),
    };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isRegistrationPaused(undefined, { cacheOnly: true })).toBe(false);
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();

    // Cache hit still works in cacheOnly mode
    redis.get.mockResolvedValueOnce(JSON.stringify({ registrationPaused: true }));
    expect(await isRegistrationPaused(db, { cacheOnly: true })).toBe(true);
    expect(db.query).not.toHaveBeenCalled();

    // Redis error returns false without touching DB
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    redis.get.mockRejectedValueOnce(new Error("redis down"));
    expect(await getSiteControls(db, { cacheOnly: true })).toEqual({
      registrationPaused: false,
    });
    expect(db.query).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("fails open to registrationPaused: false when Redis or DB is missing or errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    mocks.getRedis.mockReturnValue(null);
    mocks.getDb.mockReturnValue(null);
    expect(await getSiteControls()).toEqual({ registrationPaused: false });
    expect(await isRegistrationPaused(null)).toBe(false);

    const brokenRedis = {
      get: vi.fn().mockRejectedValue(new Error("redis down")),
      set: vi.fn().mockRejectedValue(new Error("redis write fail")),
    };
    mocks.getRedis.mockReturnValue(brokenRedis);

    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon timeout")),
    };
    expect(await getSiteControls(brokenDb)).toEqual({ registrationPaused: false });
    expect(await isRegistrationPaused(brokenDb)).toBe(false);

    // Redis throws on read, DB succeeds -> still returns DB value
    const healthyDb: DbClient = {
      query: vi.fn().mockResolvedValue([{ value: '{"registrationPaused":true}' }]),
    };
    expect(await getSiteControls(healthyDb)).toEqual({ registrationPaused: true });

    warnSpy.mockRestore();
  });

  it("setRegistrationPaused upserts sync_state and refreshes/invalidates Redis immediately", async () => {
    const store = new Map<string, unknown>([
      [SITE_CONTROLS_CACHE_KEY, JSON.stringify({ registrationPaused: false })],
    ]);
    const redis = {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: unknown) => {
        store.set(key, val);
        return "OK";
      }),
      del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    };
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };

    expect(SITE_CONTROLS_LOCK_ID).toBe(704200201);
    const result = await setRegistrationPaused(db, true);
    expect(result).toEqual({ registrationPaused: true });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200201\)/i);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+sync_state/i);
    expect(queries[0]!.sql).toMatch(/ON\s+CONFLICT\s*\(key\)\s+DO\s+UPDATE/i);
    expect(queries[0]!.params).toEqual([
      SITE_CONTROLS_DB_KEY,
      JSON.stringify({ registrationPaused: true }),
    ]);

    expect(await getSiteControls(db)).toEqual({ registrationPaused: true });
    expect(db.query).toHaveBeenCalledTimes(1);

    // Transactional audit mode embeds admin_audit_logs insert & trim in the same SQL statement
    queries.length = 0;
    const audited = await setRegistrationPaused(db, false, {
      audit: {
        actorUserId: 1,
        actorUsername: "admin",
        action: "registration.toggle",
        targetType: "site_controls",
        targetId: "site_controls",
        summary: "恢复开放新用户注册",
        metadata: { registrationPaused: false },
      },
    });
    expect(audited).toEqual({ registrationPaused: false });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200201\)/i);
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(queries[0]!.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(queries[0]!.params).toHaveLength(10);

    // If DB throws during transactional write, Redis is NOT updated
    redis.set.mockClear();
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("audit insert failed")),
    };
    await expect(
      setRegistrationPaused(brokenDb, true, {
        audit: {
          actorUserId: 1,
          actorUsername: "admin",
          action: "registration.toggle",
          targetType: "site_controls",
          targetId: "site_controls",
          summary: "暂停新用户注册",
          metadata: { registrationPaused: true },
        },
      })
    ).rejects.toThrow("audit insert failed");
    expect(redis.set).not.toHaveBeenCalled();

    // If Redis set fails, falls back to del without throwing
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    redis.set.mockRejectedValueOnce(new Error("redis readonly"));
    const reopened = await setRegistrationPaused(db, false);
    expect(reopened).toEqual({ registrationPaused: false });
    expect(redis.del).toHaveBeenCalledWith(SITE_CONTROLS_CACHE_KEY);
    warnSpy.mockRestore();
  });
});
