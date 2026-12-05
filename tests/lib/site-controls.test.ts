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
      { ex: SITE_CONTROLS_CACHE_TTL_S }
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
      { ex: 60 }
    );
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

    const result = await setRegistrationPaused(db, true);
    expect(result).toEqual({ registrationPaused: true });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+sync_state/i);
    expect(queries[0]!.sql).toMatch(/ON\s+CONFLICT\s*\(key\)\s+DO\s+UPDATE/i);
    expect(queries[0]!.params).toEqual([
      SITE_CONTROLS_DB_KEY,
      JSON.stringify({ registrationPaused: true }),
    ]);

    expect(await getSiteControls(db)).toEqual({ registrationPaused: true });
    expect(db.query).toHaveBeenCalledTimes(1);

    // If Redis set fails, falls back to del without throwing
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    redis.set.mockRejectedValueOnce(new Error("redis readonly"));
    const reopened = await setRegistrationPaused(db, false);
    expect(reopened).toEqual({ registrationPaused: false });
    expect(redis.del).toHaveBeenCalledWith(SITE_CONTROLS_CACHE_KEY);
    warnSpy.mockRestore();
  });
});
