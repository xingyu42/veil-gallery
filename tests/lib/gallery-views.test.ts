import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/redis", () => ({ getRedis: mocks.getRedis }));

function recordingRedis() {
  const pipeline = {
    zincrby: vi.fn(),
    expire: vi.fn(),
    eval: vi.fn(),
    exec: vi.fn().mockResolvedValue([]),
  };
  return {
    pipeline: vi.fn(() => pipeline),
    pipelineCommands: pipeline,
  };
}

/**
 * Stateful in-memory Redis mock supporting ZSETs, hashes, KV strings with TTLs,
 * and evaluation of MERGE_INFO_SCRIPT / SAFE_ZINCRBY_FLOOR_SCRIPT.
 */
function statefulRedis() {
  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const kv = new Map<string, string>();
  const ttls = new Map<string, number>();

  function getZset(key: string): Map<string, number> {
    let z = zsets.get(key);
    if (!z) {
      z = new Map();
      zsets.set(key, z);
    }
    return z;
  }

  function execEval(script: string, keys: string[], args: string[]) {
    if (script.includes("ZSCORE")) {
      const key = keys[0]!;
      const member = args[0]!;
      const delta = Number(args[1]);
      const z = zsets.get(key);
      const cur = z?.get(member);
      if (cur === undefined) return 0;
      const next = cur + delta;
      if (next <= 0) {
        z!.delete(member);
        return 0;
      }
      z!.set(member, next);
      return 1;
    }
    if (script.includes("HEXISTS")) {
      const hashKey = keys[0]!;
      const member = args[0]!;
      let h = hashes.get(hashKey);
      if (!h) {
        h = new Map();
        hashes.set(hashKey, h);
      }
      if (h.has(member)) {
        return 0;
      }
      h.set(member, args[1]!);
      return 1;
    }
    if (script.includes("HGET")) {
      const hashKey = keys[0]!;
      const member = args[0]!;
      const incoming = JSON.parse(args[1]!) as Record<string, unknown>;
      let h = hashes.get(hashKey);
      if (!h) {
        h = new Map();
        hashes.set(hashKey, h);
      }
      const prevRaw = h.get(member);
      if (prevRaw) {
        const prev = JSON.parse(prevRaw) as Record<string, unknown>;
        if (incoming.cover_id == null && prev.cover_id != null) {
          incoming.cover_id = prev.cover_id;
        }
      }
      h.set(member, JSON.stringify(incoming));
      return 1;
    }
    return 0;
  }

  const redis = {
    zsets,
    hashes,
    kv,
    ttls,
    get: vi.fn(async (key: string) => {
      const v = kv.get(key);
      if (v === undefined) return null;
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    }),
    set: vi.fn(async (key: string, val: unknown, opts?: { ex?: number }) => {
      kv.set(key, typeof val === "string" ? val : JSON.stringify(val));
      if (opts?.ex) ttls.set(key, opts.ex);
      return "OK";
    }),
    hget: vi.fn(async (key: string, field: string) => {
      return hashes.get(key)?.get(field) ?? null;
    }),
    del: vi.fn(async (...keys: string[]) => {
      let deleted = 0;
      for (const k of keys) {
        if (kv.delete(k)) deleted++;
        if (hashes.delete(k)) deleted++;
      }
      return deleted;
    }),
    zrem: vi.fn(async (key: string, ...members: string[]) => {
      const z = zsets.get(key);
      if (!z) return 0;
      let removed = 0;
      for (const m of members) {
        if (z.delete(String(m))) removed++;
      }
      return removed;
    }),
    pipeline: vi.fn(() => {
      const ops: Array<() => unknown> = [];
      const p = {
        zincrby(key: string, delta: number, member: string) {
          ops.push(() => {
            const z = getZset(key);
            const next = (z.get(member) ?? 0) + delta;
            z.set(member, next);
            return next;
          });
          return p;
        },
        zrem(key: string, ...members: string[]) {
          ops.push(() => {
            const z = zsets.get(key);
            if (!z) return 0;
            let removed = 0;
            for (const m of members) {
              if (z.delete(String(m))) removed++;
            }
            return removed;
          });
          return p;
        },
        expire(key: string, ttl: number) {
          ops.push(() => {
            ttls.set(key, ttl);
            return 1;
          });
          return p;
        },
        eval(script: string, keys: string[], args: string[]) {
          ops.push(() => execEval(script, keys, args));
          return p;
        },
        set(key: string, val: unknown, opts?: { ex?: number }) {
          ops.push(() => {
            kv.set(key, typeof val === "string" ? val : JSON.stringify(val));
            if (opts?.ex) ttls.set(key, opts.ex);
            return "OK";
          });
          return p;
        },
        hset(key: string, entries: Record<string, string>) {
          ops.push(() => {
            let h = hashes.get(key);
            if (!h) {
              h = new Map();
              hashes.set(key, h);
            }
            for (const [f, v] of Object.entries(entries)) {
              h.set(f, String(v));
            }
            return Object.keys(entries).length;
          });
          return p;
        },
        hdel(key: string, ...fields: string[]) {
          ops.push(() => {
            const h = hashes.get(key);
            if (!h) return 0;
            let removed = 0;
            for (const f of fields) {
              if (h.delete(f)) removed++;
            }
            return removed;
          });
          return p;
        },
        del(...keys: string[]) {
          ops.push(() => {
            let deleted = 0;
            for (const k of keys) {
              if (kv.delete(k)) deleted++;
              if (hashes.delete(k)) deleted++;
            }
            return deleted;
          });
          return p;
        },
        async exec() {
          return ops.map((op) => op());
        },
      };
      return p;
    }),
  };
  return redis;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  mocks.getDb.mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("gallery info storage", () => {
  it("writes a gallery snapshot into the consolidated hash", async () => {
    const redis = recordingRedis();
    mocks.getRedis.mockReturnValue(redis);
    const { recordGalleryView } = await import("@/lib/gallery-views");

    await recordGalleryView({
      id: 10088,
      title: "Gallery title",
      coverId: 568250,
      category: "Category",
      imageCount: 72,
    });

    expect(redis.pipelineCommands.eval).toHaveBeenCalledWith(
      expect.stringContaining("cjson.decode"),
      ["gallery:info"],
      ["10088", expect.any(String)]
    );
    const payload = JSON.parse(
      redis.pipelineCommands.eval.mock.calls[0]?.[2]?.[1]
    );
    expect(payload).toEqual({
      title: "Gallery title",
      cover_id: 568250,
      category: "Category",
      image_count: 72,
      updated_at: expect.any(String),
    });
  });

  it("does not overwrite a stored cover with zero", async () => {
    const redis = recordingRedis();
    mocks.getRedis.mockReturnValue(redis);
    const { recordGalleryView } = await import("@/lib/gallery-views");

    await recordGalleryView({
      id: 10088,
      title: "Gallery title",
      coverId: 0,
      category: null,
      imageCount: 72,
    });

    const payload = JSON.parse(
      redis.pipelineCommands.eval.mock.calls[0]?.[2]?.[1]
    );
    expect(payload).not.toHaveProperty("cover_id");
  });

  it("loads ranked snapshots from the consolidated hash only", async () => {
    const boardPipeline = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([2, ["10088", "10089"]]),
    };
    const hmget = vi.fn().mockResolvedValue({
      "10088": {
        title: "First",
        cover_id: 501,
        category: "A",
        image_count: 12,
        updated_at: "2026-08-22T00:00:00.000Z",
      },
      "10089": {
        title: "Second",
        cover_id: 502,
        category: "B",
        image_count: 24,
        updated_at: "2026-08-22T01:00:00.000Z",
      },
    });
    const redis = {
      pipeline: vi.fn(() => boardPipeline),
      hmget,
      hgetall: vi.fn(),
    };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue({ query: vi.fn().mockResolvedValue([]) });
    const { getPopularGalleries } = await import("@/lib/gallery-views");

    const page = await getPopularGalleries({ window: "all", limit: 2 });

    expect(hmget).toHaveBeenCalledWith("gallery:info", "10088", "10089");
    expect(redis.hgetall).not.toHaveBeenCalled();
    expect(page.items.map((item) => item.id)).toEqual([10088, 10089]);
  });

  it("filters hidden members via smismember and advances next_offset", async () => {
    const boardPipeline = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([3, ["10088", "10089", "10090"]]),
    };
    const smismember = vi.fn().mockResolvedValue([0, 1, 0]);
    const hmget = vi.fn().mockResolvedValue({
      "10088": {
        title: "Visible 1",
        cover_id: 501,
        category: "A",
        image_count: 12,
        updated_at: "2026-08-22T00:00:00.000Z",
      },
      "10090": {
        title: "Visible 2",
        cover_id: 503,
        category: "C",
        image_count: 16,
        updated_at: "2026-08-22T02:00:00.000Z",
      },
    });
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline),
      smismember,
      hmget,
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
    });
    const { getPopularGalleries } = await import("@/lib/gallery-views");

    const page = await getPopularGalleries({ window: "all", limit: 2, offset: 0 });
    expect(smismember).toHaveBeenCalledWith("gallery:hidden", [
      "10088",
      "10089",
      "10090",
    ]);
    expect(hmget).toHaveBeenCalledWith("gallery:info", "10088", "10090");
    expect(page.items.map((item) => item.id)).toEqual([10088, 10090]);
    expect(page.next_offset).toBe(3);
    expect(page.has_next).toBe(false);
  });

  it("skips hmget cleanly when all ranked members are hidden", async () => {
    const boardPipeline = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([2, ["10089", "10091"]]),
    };
    const smismember = vi.fn().mockResolvedValue([1, 1]);
    const hmget = vi.fn();
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline),
      smismember,
      hmget,
    });
    const { getPopularGalleries } = await import("@/lib/gallery-views");

    const allHiddenPage = await getPopularGalleries({ window: "all", limit: 2 });
    expect(allHiddenPage.items).toEqual([]);
    expect(hmget).not.toHaveBeenCalled();
  });

  it("fails closed when smismember throws and DB is unavailable", async () => {
    const boardPipeline = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([1, ["10088"]]),
    };
    const smismember = vi.fn().mockRejectedValue(new Error("redis err"));
    const hmget = vi.fn().mockResolvedValue({
      "10088": {
        title: "Visible 1",
        cover_id: 501,
        category: "A",
        image_count: 12,
        updated_at: "2026-08-22T00:00:00.000Z",
      },
    });
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline),
      smismember,
      hmget,
    });
    const { getPopularGalleries } = await import("@/lib/gallery-views");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fallbackPage = await getPopularGalleries({ window: "all", limit: 2 });
    expect(fallbackPage.items).toEqual([]);
    warnSpy.mockRestore();
  });

  it("filters hidden galleries via authoritative DB even if Redis removal/set sync previously failed", async () => {
    const boardPipeline = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([2, ["10088", "10089"]]),
    };
    const smismember = vi.fn().mockResolvedValue([0, 0]);
    const hmget = vi.fn().mockResolvedValue({
      "10088": {
        title: "Visible 1",
        cover_id: 501,
        category: "A",
        image_count: 12,
        updated_at: "2026-08-22T00:00:00.000Z",
      },
      "10089": {
        title: "Hidden In DB Only",
        cover_id: 502,
        category: "B",
        image_count: 24,
        updated_at: "2026-08-22T01:00:00.000Z",
      },
    });
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline),
      smismember,
      hmget,
      mget: vi.fn().mockResolvedValue(["visible", "visible"]),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
    });
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ id: 10089 }]),
    };
    mocks.getDb.mockReturnValue(db);

    const { getPopularGalleries } = await import("@/lib/gallery-views");
    const page = await getPopularGalleries({ window: "all", limit: 2, offset: 0 });

    expect(db.query).toHaveBeenCalledWith(
      "SELECT id FROM galleries WHERE id = ANY($1::int[]) AND hidden_at IS NOT NULL",
      [[10088, 10089]]
    );
    expect(hmget).toHaveBeenCalledWith("gallery:info", "10088");
    expect(page.items.map((item) => item.id)).toEqual([10088]);
    expect(smismember).not.toHaveBeenCalled();
  });
});

