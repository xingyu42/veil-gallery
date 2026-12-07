import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import { PUBLIC_CATALOG_CACHE_TAG } from "@/lib/search-cache";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  removeGalleryFromPopular: vi.fn(),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("@/lib/gallery-views", () => ({
  removeGalleryFromPopular: mocks.removeGalleryFromPopular,
}));

vi.mock("next/cache", () => ({
  revalidatePath: mocks.revalidatePath,
  revalidateTag: mocks.revalidateTag,
}));

import {
  filterHiddenGalleryItems,
  checkGalleryVisibility,
  GALLERY_HIDDEN_READY_KEY,
  GALLERY_HIDDEN_SET_KEY,
  GALLERY_VISIBILITY_TTL_S,
  galleryVisibilityKey,
  getHiddenGalleryIds,
  hideGallery,
  isGalleryHidden,
  syncFullHiddenSetToRedis,
  unhideGallery,
} from "@/lib/gallery-hidden";

function createStatefulHiddenRedis() {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const ttls = new Map<string, number>();
  const persistedKeys: string[] = [];

  const redis = {
    get: vi.fn(async (key: string) => kv.get(key) ?? null),
    ttl: vi.fn(async (key: string) => kv.has(key) ? (ttls.get(key) ?? -1) : -2),
    mget: vi.fn(async (...keys: string[]) => keys.map((k) => kv.get(k) ?? null)),
    set: vi.fn(
      async (
        key: string,
        value: string,
        opts?: { ex?: number; nx?: boolean }
      ) => {
        if (opts?.nx && kv.has(key)) {
          return null;
        }
        kv.set(key, value);
        if (opts?.ex) ttls.set(key, opts.ex);
        return "OK";
      }
    ),
    del: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const key of keys) {
        if (kv.delete(key)) count += 1;
        ttls.delete(key);
      }
      return count;
    }),
    sadd: vi.fn(async (key: string, ...members: string[]) => {
      let s = sets.get(key);
      if (!s) {
        s = new Set();
        sets.set(key, s);
      }
      let added = 0;
      for (const m of members) {
        if (!s.has(m)) {
          s.add(m);
          added += 1;
        }
      }
      return added;
    }),
    srem: vi.fn(async (key: string, ...members: string[]) => {
      const s = sets.get(key);
      if (!s) return 0;
      let removed = 0;
      for (const m of members) {
        if (s.delete(m)) removed += 1;
      }
      return removed;
    }),
    smismember: vi.fn(async (key: string, members: string[]) => {
      const s = sets.get(key);
      return members.map((m) => (s?.has(m) ? 1 : 0));
    }),
    persist: vi.fn(async (key: string) => {
      persistedKeys.push(key);
      return 1;
    }),
  };

  return { redis, kv, sets, persistedKeys };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.removeGalleryFromPopular.mockResolvedValue({ ok: true });
});

