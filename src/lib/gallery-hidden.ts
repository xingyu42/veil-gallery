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
export const GALLERY_VISIBILITY_PREFIX = "gallery:vis:";
export const GALLERY_VISIBILITY_TTL_S = 300;

export function galleryVisibilityKey(galleryId: number): string {
  return `${GALLERY_VISIBILITY_PREFIX}${galleryId}`;
}

function safeRevalidate(fn: () => void): void {
  try {
    fn();
  } catch {
    // Ignore outside Next.js request/cache contexts (e.g. unit tests, CLI scripts).
  }
}

export function safeRevalidateCatalogCaches(galleryId: number): void {
  safeRevalidate(() => revalidatePath(`/gallery/${galleryId}`));
  safeRevalidate(() => revalidateTag(PUBLIC_CATALOG_CACHE_TAG));
  safeRevalidate(() => revalidatePath("/"));
  safeRevalidate(() => revalidatePath("/search"));
  safeRevalidate(() => revalidatePath("/popular"));
  safeRevalidate(() => revalidatePath(`/api/gallery/${galleryId}/images`));
}

async function backfillVisibilityCache(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  galleryId: number,
  hidden: boolean
): Promise<void> {
  if (typeof (redis as { set?: unknown }).set !== "function") return;
  try {
    await redis.set(
      galleryVisibilityKey(galleryId),
      hidden ? "hidden" : "visible",
      { ex: GALLERY_VISIBILITY_TTL_S, nx: true }
    );
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis visibility backfill failed:",
      sanitizeDbErrorMessage(error)
    );
  }
}

async function syncRedisVisibilityWithRetry(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  galleryId: number,
  hidden: boolean
): Promise<void> {
  const member = String(galleryId);
  const visKey = galleryVisibilityKey(galleryId);
  const visValue = hidden ? "hidden" : "visible";

  const applyOnce = async () => {
    if (typeof (redis as { set?: unknown }).set === "function") {
      await redis.set(visKey, visValue, { ex: GALLERY_VISIBILITY_TTL_S });
    }
    if (hidden) {
      if (typeof (redis as { sadd?: unknown }).sadd === "function") {
        await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
      }
    } else if (typeof (redis as { srem?: unknown }).srem === "function") {
      await redis.srem(GALLERY_HIDDEN_SET_KEY, member);
    }
    if (typeof (redis as { expire?: unknown }).expire === "function") {
      await redis.expire(GALLERY_HIDDEN_SET_KEY, GALLERY_VISIBILITY_TTL_S);
    }
  };

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await applyOnce();
      return;
    } catch (error) {
      if (attempt === 2) {
        console.warn(
          `[gallery-hidden] Redis ${hidden ? "hide" : "unhide"} sync failed after retry:`,
          sanitizeDbErrorMessage(error)
        );
      }
    }
  }
}

