import { revalidatePath, revalidateTag } from "next/cache";
import { parsePositiveIntId } from "./account-types";
import {
  buildAdminAuditCteFragment,
  type RecordAdminAuditLogInput,
} from "./admin-audit";
import { getDb, type DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { removeGalleryFromPopular } from "./gallery-views";
import { getRedis } from "./redis";
import { PUBLIC_CATALOG_CACHE_TAG } from "./search-cache";

export const GALLERY_HIDDEN_SET_KEY = "gallery:hidden";
export const GALLERY_HIDDEN_READY_KEY = "gallery:hidden:ready";
export const GALLERY_VISIBILITY_PREFIX = "gallery:vis:";
export const GALLERY_VISIBILITY_TTL_S = 300;
const GALLERY_HIDDEN_READY_TTL_S = 300;

export function galleryVisibilityKey(galleryId: number): string {
  return `${GALLERY_VISIBILITY_PREFIX}${galleryId}`;
}

function safeRevalidate(fn: () => void): void {
  try {
    fn();
  } catch {
  }
}

export type GalleryVisibilityState = "visible" | "hidden" | "unknown";

export function safeRevalidateCatalogCaches(galleryId: number): void {
  safeRevalidate(() => revalidatePath(`/gallery/${galleryId}`));
  safeRevalidate(() => revalidateTag(PUBLIC_CATALOG_CACHE_TAG));
  safeRevalidate(() => revalidatePath("/"));
  safeRevalidate(() => revalidatePath("/search"));
  safeRevalidate(() => revalidatePath("/popular"));
  safeRevalidate(() => revalidatePath(`/api/gallery/${galleryId}/images`));
  safeRevalidate(() => revalidatePath(`/api/gallery/${galleryId}/related`));
}

async function backfillHiddenVisibilityCache(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  galleryId: number
): Promise<void> {
  if (typeof (redis as { set?: unknown }).set !== "function") return;
  try {
    await redis.set(galleryVisibilityKey(galleryId), "hidden", {
      ex: GALLERY_VISIBILITY_TTL_S,
      nx: true,
    });
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis visibility backfill failed:",
      sanitizeDbErrorMessage(error)
    );
  }
}

async function persistHiddenSet(
  redis: NonNullable<ReturnType<typeof getRedis>>
): Promise<void> {
  const candidate = redis as { persist?: (key: string) => Promise<unknown> };
  if (typeof candidate.persist !== "function") return;
  await candidate.persist(GALLERY_HIDDEN_SET_KEY);
}

async function saddHiddenMembersChunked(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  members: readonly string[]
): Promise<void> {
  if (members.length === 0) return;
  const chunkSize = 500;
  for (let i = 0; i < members.length; i += chunkSize) {
    const chunk = members.slice(i, i + chunkSize);
    await redis.sadd(GALLERY_HIDDEN_SET_KEY, chunk[0]!, ...chunk.slice(1));
  }
}

/**
 * Synchronize the complete set of hidden gallery IDs from Neon Postgres into Redis
 * (`gallery:hidden`), clear any legacy set TTL, and mark the mirror ready for a short period.
 * Never throws; returns `true` only when the full mirror and ready marker succeed.
 */
