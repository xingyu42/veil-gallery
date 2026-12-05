import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  removeGalleryFromPopular: vi.fn(),
  revalidatePath: vi.fn(),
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
}));

import {
  GALLERY_HIDDEN_SET_KEY,
  hideGallery,
  isGalleryHidden,
  unhideGallery,
} from "@/lib/gallery-hidden";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.removeGalleryFromPopular.mockResolvedValue(undefined);
});

describe("gallery-hidden", () => {
  it("exports GALLERY_HIDDEN_SET_KEY and rejects invalid gallery IDs without querying Redis or DB", async () => {
    expect(GALLERY_HIDDEN_SET_KEY).toBe("gallery:hidden");

    const redis = { sismember: vi.fn(), sadd: vi.fn() };
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(0, db)).toBe(false);
    expect(await isGalleryHidden(-5, db)).toBe(false);
    expect(await isGalleryHidden(Number.NaN, db)).toBe(false);
    expect(await isGalleryHidden(1.5, db)).toBe(false);

    expect(redis.sismember).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it("returns true immediately with 0 DB queries when Redis gallery:hidden hits", async () => {
    const redis = {
      sismember: vi.fn().mockResolvedValue(1),
      sadd: vi.fn(),
    };
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);

    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(redis.sismember).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(db.query).not.toHaveBeenCalled();
    expect(redis.sadd).not.toHaveBeenCalled();
  });

  it("falls back to DB when Redis returns 0 or fails, syncing sadd ONLY when DB confirms hidden", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const redis = {
      sismember: vi.fn().mockResolvedValue(0),
      sadd: vi.fn().mockResolvedValue(1),
    };
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [{ "?column?": 1 }];
      }),
    };
    mocks.getRedis.mockReturnValue(redis);

    // DB says hidden -> returns true & backfills Redis sadd
    expect(await isGalleryHidden(447, db)).toBe(true);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /SELECT\s+1\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+AND\s+hidden_at\s+IS\s+NOT\s+NULL\s+LIMIT\s+1/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");

    // DB says NOT hidden -> returns false & does NOT sadd
    vi.clearAllMocks();
    redis.sismember.mockResolvedValue(0);
    const notHiddenDb: DbClient = {
      query: vi.fn().mockResolvedValue([]),
    };
    expect(await isGalleryHidden(448, notHiddenDb)).toBe(false);
    expect(redis.sadd).not.toHaveBeenCalled();

    // Redis throws + DB missing -> fail-open false
    vi.clearAllMocks();
    redis.sismember.mockRejectedValue(new Error("redis down"));
    mocks.getDb.mockReturnValue(null);
    expect(await isGalleryHidden(449)).toBe(false);

    // DB throws -> fail-open false
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getRedis.mockReturnValue(null);
    const brokenDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("neon timeout")),
    };
    expect(await isGalleryHidden(450, brokenDb)).toBe(false);
    warnSpy.mockRestore();
  });

  it("hideGallery inserts/updates hidden_at without clobbering existing row stats, updates Redis & popular, and calls revalidatePath", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    const redis = {
      sadd: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await hideGallery(db, 447);

    expect(queries).toHaveLength(1);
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

    expect(redis.sadd).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(mocks.removeGalleryFromPopular).toHaveBeenCalledWith(447, "all_windows");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/gallery/447");

    // Survives revalidatePath throwing outside Next request scope & missing Redis
    mocks.getRedis.mockReturnValue(null);
    mocks.revalidatePath.mockImplementationOnce(() => {
      throw new Error("invariant: staticGenerationStore missing");
    });
    await expect(hideGallery(db, 448)).resolves.toBeUndefined();
  });

  it("unhideGallery clears hidden_at, removes from Redis even when 0 DB rows exist, and calls revalidatePath", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    const redis = {
      srem: vi.fn().mockResolvedValue(1),
    };
    mocks.getRedis.mockReturnValue(redis);

    await unhideGallery(db, 447);

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /UPDATE\s+galleries\s+SET\s+hidden_at\s*=\s*NULL\s+WHERE\s+id\s*=\s*\$1\s+RETURNING\s+id/i
    );
    expect(queries[0]!.params).toEqual([447]);
    expect(redis.srem).toHaveBeenCalledWith("gallery:hidden", "447");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/gallery/447");
  });
});
