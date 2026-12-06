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

  it("serves both hidden and visible cache hits from gallery:vis:{id} with 0 DB queries", async () => {
    const redis = {
      get: vi
        .fn()
        .mockResolvedValueOnce("hidden")
        .mockResolvedValueOnce("visible"),
      sismember: vi.fn(),
      set: vi.fn(),
    };
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(await isGalleryHidden(448, db)).toBe(false);
    expect(redis.get).toHaveBeenNthCalledWith(1, "gallery:vis:447");
    expect(redis.get).toHaveBeenNthCalledWith(2, "gallery:vis:448");
    expect(db.query).not.toHaveBeenCalled();
    expect(redis.sismember).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it("queries authoritative DB on visibility cache miss, backfills with SET NX EX 300, and falls back to gallery:hidden when DB is unavailable", async () => {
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

    // DB says hidden -> returns true & backfills SET NX EX 300
    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(queries[0]!.sql).toMatch(
      /SELECT\s+hidden_at\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+LIMIT\s+1/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:447", "hidden", {
      ex: 300,
      nx: true,
    });

    // DB says visible -> returns false & backfills SET NX EX 300 without setting gallery:hidden:ready
    expect(await isGalleryHidden(448, db)).toBe(false);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:448", "visible", {
      ex: 300,
      nx: true,
    });
    expect(redis.set).not.toHaveBeenCalledWith(
      GALLERY_HIDDEN_READY_KEY,
      expect.anything()
    );

    // DB unavailable -> falls back to Redis gallery:hidden set
    mocks.getDb.mockReturnValue(null);
    expect(await isGalleryHidden(449)).toBe(true);
    expect(redis.sismember).toHaveBeenCalledWith("gallery:hidden", "449");

    // DB throws -> falls back to Redis gallery:hidden set
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon timeout")),
    };
    redis.sismember.mockResolvedValueOnce(0);
    expect(await isGalleryHidden(450, brokenDb)).toBe(false);
    expect(redis.sismember).toHaveBeenCalledWith("gallery:hidden", "450");
    warnSpy.mockRestore();
  });

  it("hideGallery overwrites gallery:vis:{id}='hidden' (blocking concurrent NX visible backfill), persists gallery:hidden permanently (retrying once), triggers full sync when not ready, removes popular, and invalidates all catalog caches", async () => {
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

    // Retried once and succeeded on second attempt; overwrites gallery:vis:447='hidden' EX 300,
    // calls PERSIST on gallery:hidden (never EXPIRE), and runs full mirror sync before setting ready
    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "100", "447");
    expect(redis.persist).toHaveBeenCalledWith(GALLERY_HIDDEN_SET_KEY);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:447", "hidden", {
      ex: 300,
    });
    expect(redis.set).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY, "1");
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

    // Survives revalidatePath throwing outside Next request scope & missing Redis
    mocks.getRedis.mockReturnValue(null);
    mocks.revalidatePath.mockImplementationOnce(() => {
      throw new Error("invariant: staticGenerationStore missing");
    });
    await expect(hideGallery(db, 448)).resolves.toBeUndefined();

    // Transactional audit mode embeds admin_audit_logs insert & trim in one CTE and tolerates Redis popular error
    queries.length = 0;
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

  it("unhideGallery clears hidden_at, deletes gallery:vis:{id} without blindly setting visible, re-reads DB to prevent out-of-order ISR poisoning, and syncs gallery:hidden without TTL", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    let dbHiddenAt: string | null = null;
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: dbHiddenAt }];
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

    // Out-of-order race: concurrent hideGallery won in DB before unhideGallery's Redis sync runs ->
    // re-read sees hidden_at != null, so unhideGallery reinforces SADD + vis='hidden' and never writes "visible".
    vi.clearAllMocks();
    redis.get.mockResolvedValue("1");
    dbHiddenAt = "2026-12-06T01:00:00.000Z";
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

    // Transactional audit mode embeds admin_audit_logs insert & trim in one CTE
    queries.length = 0;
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

  it("getHiddenGalleryIds and filterHiddenGalleryItems prefer DB, fall back to Redis, and fail closed in strict mode when all configured stores fail", async () => {
    const sampleItems = [{ id: 10 }, { id: 20 }, { id: 30 }];

    // 1. DB authoritative filtering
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

    // 2. DB fails -> falls back to Redis mget + smismember
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon unavailable")),
    };
    const redis = {
      mget: vi.fn().mockResolvedValue(["visible", null, "hidden"]),
      smismember: vi.fn().mockResolvedValue([1]),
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
    expect(redis.smismember).toHaveBeenCalledWith("gallery:hidden", ["20"]);

    // 3. Configured DB fails and Redis is unconfigured -> strict mode fails closed
    mocks.getRedis.mockReturnValue(null);
    const strictFailClosed = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(strictFailClosed).toEqual({ ok: false, items: [] });

    // 4. Both DB and Redis fail -> strict mode fails closed
    mocks.getRedis.mockReturnValue({
      mget: vi.fn().mockRejectedValue(new Error("redis down")),
    });
    const bothFailed = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(bothFailed).toEqual({ ok: false, items: [] });

    // 5. Cold/uninitialized Redis (no vis keys, no hidden set, no ready marker) -> strict mode fails closed
    const coldRedis = {
      mget: vi.fn().mockResolvedValue([null, null, null]),
      smismember: vi.fn().mockResolvedValue([0, 0, 0]),
      exists: vi.fn().mockResolvedValue(0),
    };
    mocks.getRedis.mockReturnValue(coldRedis);
    const coldStrict = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(coldStrict).toEqual({ ok: false, items: [] });
    expect(coldRedis.exists).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY);

    // 6. Initialized empty Redis (gallery:hidden:ready marker present) -> strict mode trusts empty set
    coldRedis.exists.mockResolvedValueOnce(1);
    const readyEmpty = await filterHiddenGalleryItems(sampleItems, {
      db: brokenDb,
      strict: true,
    });
    expect(readyEmpty).toEqual({ ok: true, items: sampleItems });

    // 7. Neither DB nor Redis configured -> passes through items
    mocks.getDb.mockReturnValue(null);
    mocks.getRedis.mockReturnValue(null);
    const unconfigured = await filterHiddenGalleryItems(sampleItems, {
      strict: true,
    });
    expect(unconfigured).toEqual({ ok: true, items: sampleItems });
    warnSpy.mockRestore();
  });

  it("never sets gallery:hidden:ready on single/batch DB reads, fails closed on partial vis hits when Redis is cold, blocks concurrent NX visible backfill on hideGallery, and trusts fallback after syncFullHiddenSetToRedis", async () => {
    const kv = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const persistedKeys: string[] = [];

    const redis = {
      get: vi.fn(async (key: string) => kv.get(key) ?? null),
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
          return "OK";
        }
      ),
      del: vi.fn(async (...keys: string[]) => {
        let count = 0;
        for (const key of keys) {
          if (kv.delete(key)) count += 1;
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
    mocks.getRedis.mockReturnValue(redis);

    // 1. Single-gallery and partial batch DB reads must NEVER set gallery:hidden:ready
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
    expect(kv.get("gallery:vis:11")).toBe("visible");

    // 2. Same batch has 1 vis hit (id=11 -> "visible") + unresolved IDs (20, 30) on cold Redis (no ready marker) ->
    //    must STILL fail closed (ok: false), never skipping the ready check because visHitCount > 0!
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon down")),
    };
    const partialVisCold = await filterHiddenGalleryItems(
      [{ id: 11 }, { id: 20 }, { id: 30 }],
      { db: brokenDb, strict: true }
    );
    expect(partialVisCold).toEqual({ ok: false, items: [] });

    // 3. hideGallery overwrites gallery:vis:{id} = "hidden" (blocking a concurrent stale read's SET NX "visible")
    //    and calls PERSIST on gallery:hidden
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

    // Concurrent stale read resolves with hidden_at=null and tries SET NX "visible" -> blocked!
    resolveStaleRead([{ hidden_at: null }]);
    await pendingRead;
    expect(kv.get("gallery:vis:20")).toBe("hidden");

    // 4. After full mirror sync sets gallery:hidden:ready = "1", degraded Redis fallback succeeds (ok: true)
    kv.delete(GALLERY_HIDDEN_READY_KEY);
    sets.clear();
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
});