describe("like counts & composite popularity score", () => {
  it("caches gallery like counts for 300s on miss and serves subsequent hits with zero DB queries", async () => {
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ count: 14 }]),
    };
    const { GALLERY_LIKES_CACHE_TTL_S, getGalleryLikeCount } = await import(
      "@/lib/gallery-views"
    );

    expect(GALLERY_LIKES_CACHE_TTL_S).toBe(300);

    expect(await getGalleryLikeCount(db, 447)).toBe(14);
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(redis.ttls.get("gallery:likes:447")).toBe(300);

    expect(await getGalleryLikeCount(null, 447)).toBe(14);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("treats a cached zero like count as a cache hit without querying DB", async () => {
    const redis = statefulRedis();
    await redis.set("gallery:likes:448", 0, { ex: 300 });
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ count: 99 }]),
    };
    const { getGalleryLikeCount } = await import("@/lib/gallery-views");

    expect(await getGalleryLikeCount(db, 448)).toBe(0);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("invalidates cached like counts and reports false on invalid ID or Redis delete error", async () => {
    const redis = statefulRedis();
    await redis.set("gallery:likes:447", 14, { ex: 300 });
    mocks.getRedis.mockReturnValue(redis);
    const { invalidateGalleryLikeCount } = await import("@/lib/gallery-views");

    expect(await invalidateGalleryLikeCount(447)).toBe(true);
    expect(redis.kv.has("gallery:likes:447")).toBe(false);
    expect(await invalidateGalleryLikeCount(0)).toBe(false);

    mocks.getRedis.mockReturnValueOnce(null);
    expect(await invalidateGalleryLikeCount(447)).toBe(true);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    redis.del.mockRejectedValueOnce(new Error("redis del fail"));
    expect(await invalidateGalleryLikeCount(447)).toBe(false);
    warnSpy.mockRestore();
  });

  it("throws AccountDbUnavailableError on like count cache miss when DB is null or fails", async () => {
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);
    const { AccountDbUnavailableError } = await import("@/lib/auth-session");
    const { getGalleryLikeCount } = await import("@/lib/gallery-views");

    await expect(getGalleryLikeCount(null, 447)).rejects.toThrow(
      AccountDbUnavailableError
    );

    const failingDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("connection lost")),
    };
    await expect(getGalleryLikeCount(failingDb, 447)).rejects.toThrow(
      AccountDbUnavailableError
    );
  });

  it("applies +5 composite popularity score across all/day/week/month boards and clears likes cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    await redis.set("gallery:likes:447", 3, { ex: 300 });
    mocks.getRedis.mockReturnValue(redis);

    const {
      LIKE_WEIGHT,
      PV_WEIGHT,
      applyGalleryLikeScore,
      recordGalleryView,
    } = await import("@/lib/gallery-views");

    expect(PV_WEIGHT).toBe(1);
    expect(LIKE_WEIGHT).toBe(5);

    await recordGalleryView({
      id: 447,
      title: "Original Title",
      coverId: 9001,
      category: "Cat",
      imageCount: 70,
    });
    await applyGalleryLikeScore(7, 447);

    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(6);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(6);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("447")).toBe(6);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("447")).toBe(6);
    expect(redis.kv.has("gallery:likes:447")).toBe(false);
  });

  it("preserves an existing gallery:info snapshot on like even when incoming metadata differs or is blank", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { applyGalleryLikeScore, recordGalleryView } = await import(
      "@/lib/gallery-views"
    );

    await recordGalleryView({
      id: 447,
      title: "Original Title",
      coverId: 9001,
      category: "Cat",
      imageCount: 70,
    });

    const beforeRaw = redis.hashes.get("gallery:info")!.get("447")!;
    await applyGalleryLikeScore(8, 447, {
      title: "Different Title",
      coverId: 9999,
      category: "Other",
      imageCount: 99,
    });
    expect(redis.hashes.get("gallery:info")!.get("447")).toBe(beforeRaw);

    await applyGalleryLikeScore(8, 447, { title: "   ", coverId: 0 });
    expect(JSON.parse(redis.hashes.get("gallery:info")!.get("447")!)).toMatchObject({
      title: "Original Title",
      cover_id: 9001,
    });
  });

  it("populates gallery:info on like for an unviewed gallery when a valid snapshot is supplied", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { applyGalleryLikeScore } = await import("@/lib/gallery-views");

    await applyGalleryLikeScore(8, 500, {
      title: "New Gallery",
      coverId: 5001,
      category: "Art",
      imageCount: 20,
    });
    expect(JSON.parse(redis.hashes.get("gallery:info")!.get("500")!)).toMatchObject({
      title: "New Gallery",
      cover_id: 5001,
      category: "Art",
      image_count: 20,
    });
  });

  it("rolls back same-window scores safely with floor clamping, ZREM at zero, and no same-day window lock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      SAFE_ZINCRBY_FLOOR_SCRIPT,
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    expect(SAFE_ZINCRBY_FLOOR_SCRIPT).toContain("ZSCORE");
    expect(SAFE_ZINCRBY_FLOOR_SCRIPT).toContain("ZREM");
    expect(SAFE_ZINCRBY_FLOOR_SCRIPT).toContain("ZADD");

    await recordGalleryView({
      id: 447,
      title: "T",
      coverId: 1,
      category: null,
      imageCount: 10,
    });
    await applyGalleryLikeScore(7, 447, undefined, {
      createdAt: "2026-12-06T01:00:00.000Z",
    });

    await applyGalleryLikeScore(7, 448, undefined, {
      createdAt: "2026-12-06T01:30:00.000Z",
    });

    await recordGalleryView({
      id: 449,
      title: "T2",
      coverId: 2,
      category: null,
      imageCount: 10,
    });
    await recordGalleryView({
      id: 449,
      title: "T2",
      coverId: 2,
      category: null,
      imageCount: 10,
    });

    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-06T01:00:00.000Z" },
      { userId: 7, galleryId: 448, createdAt: new Date("2026-12-06T01:30:00.000Z") },
      { userId: 7, galleryId: 449, createdAt: "2026-12-06T01:45:00.000Z" },
    ]);

    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(1);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(1);
    expect(redis.zsets.get("gallery:pv")?.has("448")).toBe(false);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.has("448")).toBe(false);
    expect(redis.zsets.get("gallery:pv")?.get("449")).toBe(2);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("449")).toBe(2);
    expect(redis.kv.has("like:window_lock:7:447")).toBe(false);
  });

  it("locks today's day window on cross-day unlike so same-day re-like/unlike cannot farm or erode other members' scores", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { applyGalleryLikeScore, rollbackGalleryLikeScores } = await import(
      "@/lib/gallery-views"
    );

    vi.setSystemTime(new Date("2026-12-05T14:00:00.000Z"));
    await applyGalleryLikeScore(7, 447);
    vi.setSystemTime(new Date("2026-12-06T01:00:00.000Z"));
    await applyGalleryLikeScore(99, 447);

    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(10);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("447")).toBe(10);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("447")).toBe(10);

    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-05T14:00:00.000Z" },
    ]);

    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("447")).toBe(5);
    expect(redis.ttls.get("like:window_lock:7:447")).toBe(62 * 86_400);

    await applyGalleryLikeScore(7, 447);
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(10);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("447")).toBe(10);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("447")).toBe(10);

    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-06T01:00:00.000Z" },
    ]);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("447")).toBe(5);
  });

  it("allows scoring on new day/week windows after a prior window lock and clears locks on recordWindowLock: false rollback", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { applyGalleryLikeScore, rollbackGalleryLikeScores } = await import(
      "@/lib/gallery-views"
    );

    vi.setSystemTime(new Date("2026-12-05T14:00:00.000Z"));
    await applyGalleryLikeScore(7, 447);
    vi.setSystemTime(new Date("2026-12-06T01:00:00.000Z"));
    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-05T14:00:00.000Z" },
    ]);
    expect(redis.kv.has("like:window_lock:7:447")).toBe(true);

    vi.setSystemTime(new Date("2026-12-07T01:00:00.000Z"));
    await applyGalleryLikeScore(7, 447);
    expect(redis.zsets.get("gallery:pv:day:2026-12-07")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:week:2026-W50")?.get("447")).toBe(5);

    await rollbackGalleryLikeScores(
      [{ userId: 7, galleryId: 447, createdAt: "2026-12-07T01:00:00.000Z" }],
      { recordWindowLock: false }
    );
    expect(redis.zsets.get("gallery:pv:day:2026-12-07")?.has("447")).toBe(false);
    expect(redis.kv.has("like:window_lock:7:447")).toBe(false);
  });

  it("aligns applyGalleryLikeScore windows to DB createdAt across midnight and writes a revoked watermark on rollback", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    vi.setSystemTime(new Date("2026-12-05T16:00:01.000Z"));
    await applyGalleryLikeScore(7, 447, undefined, {
      createdAt: "2026-12-05T15:59:59.000Z",
    });
    expect(redis.zsets.get("gallery:pv:day:2026-12-05")?.get("447")).toBe(5);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.has("447") ?? false).toBe(false);
    const receipt = JSON.parse(redis.kv.get("gallery:like:applied:7:447")!);
    expect(receipt).toMatchObject({
      createdAtMs: Date.parse("2026-12-05T15:59:59.000Z"),
      all: true,
      windows: [
        "gallery:pv:day:2026-12-05",
        "gallery:pv:week:2026-W49",
        "gallery:pv:month:2026-12",
      ],
    });
    expect(redis.ttls.get("gallery:like:applied:7:447")).toBe(366 * 86_400);

    await recordGalleryView({
      id: 447,
      title: "T",
      coverId: 1,
      category: null,
      imageCount: 10,
    });
    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-05T15:59:59.000Z" },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(1);
    expect(redis.zsets.get("gallery:pv:day:2026-12-05")?.has("447") ?? false).toBe(false);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("447")).toBe(1);
    expect(redis.kv.has("gallery:like:applied:7:447")).toBe(false);
    expect(redis.kv.get("gallery:like:revoked:7:447")).toBe(
      String(Date.parse("2026-12-05T15:59:59.000Z"))
    );
    expect(redis.ttls.get("gallery:like:revoked:7:447")).toBe(300);
  });

  it("skips delayed out-of-order applyGalleryLikeScore when createdAt is at or before the revoked watermark", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    vi.setSystemTime(new Date("2026-12-05T16:00:01.000Z"));
    await applyGalleryLikeScore(7, 447, undefined, {
      createdAt: "2026-12-05T15:59:59.000Z",
    });
    await recordGalleryView({
      id: 447,
      title: "T",
      coverId: 1,
      category: null,
      imageCount: 10,
    });
    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 447, createdAt: "2026-12-05T15:59:59.000Z" },
    ]);

    await applyGalleryLikeScore(7, 447, undefined, {
      createdAt: "2026-12-05T15:59:59.000Z",
    });
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(1);
    expect(redis.kv.has("gallery:like:applied:7:447")).toBe(false);
  });

  it("records __FAILED__ when apply pipeline throws and skips score deduction on subsequent rollback", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    vi.setSystemTime(new Date("2026-12-05T16:00:01.000Z"));
    await recordGalleryView({
      id: 449,
      title: "View Only",
      coverId: 2,
      category: null,
      imageCount: 10,
    });
    await recordGalleryView({
      id: 449,
      title: "View Only",
      coverId: 2,
      category: null,
      imageCount: 10,
    });
    await redis.set("gallery:likes:449", 1, { ex: 300 });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    redis.pipeline.mockImplementationOnce(() => ({
      zincrby: vi.fn().mockReturnThis(),
      zrem: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      eval: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      hset: vi.fn().mockReturnThis(),
      hdel: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi.fn().mockRejectedValue(new Error("redis pipeline failed")),
    }));
    await applyGalleryLikeScore(8, 449, undefined, {
      createdAt: "2026-12-05T16:00:01.000Z",
    });
    errSpy.mockRestore();

    expect(redis.kv.get("gallery:like:applied:8:449")).toBe("__FAILED__");
    expect(redis.zsets.get("gallery:pv")?.get("449")).toBe(2);

    await rollbackGalleryLikeScores([
      { userId: 8, galleryId: 449, createdAt: "2026-12-05T16:00:01.000Z" },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("449")).toBe(2);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("449")).toBe(2);
    expect(redis.kv.has("gallery:like:applied:8:449")).toBe(false);
    expect(redis.kv.has("gallery:likes:449")).toBe(false);
  });

  it("skips ZSET deduction for recent likes without an applied receipt and blocks delayed apply via revoked watermark", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    for (let i = 0; i < 10; i += 1) {
      await recordGalleryView({
        id: 550,
        title: "Popular Target",
        coverId: 5501,
        category: "Cat",
        imageCount: 20,
      });
    }
    await redis.set("gallery:likes:550", 1, { ex: 300 });
    expect(redis.zsets.get("gallery:pv")?.get("550")).toBe(10);

    await rollbackGalleryLikeScores([
      { userId: 12, galleryId: 550, createdAt: "2026-12-06T01:59:58.000Z" },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("550")).toBe(10);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("550")).toBe(10);
    expect(redis.kv.has("gallery:likes:550")).toBe(false);
    expect(redis.kv.get("gallery:like:revoked:12:550")).toBe(
      String(Date.parse("2026-12-06T01:59:58.000Z"))
    );

    await applyGalleryLikeScore(12, 550, undefined, {
      createdAt: "2026-12-06T01:59:58.000Z",
    });
    expect(redis.zsets.get("gallery:pv")?.get("550")).toBe(10);
  });

  it("ignores a delayed rollback for an older like when a newer re-like receipt is active", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    for (let i = 0; i < 10; i += 1) {
      await recordGalleryView({
        id: 550,
        title: "Popular Target",
        coverId: 5501,
        category: "Cat",
        imageCount: 20,
      });
    }

    await applyGalleryLikeScore(12, 550, undefined, {
      createdAt: "2026-12-06T02:00:00.000Z",
    });
    expect(redis.zsets.get("gallery:pv")?.get("550")).toBe(15);
    const newerReceiptBefore = redis.kv.get("gallery:like:applied:12:550");
    expect(newerReceiptBefore).toBeDefined();

    await rollbackGalleryLikeScores([
      { userId: 12, galleryId: 550, createdAt: "2026-12-06T01:59:55.000Z" },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("550")).toBe(15);
    expect(redis.kv.get("gallery:like:applied:12:550")).toBe(newerReceiptBefore);
  });
});