describe("gallery-hidden", () => {
  it("exports constants and rejects invalid gallery IDs without querying Redis or DB", async () => {
    expect(GALLERY_HIDDEN_SET_KEY).toBe("gallery:hidden");
    expect(GALLERY_HIDDEN_READY_KEY).toBe("gallery:hidden:ready");
    expect(GALLERY_VISIBILITY_TTL_S).toBe(300);
    expect(galleryVisibilityKey(447)).toBe("gallery:vis:447");

    const redis = { get: vi.fn(), sismember: vi.fn(), set: vi.fn() };
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(0, db)).toBe(false);
    expect(await isGalleryHidden(-5, db)).toBe(false);
    expect(await isGalleryHidden(Number.NaN, db)).toBe(false);
    expect(await isGalleryHidden(1.5, db)).toBe(false);

    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.sismember).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it("rejects a cached hide immediately and checks Neon for cached visible galleries", async () => {
    const redis = {
      get: vi
        .fn()
        .mockResolvedValueOnce("hidden")
        .mockResolvedValueOnce("visible")
        .mockResolvedValueOnce("visible"),
      sismember: vi.fn().mockResolvedValue(0),
      set: vi.fn(),
    };
    const db: DbClient = {
      query: vi.fn()
        .mockResolvedValueOnce([{ hidden_at: null }])
        .mockResolvedValueOnce([{ hidden_at: "2026-12-06" }]),
    };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(await isGalleryHidden(448, db)).toBe(false);
    expect(await isGalleryHidden(449, db)).toBe(true);
    expect(redis.get).toHaveBeenNthCalledWith(1, "gallery:vis:447");
    expect(redis.get).toHaveBeenNthCalledWith(2, "gallery:vis:448");
    expect(redis.get).toHaveBeenNthCalledWith(3, "gallery:vis:449");
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query).toHaveBeenNthCalledWith(1, expect.any(String), [448]);
    expect(db.query).toHaveBeenNthCalledWith(2, expect.any(String), [449]);
    expect(redis.sismember).not.toHaveBeenCalled();
  });

  it("queries authoritative DB on visibility cache miss and only backfills hidden keys with SET NX EX 300", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const redis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
      sismember: vi.fn().mockResolvedValue(1),
    };
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (params[0] === 447) {
          return [{ hidden_at: "2026-12-06T00:00:00.000Z" }];
        }
        return [{ hidden_at: null }];
      }),
    };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(queries[0]!.sql).toMatch(
      /SELECT\s+hidden_at\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+LIMIT\s+1/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:447", "hidden", {
      ex: 300,
      nx: true,
    });

    expect(await isGalleryHidden(448, db)).toBe(false);
    expect(redis.set).not.toHaveBeenCalledWith(
      "gallery:vis:448",
      expect.anything(),
      expect.anything()
    );
    expect(redis.set).not.toHaveBeenCalledWith(
      GALLERY_HIDDEN_READY_KEY,
      expect.anything()
    );
  });

  it("falls back to Redis gallery:hidden set when DB is unavailable", async () => {
    const redis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
      sismember: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(null);

    expect(await isGalleryHidden(449)).toBe(true);
    expect(redis.sismember).toHaveBeenCalledWith("gallery:hidden", "449");
  });

  it("fails closed on DB error when Redis mirror is cold, and trusts gallery:hidden once ready", async () => {
    const redis = {
      get: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce("1"),
      set: vi.fn().mockResolvedValue("OK"),
      sismember: vi.fn().mockResolvedValue(0),
      ttl: vi.fn().mockResolvedValue(300),
    };
    mocks.getRedis.mockReturnValue(redis);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon timeout")),
    };
    // Cold Redis (ready marker absent) -> fail closed (true)
    expect(await isGalleryHidden(450, brokenDb)).toBe(true);
    // Ready Redis (gallery:hidden:ready = "1") -> confirmed visible (false)
    expect(await isGalleryHidden(450, brokenDb)).toBe(false);
    expect(redis.sismember).toHaveBeenCalledWith("gallery:hidden", "450");
    warnSpy.mockRestore();
  });

  it("hideGallery persists hidden state, retries transient Redis sadd, triggers full sync when not ready, removes popular, and revalidates caches", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: "2026-12-06T00:00:00.000Z" }];
        }
        if (/SELECT\s+id\s+FROM\s+galleries\s+WHERE\s+hidden_at\s+IS\s+NOT\s+NULL/i.test(sql)) {
          return [{ id: 100 }, { id: 447 }];
        }
        return [];
      }),
    };
    const redis = {
      del: vi.fn().mockResolvedValue(1),
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
      sadd: vi
        .fn()
        .mockRejectedValueOnce(new Error("transient redis error"))
        .mockResolvedValue(1),
      persist: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await hideGallery(db, 447);

    expect(queries).toHaveLength(3);
    expect(queries[0]!.sql).toMatch(
      /INSERT\s+INTO\s+galleries\s*\(\s*id,\s*title,\s*search_title,\s*uploaded_images,\s*cover_image_id,\s*updated_at,\s*hidden_at\s*\)/i
    );
    expect(queries[0]!.sql).toMatch(
      /VALUES\s*\(\s*\$1,\s*\$2,\s*'',\s*0,\s*NULL,\s*'1970-01-01T00:00:00\.000Z'::timestamptz,\s*NOW\(\)\s*\)/i
    );
    expect(queries[0]!.sql).toMatch(
      /ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE\s+SET\s+hidden_at\s*=\s*COALESCE\(\s*galleries\.hidden_at,\s*NOW\(\)\s*\)/i
    );
    expect(queries[0]!.params).toEqual([447, "Gallery #447"]);
    expect(queries[1]!.sql).toMatch(
      /SELECT\s+hidden_at\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+LIMIT\s+1/i
    );
    expect(queries[1]!.params).toEqual([447]);
    expect(queries[2]!.sql).toMatch(
      /SELECT\s+id\s+FROM\s+galleries\s+WHERE\s+hidden_at\s+IS\s+NOT\s+NULL/i
    );

    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "100", "447");
    expect(redis.persist).toHaveBeenCalledWith(GALLERY_HIDDEN_SET_KEY);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:447", "hidden", {
      ex: 300,
    });
    expect(redis.set).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY, "1", { ex: 300 });
    expect(redis.expire).not.toHaveBeenCalled();
    expect(mocks.removeGalleryFromPopular).toHaveBeenCalledWith(
      447,
      "all_windows"
    );
    expect(mocks.revalidateTag).toHaveBeenCalledWith(PUBLIC_CATALOG_CACHE_TAG);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/gallery/447");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/search");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/popular");
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/api/gallery/447/images"
    );
  });

  it("hideGallery succeeds when Redis is missing and revalidatePath throws outside a request scope", async () => {
    const db: DbClient = { query: vi.fn().mockResolvedValue([]) };
    mocks.getRedis.mockReturnValue(null);
    mocks.revalidatePath.mockImplementationOnce(() => {
      throw new Error("invariant: staticGenerationStore missing");
    });

    await expect(hideGallery(db, 448)).resolves.toBeUndefined();
  });

  it("hideGallery embeds admin_audit_logs insert and trim in one transactional CTE and tolerates popular removal errors", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getRedis.mockReturnValue(null);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.removeGalleryFromPopular.mockResolvedValueOnce({
      ok: false,
      reason: "redis_error",
    });
    await hideGallery(db, 449, {
      audit: {
        actorUserId: 1,
        actorUsername: "admin",
        action: "gallery.hide",
        targetType: "gallery",
        targetId: "449",
        summary: "屏蔽图集 #449",
        metadata: {},
      },
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/WITH\s+hidden_gallery\s+AS/i);
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(queries[0]!.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("unhideGallery clears hidden_at, deletes gallery:vis without setting visible, removes from gallery:hidden, and revalidates caches", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: null }];
        }
        return [];
      }),
    };
    const redis = {
      del: vi.fn().mockResolvedValue(1),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
      set: vi.fn().mockResolvedValue("OK"),
      sadd: vi.fn().mockResolvedValue(1),
      srem: vi.fn().mockResolvedValue(1),
      persist: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await unhideGallery(db, 447);

    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toMatch(
      /UPDATE\s+galleries\s+SET\s+hidden_at\s*=\s*NULL\s+WHERE\s+id\s*=\s*\$1\s+RETURNING\s+id/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(queries[1]!.sql).toMatch(
      /SELECT\s+hidden_at\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+LIMIT\s+1/i
    );
    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.srem).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(redis.persist).toHaveBeenCalledWith(GALLERY_HIDDEN_SET_KEY);
    expect(redis.set).not.toHaveBeenCalledWith(
      "gallery:vis:447",
      "visible",
      expect.anything()
    );
    expect(redis.expire).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).toHaveBeenCalledWith(PUBLIC_CATALOG_CACHE_TAG);
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/gallery/447");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/search");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/popular");
    expect(mocks.revalidatePath).toHaveBeenCalledWith(
      "/api/gallery/447/images"
    );
  });

  it("unhideGallery reinforces hidden Redis state when DB re-read sees a concurrent hide", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: "2026-12-06T01:00:00.000Z" }];
        }
        return [];
      }),
    };
    const redis = {
      del: vi.fn().mockResolvedValue(1),
      get: vi.fn().mockResolvedValue("1"),
      set: vi.fn().mockResolvedValue("OK"),
      sadd: vi.fn().mockResolvedValue(1),
      srem: vi.fn().mockResolvedValue(1),
      persist: vi.fn().mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await unhideGallery(db, 447);

    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(redis.srem).not.toHaveBeenCalled();
    expect(redis.persist).toHaveBeenCalledWith(GALLERY_HIDDEN_SET_KEY);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:447", "hidden", {
      ex: 300,
    });
    expect(redis.set).not.toHaveBeenCalledWith(
      "gallery:vis:447",
      "visible",
      expect.anything()
    );
  });

  it("unhideGallery embeds admin_audit_logs insert in one transactional CTE when audit option is provided", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getRedis.mockReturnValue(null);

    await unhideGallery(db, 447, {
      audit: {
        actorUserId: 1,
        actorUsername: "admin",
        action: "gallery.unhide",
        targetType: "gallery",
        targetId: "447",
        summary: "恢复展示图集 #447",
        metadata: {},
      },
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/WITH\s+unhidden_gallery\s+AS/i);
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
  });

  it("filters hidden galleries using authoritative DB via getHiddenGalleryIds and filterHiddenGalleryItems", async () => {
    const sampleItems = [{ id: 10 }, { id: 20 }, { id: 30 }];
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ id: 20 }]),
    };
    mocks.getRedis.mockReturnValue(null);

    const hiddenSet = await getHiddenGalleryIds([10, 20, 30, 20], db);
    expect(Array.from(hiddenSet)).toEqual([20]);

    const dbFiltered = await filterHiddenGalleryItems(sampleItems, {
      db,
      strict: true,
    });
    expect(dbFiltered).toEqual({
      ok: true,
      items: [{ id: 10 }, { id: 30 }],
    });
  });

  it("falls back to Redis mget and smismember when DB fails during batch filtering", async () => {
    const sampleItems = [{ id: 10 }, { id: 20 }, { id: 30 }];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon unavailable")),
    };
    const redis = {
      mget: vi.fn().mockResolvedValue(["visible", null, "hidden"]),
      smismember: vi.fn().mockResolvedValue([0, 1]),
      get: vi.fn().mockResolvedValue("1"),
      ttl: vi.fn().mockResolvedValue(300),
    };
    mocks.getRedis.mockReturnValue(redis);

    const redisFallback = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(redisFallback).toEqual({ ok: true, items: [{ id: 10 }] });
    expect(redis.mget).toHaveBeenCalledWith(
      "gallery:vis:10",
      "gallery:vis:20",
      "gallery:vis:30"
    );
    expect(redis.smismember).toHaveBeenCalledWith("gallery:hidden", ["10", "20"]);
    warnSpy.mockRestore();
  });

  it("fails closed in strict mode when configured DB fails and Redis is unconfigured or errors", async () => {
    const sampleItems = [{ id: 10 }, { id: 20 }, { id: 30 }];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon unavailable")),
    };

    mocks.getRedis.mockReturnValue(null);
    const strictFailClosed = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(strictFailClosed).toEqual({ ok: false, items: [] });

    mocks.getRedis.mockReturnValue({
      mget: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    const bothFailed = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(bothFailed).toEqual({ ok: false, items: [] });
    warnSpy.mockRestore();
  });

  it("fails closed in strict mode when Redis is cold without the ready marker and trusts empty set once ready", async () => {
    const sampleItems = [{ id: 10 }, { id: 20 }, { id: 30 }];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon unavailable")),
    };
    const coldRedis = {
      mget: vi.fn().mockResolvedValue([null, null, null]),
      smismember: vi.fn(async (_key: string, members: string[]) => members.map(() => 0)),
      get: vi.fn().mockResolvedValue(null),
      ttl: vi.fn().mockResolvedValue(-1),
    };
    mocks.getRedis.mockReturnValue(coldRedis);

    const coldStrict = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(coldStrict).toEqual({ ok: false, items: [] });
    expect(coldRedis.get).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY);

    coldRedis.get.mockResolvedValue("1");
    expect(await filterHiddenGalleryItems(sampleItems, { db: brokenDb }))
      .toEqual({ ok: false, items: [] });
    coldRedis.ttl.mockResolvedValue(-2);
    expect(await checkGalleryVisibility(10, brokenDb)).toBe("unknown");

    coldRedis.ttl.mockResolvedValue(300);
    const readyEmpty = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(readyEmpty).toEqual({ ok: true, items: sampleItems });
    warnSpy.mockRestore();
  });

  it("never sets gallery:hidden:ready on single or batch DB reads", async () => {
    const { redis, kv } = createStatefulHiddenRedis();
    mocks.getRedis.mockReturnValue(redis);

    const readDb: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/WHERE\s+id\s*=\s*\$1/i.test(sql)) {
          return [{ hidden_at: params[0] === 10 ? "2026-12-06T00:00:00.000Z" : null }];
        }
        return [{ id: 10 }];
      }),
    };

    expect(await isGalleryHidden(10, readDb)).toBe(true);
    expect(await isGalleryHidden(11, readDb)).toBe(false);
    await getHiddenGalleryIds([10, 11], readDb);
    expect(kv.has(GALLERY_HIDDEN_READY_KEY)).toBe(false);
    expect(kv.get("gallery:vis:10")).toBe("hidden");
    expect(kv.has("gallery:vis:11")).toBe(false);
  });

  it("fails closed even on complete visible-cache hits when the ready marker is absent", async () => {
    const { redis, kv } = createStatefulHiddenRedis();
    kv.set("gallery:vis:11", "visible");
    kv.set("gallery:vis:20", "visible");
    kv.set("gallery:vis:30", "visible");
    mocks.getRedis.mockReturnValue(redis);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon down")),
    };
    const partialVisCold = await filterHiddenGalleryItems(
      [{ id: 11 }, { id: 20 }, { id: 30 }],
      { db: brokenDb, strict: true }
    );
    expect(partialVisCold).toEqual({ ok: false, items: [] });
    warnSpy.mockRestore();
  });

  it.each(["hide", "unhide"] as const)("revokes Redis readiness after persistent %s sync failure", async (action) => {
    const { redis, kv } = createStatefulHiddenRedis();
    await redis.set(GALLERY_HIDDEN_READY_KEY, "1", { ex: 300 });
    await redis.set(galleryVisibilityKey(20), "visible", { ex: 300 });
    redis.del.mockImplementation(async (key) => {
      if (key === galleryVisibilityKey(20)) throw new Error("visibility key write failed");
      return Number(kv.delete(key));
    });
    const hidden = action === "hide";
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ hidden_at: hidden ? "2026-12-06" : null }]),
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getRedis.mockReturnValue(redis);
    (hidden ? redis.sadd : redis.srem).mockRejectedValue(new Error("Redis set write failed"));

    await (hidden ? hideGallery : unhideGallery)(db, 20);

    expect(redis.del).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY);
    expect(kv.get(galleryVisibilityKey(20))).toBe("visible");
    expect(await checkGalleryVisibility(20, db)).toBe(hidden ? "hidden" : "visible");
    expect(await checkGalleryVisibility(20, null)).toBe("unknown");
    warn.mockRestore();
  });

  it("blocks concurrent stale DB read SET NX visible backfill when hideGallery writes hidden", async () => {
    const { redis, kv, persistedKeys } = createStatefulHiddenRedis();
    mocks.getRedis.mockReturnValue(redis);

    let resolveStaleRead!: (rows: DbRow[]) => void;
    const staleReadDb: DbClient = {
      query: vi.fn(
        () =>
          new Promise<DbRow[]>((resolve) => {
            resolveStaleRead = resolve;
          })
      ),
    };
    const hideDb: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: "2026-12-06T00:00:00.000Z" }];
        }
        if (/SELECT\s+id\s+FROM\s+galleries\s+WHERE\s+hidden_at\s+IS\s+NOT\s+NULL/i.test(sql)) {
          return [{ id: 10 }, { id: 20 }];
        }
        return [];
      }),
    };

    const pendingRead = isGalleryHidden(20, staleReadDb);
    await Promise.resolve();
    await hideGallery(hideDb, 20);
    expect(kv.get("gallery:vis:20")).toBe("hidden");
    expect(persistedKeys).toContain(GALLERY_HIDDEN_SET_KEY);

    resolveStaleRead([{ hidden_at: null }]);
    await pendingRead;
    expect(kv.get("gallery:vis:20")).toBe("hidden");
  });

  it("trusts degraded Redis fallback in strict mode after syncFullHiddenSetToRedis sets the ready marker", async () => {
    const { redis, kv, sets } = createStatefulHiddenRedis();
    kv.set("gallery:vis:11", "visible");
    mocks.getRedis.mockReturnValue(redis);

    const hideDb: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id\s+FROM\s+galleries\s+WHERE\s+hidden_at\s+IS\s+NOT\s+NULL/i.test(sql)) {
          return [{ id: 10 }, { id: 20 }];
        }
        return [];
      }),
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon down")),
    };

    const synced = await syncFullHiddenSetToRedis(hideDb, redis as never);
    expect(synced).toBe(true);
    expect(kv.get(GALLERY_HIDDEN_READY_KEY)).toBe("1");
    expect(Array.from(sets.get(GALLERY_HIDDEN_SET_KEY) ?? [])).toEqual(["10", "20"]);

    const degradedAfterSync = await filterHiddenGalleryItems(
      [{ id: 11 }, { id: 20 }, { id: 30 }],
      { db: brokenDb, strict: true }
    );
    expect(degradedAfterSync).toEqual({
      ok: true,
      items: [{ id: 11 }, { id: 30 }],
    });
    warnSpy.mockRestore();
  });

  it("allows upstream browsing when neither DB nor Redis is configured, but fails closed when getDb throws or cold Redis is configured", async () => {
    mocks.getDb.mockReturnValue(null);
    mocks.getRedis.mockReturnValue(null);

    expect(await checkGalleryVisibility(447)).toBe("visible");
    expect(await filterHiddenGalleryItems([{ id: 11 }, { id: 20 }])).toEqual({
      ok: true,
      items: [{ id: 11 }, { id: 20 }],
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getDb.mockImplementation(() => {
      throw new Error("DATABASE_URL invalid");
    });
    expect(await checkGalleryVisibility(447)).toBe("unknown");
    expect(await filterHiddenGalleryItems([{ id: 11 }, { id: 20 }])).toEqual({
      ok: false,
      items: [],
    });

    mocks.getDb.mockReturnValue(null);
    const { redis: coldRedis } = createStatefulHiddenRedis();
    mocks.getRedis.mockReturnValue(coldRedis);
    expect(await checkGalleryVisibility(447)).toBe("unknown");
    expect(await filterHiddenGalleryItems([{ id: 11 }, { id: 20 }])).toEqual({
      ok: false,
      items: [],
    });
    warnSpy.mockRestore();
  });
});