export async function syncFullHiddenSetToRedis(
  db: DbClient,
  redisClient?: NonNullable<ReturnType<typeof getRedis>> | null
): Promise<boolean> {
  const redis = redisClient === undefined ? getRedis() : redisClient;
  if (!redis) return false;

  try {
    const rows = await db.query(
      "SELECT id FROM galleries WHERE hidden_at IS NOT NULL"
    );
    const members: string[] = [];
    const seen = new Set<number>();
    for (const row of rows) {
      const hiddenId = parsePositiveIntId(row.id);
      if (hiddenId !== null && !seen.has(hiddenId)) {
        seen.add(hiddenId);
        members.push(String(hiddenId));
      }
    }

    await saddHiddenMembersChunked(redis, members);

    await persistHiddenSet(redis);

    await redis.set(GALLERY_HIDDEN_READY_KEY, "1", { ex: GALLERY_HIDDEN_READY_TTL_S });
    return true;
  } catch (error) {
    console.warn(
      "[gallery-hidden] Full Redis hidden set sync failed:",
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

async function syncHiddenIdsFromDbRead(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  hiddenIds: ReadonlySet<number>
): Promise<void> {
  if (hiddenIds.size === 0) return;
  if (typeof (redis as { sadd?: unknown }).sadd !== "function") return;
  try {
    await saddHiddenMembersChunked(redis, Array.from(hiddenIds, String));
    await persistHiddenSet(redis);
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis hidden set sync from DB read failed:",
      sanitizeDbErrorMessage(error)
    );
  }
}

async function syncRedisVisibilityFromAuthoritativeDb(
  db: DbClient,
  redis: NonNullable<ReturnType<typeof getRedis>>,
  galleryId: number,
  expectedHidden: boolean
): Promise<void> {
  const member = String(galleryId);
  const visKey = galleryVisibilityKey(galleryId);

  if (typeof (redis as { del?: unknown }).del === "function") {
    try {
      await redis.del(visKey);
    } catch (error) {
      console.warn(
        "[gallery-hidden] Initial Redis visibility del failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  let authoritativeHidden = expectedHidden;
  let confirmedFromDb = false;
  try {
    const rows = await db.query(
      "SELECT hidden_at FROM galleries WHERE id = $1 LIMIT 1",
      [galleryId]
    );
    authoritativeHidden = rows.length > 0 && rows[0]?.hidden_at != null;
    confirmedFromDb = true;
  } catch (error) {
    console.warn(
      "[gallery-hidden] Authoritative DB re-read failed after visibility mutation:",
      sanitizeDbErrorMessage(error)
    );
  }

  // Overwriting gallery:vis:{id}="hidden" blocks concurrent stale reads' SET NX "visible".
  const applyOnce = async () => {
    if (authoritativeHidden) {
      await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
      await persistHiddenSet(redis);
      await redis.set(visKey, "hidden", { ex: GALLERY_VISIBILITY_TTL_S });
    } else if (confirmedFromDb) {
      await redis.srem(GALLERY_HIDDEN_SET_KEY, member);
      await persistHiddenSet(redis);
      await redis.del(visKey);
    }
  };

  let applied = false;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await applyOnce();
      applied = true;
      break;
    } catch (error) {
      if (attempt === 2) {
        console.warn(
          `[gallery-hidden] Redis ${expectedHidden ? "hide" : "unhide"} sync failed after retry:`,
          sanitizeDbErrorMessage(error)
        );
      }
    }
  }

  if (!applied || !confirmedFromDb) {
    try {
      await redis.del(GALLERY_HIDDEN_READY_KEY);
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis ready marker revocation failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  } else {
    try {
      const ready = await isRedisHiddenSetInitialized(redis);
      if (!ready) {
        await syncFullHiddenSetToRedis(db, redis);
      }
    } catch (error) {
      console.warn(
        "[gallery-hidden] Opportunistic full hidden set sync check failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }
}

async function isRedisHiddenSetInitialized(
  redis: NonNullable<ReturnType<typeof getRedis>>
): Promise<boolean> {
  if (typeof redis.get !== "function" || typeof redis.ttl !== "function") return false;
  const ready = await redis.get<string | number>(GALLERY_HIDDEN_READY_KEY);
  if (ready !== "1" && ready !== 1) return false;
  // Older deployments left this marker without an expiry.
  const ttl = await redis.ttl(GALLERY_HIDDEN_READY_KEY);
  return ttl > 0 && ttl <= GALLERY_HIDDEN_READY_TTL_S;
}

async function readCachedHiddenIds(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  ids: readonly number[]
): Promise<Set<number>> {
  const hiddenIds = new Set<number>();
  const keys = ids.map(galleryVisibilityKey);
  try {
    const values = typeof redis.mget === "function"
      ? await redis.mget<(string | null)[]>(...keys)
      : typeof redis.get === "function"
        ? await Promise.all(keys.map((key) => redis.get<string>(key)))
        : [];
    if (Array.isArray(values)) {
      for (let i = 0; i < ids.length; i += 1) {
        if (values[i] === "hidden") hiddenIds.add(ids[i]!);
      }
    }
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis visibility lookup failed:",
      sanitizeDbErrorMessage(error)
    );
  }
  return hiddenIds;
}

async function verifyWithRedisHiddenSet(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  ids: readonly number[],
  hiddenIds: Set<number>
): Promise<boolean> {
  try {
    const members = ids.map(String);
    const flags =
      (members.length === 1 || typeof redis.smismember !== "function") &&
      typeof redis.sismember === "function"
        ? await Promise.all(members.map((member) => redis.sismember(GALLERY_HIDDEN_SET_KEY, member)))
        : typeof redis.smismember === "function"
          ? await redis.smismember(GALLERY_HIDDEN_SET_KEY, members)
          : [];
    if (!Array.isArray(flags) || flags.length !== ids.length) return false;
    const membership = flags.map((flag: unknown) => {
      if (flag === 0 || flag === "0") return 0;
      if (flag === 1 || flag === "1") return 1;
      return null;
    });
    for (const [i, flag] of membership.entries()) {
      if (flag === 1) hiddenIds.add(ids[i]!);
    }
    if (membership.every((flag) => flag === 1)) return true;
    return !membership.includes(null) && await isRedisHiddenSetInitialized(redis);
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis hidden set lookup failed:",
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

async function resolveHiddenGalleryIds(
  galleryIds: readonly number[],
  dbClient?: DbClient | null
): Promise<{ ok: boolean; hiddenIds: Set<number> }> {
  const ids = Array.from(
    new Set(
      galleryIds
        .map((id) => parsePositiveIntId(id))
        .filter((id): id is number => id !== null)
    )
  );
  if (ids.length === 0) {
    return { ok: true, hiddenIds: new Set<number>() };
  }

  const redis = getRedis();
  const hiddenIds = redis ? await readCachedHiddenIds(redis, ids) : new Set<number>();
  const pendingIds = ids.filter((id) => !hiddenIds.has(id));
  if (pendingIds.length === 0) return { ok: true, hiddenIds };

  let db: DbClient | null = null;
  let dbConfigured = false;

  if (dbClient !== undefined) {
    db = dbClient;
    dbConfigured = dbClient !== null;
  } else {
    try {
      db = getDb();
      dbConfigured = db !== null;
    } catch (error) {
      dbConfigured = true;
      console.warn(
        "[gallery-hidden] getDb failed during batch lookup:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (db) {
    try {
      const rows = await db.query(
        "SELECT id FROM galleries WHERE id = ANY($1::int[]) AND hidden_at IS NOT NULL",
        [pendingIds]
      );
      const dbHiddenIds = new Set<number>();
      for (const row of rows) {
        const hiddenId = parsePositiveIntId(row.id);
        if (hiddenId !== null) {
          hiddenIds.add(hiddenId);
          dbHiddenIds.add(hiddenId);
        }
      }
      if (redis) {
        await syncHiddenIdsFromDbRead(redis, dbHiddenIds);
      }
      return { ok: true, hiddenIds };
    } catch (error) {
      console.warn(
        "[gallery-hidden] Batch DB lookup failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (redis) {
    const ok = await verifyWithRedisHiddenSet(redis, pendingIds, hiddenIds);
    return { ok, hiddenIds };
  }

  if (!dbConfigured) {
    return { ok: true, hiddenIds };
  }

  return { ok: false, hiddenIds };
}

/**
 * Batch-resolve hidden gallery IDs (`hidden_at IS NOT NULL`), preferring Neon Postgres
 * and falling back to Redis (`gallery:vis:{id}` + `gallery:hidden`) if DB is unavailable.
 */
export async function getHiddenGalleryIds(
  galleryIds: readonly number[],
  dbClient?: DbClient | null
): Promise<Set<number>> {
  const { hiddenIds } = await resolveHiddenGalleryIds(galleryIds, dbClient);
  return hiddenIds;
}

export interface FilterHiddenGalleryItemsResult<T> {
  ok: boolean;
  items: T[];
}

/**
 * Filter hidden galleries out of a list of catalog items.
 * Defaults to `strict: true`: unverified visibility returns no items.
 */
export async function filterHiddenGalleryItems<T extends { id: number }>(
  items: readonly T[],
  options?: { db?: DbClient | null; strict?: boolean }
): Promise<FilterHiddenGalleryItemsResult<T>> {
  const candidates = items.filter((item) => parsePositiveIntId(item.id) !== null);
  if (candidates.length === 0) {
    return { ok: true, items: [] };
  }

  const strict = options?.strict ?? true;
  const result = await resolveHiddenGalleryIds(
    candidates.map((item) => item.id),
    options?.db
  );

  if (!result.ok && strict) {
    return { ok: false, items: [] };
  }

  if (result.hiddenIds.size === 0) {
    return { ok: true, items: candidates };
  }

  return {
    ok: true,
    items: candidates.filter((item) => !result.hiddenIds.has(item.id)),
  };
}

/**
 * Reject cached hides immediately. Otherwise use Neon, falling back to Redis
 * membership only when Neon is unavailable. An absence needs a fresh ready marker.
 */
export async function checkGalleryVisibility(
  galleryId: number,
  dbClient?: DbClient | null
): Promise<GalleryVisibilityState> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) return "unknown";

  const member = String(id);
  const redis = getRedis();
  if (redis && typeof (redis as { get?: unknown }).get === "function") {
    try {
      const cached = await redis.get<string | null>(galleryVisibilityKey(id));
      if (cached === "hidden") return "hidden";
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis visibility get failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  let db: DbClient | null = null;
  let dbConfigured = false;
  if (dbClient !== undefined) {
    db = dbClient;
    dbConfigured = dbClient !== null;
  } else {
    try {
      db = getDb();
      dbConfigured = db !== null;
    } catch (error) {
      dbConfigured = true;
      console.warn(
        "[gallery-hidden] getDb failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (db) {
    try {
      const rows = await db.query(
        "SELECT hidden_at FROM galleries WHERE id = $1 LIMIT 1",
        [id]
      );
      const isHidden = rows.length > 0 && rows[0]?.hidden_at != null;
      if (redis && isHidden) {
        await backfillHiddenVisibilityCache(redis, id);
        if (typeof (redis as { sadd?: unknown }).sadd === "function") {
          try {
            await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
            await persistHiddenSet(redis);
          } catch (error) {
            console.warn(
              "[gallery-hidden] Redis hidden set backfill failed:",
              sanitizeDbErrorMessage(error)
            );
          }
        }
      }
      return isHidden ? "hidden" : "visible";
    } catch (error) {
      console.warn(
        "[gallery-hidden] DB lookup failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (redis) {
    const hiddenIds = new Set<number>();
    const ok = await verifyWithRedisHiddenSet(redis, [id], hiddenIds);
    if (hiddenIds.has(id)) return "hidden";
    if (ok) return "visible";
    return "unknown";
  }

  if (!dbConfigured) {
    return "visible";
  }

  return "unknown";
}

/**
 * Fail-closed boolean check: returns `true` when a valid positive gallery ID is
 * confirmed hidden OR its visibility cannot be verified from configured stores.
 */
export async function isGalleryHidden(
  galleryId: number,
  dbClient?: DbClient | null
): Promise<boolean> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) return false;
  return (await checkGalleryVisibility(id, dbClient)) !== "visible";
}

export interface GalleryVisibilityMutationOptions {
  /** Optional admin audit entry committed atomically in the same SQL transaction. */
  audit?: RecordAdminAuditLogInput;
}

/**
 * Hide a gallery site-wide without modifying upstream:
 * 1. Idempotently sets `galleries.hidden_at` (inserting a non-displayable placeholder if absent)
 *    and optionally commits an admin audit entry in the same atomic PostgreSQL CTE.
 * 2. Overwrites TTL-bounded Redis visibility cache (`gallery:vis:{id} = "hidden"`, EX 300),
 *    syncs `gallery:hidden` (retrying once on error), and removes from `/popular`.
 * 3. Revalidates detail, image pagination, catalog tag, home, search, and popular caches.
 */
export async function hideGallery(
  db: DbClient,
  galleryId: number,
  options?: GalleryVisibilityMutationOptions
): Promise<void> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) {
    throw new RangeError("Invalid galleryId");
  }

  if (options?.audit) {
    const auditCte = buildAdminAuditCteFragment(options.audit, {
      paramStart: 3,
      conditionSql: "EXISTS (SELECT 1 FROM hidden_gallery)",
    });
    await db.query(
      `WITH hidden_gallery AS (
         INSERT INTO galleries (id, title, search_title, uploaded_images, cover_image_id, updated_at, hidden_at)
         VALUES ($1, $2, '', 0, NULL, '1970-01-01T00:00:00.000Z'::timestamptz, NOW())
         ON CONFLICT (id) DO UPDATE
         SET hidden_at = COALESCE(galleries.hidden_at, NOW())
         RETURNING id
       ),
       ${auditCte.sql}
       SELECT id FROM hidden_gallery`,
      [id, `Gallery #${id}`, ...auditCte.params]
    );
  } else {
    await db.query(
      `INSERT INTO galleries (id, title, search_title, uploaded_images, cover_image_id, updated_at, hidden_at)
       VALUES ($1, $2, '', 0, NULL, '1970-01-01T00:00:00.000Z'::timestamptz, NOW())
       ON CONFLICT (id) DO UPDATE
       SET hidden_at = COALESCE(galleries.hidden_at, NOW())`,
      [id, `Gallery #${id}`]
    );
  }

  const redis = getRedis();
  if (redis) {
    await syncRedisVisibilityFromAuthoritativeDb(db, redis, id, true);
  }

  const popularResult = await removeGalleryFromPopular(id, "all_windows");
  if (popularResult && !popularResult.ok && popularResult.reason === "redis_error") {
    console.warn(
      `[gallery-hidden] Failed to remove hidden gallery #${id} from popular boards`
    );
  }
  safeRevalidateCatalogCaches(id);
}

/**
 * Restore visibility of a previously hidden gallery by clearing `galleries.hidden_at`
 * (optionally committing an admin audit entry in the same atomic PostgreSQL CTE),
 * deleting the Redis visibility key and removing the ID from `gallery:hidden`,
 * then revalidating public catalog and detail caches.
 */
export async function unhideGallery(
  db: DbClient,
  galleryId: number,
  options?: GalleryVisibilityMutationOptions
): Promise<void> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) {
    throw new RangeError("Invalid galleryId");
  }

  if (options?.audit) {
    const auditCte = buildAdminAuditCteFragment(options.audit, {
      paramStart: 2,
    });
    await db.query(
      `WITH unhidden_gallery AS (
         UPDATE galleries SET hidden_at = NULL WHERE id = $1 RETURNING id
       ),
       ${auditCte.sql}
       SELECT id FROM unhidden_gallery`,
      [id, ...auditCte.params]
    );
  } else {
    await db.query(
      "UPDATE galleries SET hidden_at = NULL WHERE id = $1 RETURNING id",
      [id]
    );
  }

  const redis = getRedis();
  if (redis) {
    await syncRedisVisibilityFromAuthoritativeDb(db, redis, id, false);
  }

  safeRevalidateCatalogCaches(id);
}