describe("admin popular board controls", () => {
  it("removes a gallery from a single popular window without touching other windows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { recordGalleryView, removeGalleryFromPopular } = await import(
      "@/lib/gallery-views"
    );

    await recordGalleryView({
      id: 447,
      title: "Gallery 447",
      coverId: 9001,
      category: "Cat",
      imageCount: 70,
    });

    await expect(removeGalleryFromPopular(447, "day")).resolves.toEqual({
      ok: true,
    });
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.has("447")).toBe(false);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.has("447")).toBe(true);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.has("447")).toBe(true);
    expect(redis.zsets.get("gallery:pv")?.has("447")).toBe(true);
  });

  it("removes a gallery from all four popular windows when scope is all_windows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));

    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { recordGalleryView, removeGalleryFromPopular } = await import(
      "@/lib/gallery-views"
    );

    await recordGalleryView({
      id: 448,
      title: "Gallery 448",
      coverId: 9002,
      category: "Cat",
      imageCount: 50,
    });

    await expect(removeGalleryFromPopular(448, "all_windows")).resolves.toEqual({
      ok: true,
    });
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.has("448")).toBe(false);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.has("448")).toBe(false);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.has("448")).toBe(false);
    expect(redis.zsets.get("gallery:pv")?.has("448")).toBe(false);
  });

  it("reports structured failures from removeGalleryFromPopular on missing Redis, invalid ID, or pipeline error", async () => {
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const { removeGalleryFromPopular } = await import("@/lib/gallery-views");

    mocks.getRedis.mockReturnValueOnce(null);
    await expect(removeGalleryFromPopular(447, "all")).resolves.toEqual({
      ok: false,
      reason: "unconfigured",
    });
    await expect(removeGalleryFromPopular(0, "all")).resolves.toEqual({
      ok: false,
      reason: "invalid",
    });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    redis.pipeline.mockImplementationOnce(() => ({
      zincrby: vi.fn().mockReturnThis(),
      zrem: vi.fn().mockReturnThis(),
      expire: vi.fn().mockReturnThis(),
      eval: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      hset: vi.fn().mockReturnThis(),
      hdel: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi.fn().mockRejectedValue(new Error("redis timeout")),
    }));
    await expect(removeGalleryFromPopular(447, "all")).resolves.toEqual({
      ok: false,
      reason: "redis_error",
    });
    errSpy.mockRestore();
  });

  it("records clear watermarks on all_windows removal so unliking pre-clear likes preserves post-clear views", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      removeGalleryFromPopular,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    const oldLikeTime = "2026-12-06T02:00:00.000Z";
    vi.setSystemTime(new Date(oldLikeTime));
    await applyGalleryLikeScore(7, 600, undefined, { createdAt: oldLikeTime });
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(5);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("600")).toBe(5);

    const clearTime = "2026-12-06T02:05:00.000Z";
    vi.setSystemTime(new Date(clearTime));
    await expect(removeGalleryFromPopular(600, "all_windows")).resolves.toEqual({
      ok: true,
    });
    for (const scope of ["all", "day:2026-12-06", "week:2026-W49", "month:2026-12"]) {
      const key = `gallery:popular:cleared:${scope}:600`;
      expect(redis.kv.get(key)).toBe(
        String(Date.parse(clearTime))
      );
      expect(redis.ttls.get(key)).toBe(366 * 86_400);
    }

    vi.setSystemTime(new Date("2026-12-06T02:10:00.000Z"));
    for (let i = 0; i < 3; i += 1) {
      await recordGalleryView({
        id: 600,
        title: "Fresh Views",
        coverId: 6001,
        category: "Cat",
        imageCount: 10,
      });
    }
    await redis.set("gallery:likes:600", 1, { ex: 300 });
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("600")).toBe(3);

    vi.setSystemTime(new Date("2026-12-06T02:15:00.000Z"));
    await rollbackGalleryLikeScores([
      { userId: 7, galleryId: 600, createdAt: oldLikeTime },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("600")).toBe(3);
    expect(redis.kv.has("gallery:likes:600")).toBe(false);
    expect(redis.kv.has("gallery:like:applied:7:600")).toBe(false);
  });

  it("rolls back post-clear likes normally after an all_windows removal", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      removeGalleryFromPopular,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    vi.setSystemTime(new Date("2026-12-06T02:05:00.000Z"));
    await removeGalleryFromPopular(600, "all_windows");

    vi.setSystemTime(new Date("2026-12-06T02:10:00.000Z"));
    for (let i = 0; i < 3; i += 1) {
      await recordGalleryView({
        id: 600,
        title: "Fresh Views",
        coverId: 6001,
        category: "Cat",
        imageCount: 10,
      });
    }

    const newLikeTime = "2026-12-06T02:20:00.000Z";
    vi.setSystemTime(new Date(newLikeTime));
    await applyGalleryLikeScore(8, 600, undefined, { createdAt: newLikeTime });
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(8);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("600")).toBe(8);

    vi.setSystemTime(new Date("2026-12-06T02:25:00.000Z"));
    await rollbackGalleryLikeScores([
      { userId: 8, galleryId: 600, createdAt: newLikeTime },
    ]);
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("600")).toBe(3);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("600")).toBe(3);
  });

  it("applies single-window clear watermarks only to the cleared window during pre-clear unlike", async () => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);

    const {
      applyGalleryLikeScore,
      recordGalleryView,
      removeGalleryFromPopular,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    const like601Time = "2026-12-06T02:30:00.000Z";
    vi.setSystemTime(new Date(like601Time));
    await applyGalleryLikeScore(9, 601, undefined, { createdAt: like601Time });
    vi.setSystemTime(new Date("2026-12-06T02:35:00.000Z"));
    await removeGalleryFromPopular(601, "day");
    await recordGalleryView({
      id: 601,
      title: "Day Cleared Only",
      coverId: 6011,
      category: null,
      imageCount: 5,
    });

    await rollbackGalleryLikeScores([
      { userId: 9, galleryId: 601, createdAt: like601Time },
    ]);
    expect(redis.zsets.get("gallery:pv:day:2026-12-06")?.get("601")).toBe(1);
    expect(redis.zsets.get("gallery:pv")?.get("601")).toBe(1);
    expect(redis.zsets.get("gallery:pv:week:2026-W49")?.get("601")).toBe(1);
    expect(redis.zsets.get("gallery:pv:month:2026-12")?.get("601")).toBe(1);
  });

  it.each([false, true])("rolls back historical scores after clearing only current boards (legacy markers: %s)", async (legacy) => {
    vi.useFakeTimers();
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);
    const { applyGalleryLikeScore, recordGalleryView, removeGalleryFromPopular, rollbackGalleryLikeScores } =
      await import("@/lib/gallery-views");
    const view = { id: 600, title: "Gallery", coverId: 1, category: null, imageCount: 10 };
    const createdAt = "2026-11-29T02:00:00.000Z";
    vi.setSystemTime(new Date(createdAt));
    await recordGalleryView(view);
    await applyGalleryLikeScore(7, 600);

    vi.setSystemTime(new Date("2026-12-07T02:00:00.000Z"));
    await removeGalleryFromPopular(600, "all_windows");
    if (legacy) {
      for (const scope of ["day:2026-12-07", "week:2026-W50", "month:2026-12"]) {
        const key = `gallery:popular:cleared:${scope}:600`;
        await redis.set(`gallery:popular:cleared:${scope.split(":")[0]}:600`, redis.kv.get(key));
        await redis.del(key);
      }
    }
    await recordGalleryView(view);
    await rollbackGalleryLikeScores([{ userId: 7, galleryId: 600, createdAt }]);

    for (const key of ["day:2026-11-29", "week:2026-W48", "month:2026-11",
      "day:2026-12-07", "week:2026-W50", "month:2026-12"]) {
      expect(redis.zsets.get(`gallery:pv:${key}`)?.get("600")).toBe(1);
    }
    expect(redis.zsets.get("gallery:pv")?.get("600")).toBe(1);
  });

  it("getPopularBoardWithScores parses flat alternating zrange scores and merges gallery:info, user_likes, and DB metadata", async () => {
    const boardPipeline1 = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([2, ["447", 42, "448", "15"]]),
    };
    const hmget1 = vi.fn().mockResolvedValue({
      "447": JSON.stringify({
        title: "Gallery 447",
        category: "CatA",
        cover_id: 9001,
        image_count: 70,
      }),
      "448": null,
    });
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline1),
      hmget: hmget1,
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/FROM\s+user_likes/i.test(sql)) {
          return [{ gallery_id: 447, count: 6 }];
        }
        return [
          {
            id: 447,
            title: "Gallery 447 Refreshed",
            category: "CatA",
            cover_image_id: 9001,
            image_count: 72,
            is_hidden: false,
          },
          {
            id: 448,
            title: "Gallery 448 DB",
            category: "CatB",
            cover_image_id: 9002,
            image_count: 30,
            is_hidden: true,
          },
        ];
      }),
    };

    const { getPopularBoardWithScores } = await import("@/lib/gallery-views");
    const res1 = await getPopularBoardWithScores(db, "day", 200);

    expect(boardPipeline1.zrange).toHaveBeenCalledWith(
      expect.stringMatching(/^gallery:pv:day:/),
      0,
      99,
      { rev: true, withScores: true }
    );
    expect(queries.some((q) => /SELECT\s+gallery_id,\s*COUNT\(\*\)::int\s+AS\s+count\s+FROM\s+user_likes\s+WHERE\s+gallery_id\s*=\s*ANY\(\$1::int\[\]\)\s+GROUP\s+BY\s+gallery_id/i.test(q.sql))).toBe(true);
    expect(res1).toEqual({
      window: "day",
      total: 2,
      items: [
        {
          rank: 1,
          galleryId: 447,
          title: "Gallery 447 Refreshed",
          category: "CatA",
          coverId: 9001,
          imageCount: 72,
          score: 42,
          likeCount: 6,
          hidden: false,
        },
        {
          rank: 2,
          galleryId: 448,
          title: "Gallery 448 DB",
          category: "CatB",
          coverId: 9002,
          imageCount: 30,
          score: 15,
          likeCount: 0,
          hidden: true,
        },
      ],
    });
  });

  it("getPopularBoardWithScores parses object tuple zrange scores when DB is null", async () => {
    const boardPipeline2 = {
      zcard: vi.fn(),
      zrange: vi.fn(),
      exec: vi.fn().mockResolvedValue([1, [{ member: "500", score: 19 }]]),
    };
    mocks.getRedis.mockReturnValue({
      pipeline: vi.fn(() => boardPipeline2),
      hmget: vi.fn().mockResolvedValue({
        "500": {
          title: "Tuple Gallery",
          category: "Art",
          cover_id: 5001,
          image_count: 25,
        },
      }),
    });

    const { getPopularBoardWithScores } = await import("@/lib/gallery-views");
    const res2 = await getPopularBoardWithScores(null, "all", 10);
    expect(res2).toEqual({
      window: "all",
      total: 1,
      items: [
        {
          rank: 1,
          galleryId: 500,
          title: "Tuple Gallery",
          category: "Art",
          coverId: 5001,
          imageCount: 25,
          score: 19,
          likeCount: 0,
          hidden: false,
        },
      ],
    });
  });

  it("rolls back all-time popular score even after the 366-day receipt expires, without subtracting unscored likes or cleared boards", async () => {
    const redis = statefulRedis();
    mocks.getRedis.mockReturnValue(redis);
    const {
      applyGalleryLikeScore,
      removeGalleryFromPopular,
      rollbackGalleryLikeScores,
    } = await import("@/lib/gallery-views");

    const likedAt = new Date("2025-01-01T00:00:00.000Z");
    await applyGalleryLikeScore(7, 447, undefined, { createdAt: likedAt });
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(5);
    expect(redis.hashes.get("gallery:like:all:447")?.get("7")).toBe(
      String(likedAt.getTime())
    );

    // Simulate >366 days passing: timed receipt expired while gallery:pv and all-time hash persist.
    redis.kv.delete("gallery:like:applied:7:447");
    await rollbackGalleryLikeScores([{ userId: 7, galleryId: 447, createdAt: likedAt }]);
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBeUndefined();
    expect(redis.hashes.get("gallery:like:all:447")?.get("7")).toBeUndefined();

    // Unscored / already-rolled-back like must not erode existing PV score.
    redis.zsets.get("gallery:pv")?.set("447", 10);
    await rollbackGalleryLikeScores([{ userId: 7, galleryId: 447, createdAt: likedAt }]);
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(10);

    // Re-liking after >366d unlike scores cleanly without drift.
    const reLikedAt = new Date("2026-06-01T00:00:00.000Z");
    await applyGalleryLikeScore(7, 447, undefined, { createdAt: reLikedAt });
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(15);

    // Clearing the all-time board purges persistent all-time markers so old likes cannot subtract new scores later.
    await removeGalleryFromPopular(447, "all");
    expect(redis.hashes.has("gallery:like:all:447")).toBe(false);
    redis.kv.delete("gallery:like:applied:7:447");
    redis.kv.delete("gallery:popular:cleared:all:447");
    redis.zsets.get("gallery:pv")?.set("447", 20);
    await rollbackGalleryLikeScores([{ userId: 7, galleryId: 447, createdAt: reLikedAt }]);
    expect(redis.zsets.get("gallery:pv")?.get("447")).toBe(20);
  });
});