async function readHiddenIdsFromRedis(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  ids: readonly number[]
): Promise<{ ok: boolean; hiddenIds: Set<number> }> {
  const hiddenIds = new Set<number>();
  const unresolved: number[] = [];
  let checkedAny = false;

  try {
    if (typeof (redis as { mget?: unknown }).mget === "function") {
      checkedAny = true;
      const values = await redis.mget<(string | null)[]>(
        ...ids.map((id) => galleryVisibilityKey(id))
      );
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i]!;
        const val = Array.isArray(values) ? values[i] : null;
        if (val === "hidden") {
          hiddenIds.add(id);
        } else if (val !== "visible") {
          unresolved.push(id);
        }
      }
    } else if (typeof (redis as { get?: unknown }).get === "function") {
      checkedAny = true;
      const values = await Promise.all(
        ids.map((id) => redis.get<string | null>(galleryVisibilityKey(id)))
      );
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i]!;
        const val = values[i];
        if (val === "hidden") {
          hiddenIds.add(id);
        } else if (val !== "visible") {
          unresolved.push(id);
        }
      }
    } else {
      unresolved.push(...ids);
    }

    if (unresolved.length > 0) {
      if (typeof (redis as { smismember?: unknown }).smismember === "function") {
        checkedAny = true;
        const flags = await redis.smismember(
          GALLERY_HIDDEN_SET_KEY,
          unresolved.map(String)
        );
        if (Array.isArray(flags)) {
          for (let i = 0; i < unresolved.length; i += 1) {
            if (Number(flags[i]) === 1) {
              hiddenIds.add(unresolved[i]!);
            }
          }
        }
      } else if (
        typeof (redis as { sismember?: unknown }).sismember === "function"
      ) {
        checkedAny = true;
        const flags = await Promise.all(
          unresolved.map((id) =>
            redis.sismember(GALLERY_HIDDEN_SET_KEY, String(id))
          )
        );
        for (let i = 0; i < unresolved.length; i += 1) {
          if (Number(flags[i]) === 1) {
            hiddenIds.add(unresolved[i]!);
          }
        }
      }
    }

    return { ok: checkedAny, hiddenIds };
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis batch lookup failed:",
      sanitizeDbErrorMessage(error)
    );
    return { ok: false, hiddenIds: new Set<number>() };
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
        [ids]
      );
      const hiddenIds = new Set<number>();
      for (const row of rows) {
        const hiddenId = parsePositiveIntId(row.id);
        if (hiddenId !== null) {
          hiddenIds.add(hiddenId);
        }
      }
      return { ok: true, hiddenIds };
    } catch (error) {
      console.warn(
        "[gallery-hidden] Batch DB lookup failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  const redis = getRedis();
  if (redis) {
    const redisResult = await readHiddenIdsFromRedis(redis, ids);
    if (redisResult.ok) {
      return redisResult;
    }
    return { ok: false, hiddenIds: new Set<number>() };
  }

  if (!dbConfigured) {
    return { ok: true, hiddenIds: new Set<number>() };
  }

  return { ok: false, hiddenIds: new Set<number>() };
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
 * When `strict: true` and at least one backing store (DB or Redis) is configured but ALL
 * configured stores fail, returns `{ ok: false, items: [] }` (fail-closed) so unfiltered
 * upstream fallback payloads are never exposed.
 */
export async function filterHiddenGalleryItems<T extends { id: number }>(
  items: readonly T[],
  options?: { db?: DbClient | null; strict?: boolean }
): Promise<FilterHiddenGalleryItemsResult<T>> {
  if (items.length === 0) {
    return { ok: true, items: [] };
  }

  const result = await resolveHiddenGalleryIds(
    items.map((item) => item.id),
    options?.db
  );

  if (!result.ok && options?.strict) {
    return { ok: false, items: [] };
  }

  if (result.hiddenIds.size === 0) {
    return { ok: true, items: [...items] };
  }

  return {
    ok: true,
    items: items.filter((item) => !result.hiddenIds.has(item.id)),
  };
}

/**
 * Determine whether a gallery is currently hidden (`hidden_at IS NOT NULL`).
 * 1. Checks TTL-bounded Redis visibility key `gallery:vis:{id}` (`"hidden"` / `"visible"` —
 *    zero DB queries on both hidden and visible cache hits).
 * 2. On cache miss, queries Neon Postgres authoritatively and backfills via
 *    `SET gallery:vis:{id} <status> EX 300 NX` to avoid clobbering concurrent hide/unhide writes.
 * 3. Falls back to Redis Set `gallery:hidden` only when DB is unavailable or errors.
 */
export async function isGalleryHidden(
  galleryId: number,
  dbClient?: DbClient | null
): Promise<boolean> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) return false;

  const member = String(id);
  const redis = getRedis();
  if (redis && typeof (redis as { get?: unknown }).get === "function") {
    try {
      const cached = await redis.get<string | null>(galleryVisibilityKey(id));
      if (cached === "hidden") return true;
      if (cached === "visible") return false;
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis visibility get failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  let db: DbClient | null = null;
  if (dbClient !== undefined) {
    db = dbClient;
  } else {
    try {
      db = getDb();
    } catch (error) {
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
      if (redis) {
        await backfillVisibilityCache(redis, id, isHidden);
      }
      return isHidden;
    } catch (error) {
      console.warn(
        "[gallery-hidden] DB lookup failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (redis && typeof (redis as { sismember?: unknown }).sismember === "function") {
    try {
      const isMember = await redis.sismember(GALLERY_HIDDEN_SET_KEY, member);
      if (Number(isMember) === 1) {
        return true;
      }
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis sismember failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  return false;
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
 *    syncs `gallery:hidden` with bounded TTL (retrying once on error), and removes from `/popular`.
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
    await syncRedisVisibilityWithRetry(redis, id, true);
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
 * overwriting Redis visibility cache to `"visible"` (EX 300) and removing from `gallery:hidden`
 * with bounded TTL, and revalidating public catalog & detail caches.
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
    await syncRedisVisibilityWithRetry(redis, id, false);
  }

  safeRevalidateCatalogCaches(id);
}
