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

    // DB says visible -> returns false & backfills SET NX EX 300
    expect(await isGalleryHidden(448, db)).toBe(false);
    expect(redis.set).toHaveBeenCalledWith("gallery:vis:448", "visible", {
      ex: 300,
      nx: true,
    });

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

  it("hideGallery deletes gallery:vis:{id}, re-reads DB, syncs gallery:hidden permanently with ready marker (no EXPIRE, retrying once), removes popular, and invalidates all catalog caches", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) {
          return [{ hidden_at: "2026-12-06T00:00:00.000Z" }];
        }
        return [];
      }),
    };
    const redis = {
      del: vi.fn().mockResolvedValue(1),
      set: vi.fn().mockResolvedValue("OK"),
      sadd: vi
        .fn()
        .mockRejectedValueOnce(new Error("transient redis error"))
        .mockResolvedValue(1),
      expire: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await hideGallery(db, 447);

    expect(queries).toHaveLength(2);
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

    // Retried once and succeeded on second attempt; never calls expire on gallery:hidden
    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.sadd).toHaveBeenCalledTimes(2);
    expect(redis.sadd).toHaveBeenLastCalledWith("gallery:hidden", "447");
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
      set: vi.fn().mockResolvedValue("OK"),
      sadd: vi.fn().mockResolvedValue(1),
      srem: vi.fn().mockResolvedValue(1),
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
    expect(redis.set).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY, "1");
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
    // re-read sees hidden_at != null, so unhideGallery reinforces SADD and never writes "visible".
    vi.clearAllMocks();
    dbHiddenAt = "2026-12-06T01:00:00.000Z";
    await unhideGallery(db, 447);
    expect(redis.del).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(redis.srem).not.toHaveBeenCalled();
    expect(redis.set).toHaveBeenCalledWith(GALLERY_HIDDEN_READY_KEY, "1");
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
    expect(coldRedis.exists).toHaveBeenCalledWith(
      GALLERY_HIDDEN_READY_KEY,
      GALLERY_HIDDEN_SET_KEY
    );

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
});
