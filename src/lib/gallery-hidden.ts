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
  if (
    members.length === 0 ||
    typeof (redis as { sadd?: unknown }).sadd !== "function"
  ) {
    return;
  }
  const chunkSize = 500;
  for (let i = 0; i < members.length; i += chunkSize) {
    const chunk = members.slice(i, i + chunkSize);
    await redis.sadd(GALLERY_HIDDEN_SET_KEY, chunk[0]!, ...chunk.slice(1));
  }
}

/**
 * Synchronize the complete set of hidden gallery IDs from Neon Postgres into Redis
 * (`gallery:hidden`), clear any legacy TTL via `PERSIST`, and set `gallery:hidden:ready = "1"`.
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

    if (typeof (redis as { set?: unknown }).set === "function") {
      await redis.set(GALLERY_HIDDEN_READY_KEY, "1");
    }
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
      if (typeof (redis as { sadd?: unknown }).sadd === "function") {
        await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
      }
      await persistHiddenSet(redis);
      if (typeof (redis as { set?: unknown }).set === "function") {
        await redis.set(visKey, "hidden", { ex: GALLERY_VISIBILITY_TTL_S });
      }
    } else if (confirmedFromDb) {
      if (typeof (redis as { srem?: unknown }).srem === "function") {
        await redis.srem(GALLERY_HIDDEN_SET_KEY, member);
      }
      await persistHiddenSet(redis);
      if (typeof (redis as { del?: unknown }).del === "function") {
        await redis.del(visKey);
      }
    } else if (typeof (redis as { del?: unknown }).del === "function") {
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

  if (applied && confirmedFromDb) {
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
  if (typeof (redis as { get?: unknown }).get === "function") {
    const ready = await redis.get<string | number | boolean | null>(
      GALLERY_HIDDEN_READY_KEY
    );
    return ready === "1" || ready === 1 || ready === true;
  }

  if (typeof (redis as { exists?: unknown }).exists === "function") {
    const count = await redis.exists(GALLERY_HIDDEN_READY_KEY);
    return Number(count) > 0;
  }

  return false;
}

async function readHiddenIdsFromRedis(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  ids: readonly number[]
): Promise<{ ok: boolean; hiddenIds: Set<number> }> {
  const hiddenIds = new Set<number>();
  const needSetCheck: number[] = [];
  const unresolvedSet = new Set<number>();
  let checkedAny = false;
  let setChecked = false;
  let unresolvedHitCount = 0;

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
        } else {
          // Even cached "visible" entries must be cross-checked against gallery:hidden
          // so a stale visibility mirror can never bypass a confirmed hide.
          needSetCheck.push(id);
          if (val !== "visible") {
            unresolvedSet.add(id);
          }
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
        } else {
          needSetCheck.push(id);
          if (val !== "visible") {
            unresolvedSet.add(id);
          }
        }
      }
    } else {
      for (const id of ids) {
        needSetCheck.push(id);
        unresolvedSet.add(id);
      }
    }

    if (needSetCheck.length > 0) {
      if (typeof (redis as { smismember?: unknown }).smismember === "function") {
        checkedAny = true;
        setChecked = true;
        const flags = await redis.smismember(
          GALLERY_HIDDEN_SET_KEY,
          needSetCheck.map(String)
        );
        if (!Array.isArray(flags) || flags.length !== needSetCheck.length) {
          return { ok: false, hiddenIds };
        }
        for (let i = 0; i < needSetCheck.length; i += 1) {
          const id = needSetCheck[i]!;
          if (Number(flags[i]) === 1) {
            hiddenIds.add(id);
            if (unresolvedSet.has(id)) {
              unresolvedHitCount += 1;
            }
          }
        }
      } else if (
        typeof (redis as { sismember?: unknown }).sismember === "function"
      ) {
        checkedAny = true;
        setChecked = true;
        const flags = await Promise.all(
          needSetCheck.map((id) =>
            redis.sismember(GALLERY_HIDDEN_SET_KEY, String(id))
          )
        );
        for (let i = 0; i < needSetCheck.length; i += 1) {
          const id = needSetCheck[i]!;
          if (Number(flags[i]) === 1) {
            hiddenIds.add(id);
            if (unresolvedSet.has(id)) {
              unresolvedHitCount += 1;
            }
          }
        }
      } else if (unresolvedSet.size > 0) {
        return { ok: false, hiddenIds };
      }
    }

    if (!checkedAny) {
      return { ok: false, hiddenIds };
    }

    if (unresolvedSet.size > 0) {
      if (!setChecked) {
        return { ok: false, hiddenIds };
      }
      const allUnresolvedConfirmedHidden =
        unresolvedHitCount === unresolvedSet.size;
      if (!allUnresolvedConfirmedHidden) {
        const canProbeReady =
          typeof (redis as { get?: unknown }).get === "function" ||
          typeof (redis as { exists?: unknown }).exists === "function";
        if (canProbeReady) {
          const initialized = await isRedisHiddenSetInitialized(redis);
          if (!initialized) {
            return { ok: false, hiddenIds };
          }
        } else {
          return { ok: false, hiddenIds };
        }
      }
    }

    return { ok: true, hiddenIds };
  } catch (error) {
    console.warn(
      "[gallery-hidden] Redis batch lookup failed:",
      sanitizeDbErrorMessage(error)
    );
    return { ok: false, hiddenIds };
  }
}

async function resolveHiddenGalleryIds(
  galleryIds: readonly number[],
  dbClient?: DbClient | null,
  options?: { preferRedisCache?: boolean }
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
  if (options?.preferRedisCache && redis) {
    const redisResult = await readHiddenIdsFromRedis(redis, ids);
    if (redisResult.ok) {
      return redisResult;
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
      if (redis) {
        await syncHiddenIdsFromDbRead(redis, hiddenIds);
      }
      return { ok: true, hiddenIds };
    } catch (error) {
      console.warn(
        "[gallery-hidden] Batch DB lookup failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (!options?.preferRedisCache && redis) {
    const redisResult = await readHiddenIdsFromRedis(redis, ids);
    if (redisResult.ok) {
      return redisResult;
    }
    return { ok: false, hiddenIds: new Set<number>() };
  }

  if (!dbConfigured && !redis) {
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
 * Defaults to `strict: true` (fail-closed): when backing stores are configured
 * but visibility cannot be confirmed, returns `{ ok: false, items: [] }`.
 * Set `preferRedisCache: true` for post-cache verification (checks Redis mirror
 * first, then falls back to one authoritative batch Neon query when cold).
 */
export async function filterHiddenGalleryItems<T extends { id: number }>(
  items: readonly T[],
  options?: { db?: DbClient | null; strict?: boolean; preferRedisCache?: boolean }
): Promise<FilterHiddenGalleryItemsResult<T>> {
  if (items.length === 0) {
    return { ok: true, items: [] };
  }

  const strict = options?.strict ?? true;
  const result = await resolveHiddenGalleryIds(
    items.map((item) => item.id),
    options?.db,
    { preferRedisCache: options?.preferRedisCache }
  );

  if (!result.ok && strict) {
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
 * Resolve tri-state gallery visibility (`"visible" | "hidden" | "unknown"`):
 * 1. Checks Redis `gallery:vis:{id}` and cross-checks `gallery:hidden` so a stale
 *    `"visible"` cache mirror can never bypass a confirmed hide.
 * 2. On miss or Redis error, queries Neon Postgres authoritatively and backfills
 *    via `SET gallery:vis:{id} <status> EX 300 NX`.
 * 3. When DB is unavailable or errors, falls back to Redis `gallery:hidden` ONLY
 *    if the member is confirmed hidden (`1`) or the full mirror is marked ready
 *    (`gallery:hidden:ready = "1"`).
 * 4. Returns `"unknown"` whenever visibility cannot be confirmed from a configured
 *    store, allowing callers to fail closed.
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
      if (cached === "visible") {
        if (typeof (redis as { sismember?: unknown }).sismember === "function") {
          const inHiddenSet = await redis.sismember(
            GALLERY_HIDDEN_SET_KEY,
            member
          );
          if (Number(inHiddenSet) === 1) return "hidden";
          return "visible";
        }
        return "visible";
      }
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
      if (redis) {
        await backfillVisibilityCache(redis, id, isHidden);
        if (isHidden && typeof (redis as { sadd?: unknown }).sadd === "function") {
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

  if (redis && typeof (redis as { sismember?: unknown }).sismember === "function") {
    try {
      const isMember = await redis.sismember(GALLERY_HIDDEN_SET_KEY, member);
      if (Number(isMember) === 1) {
        return "hidden";
      }
      const canProbeReady =
        typeof (redis as { get?: unknown }).get === "function" ||
        typeof (redis as { exists?: unknown }).exists === "function";
      if (canProbeReady && (await isRedisHiddenSetInitialized(redis))) {
        return "visible";
      }
      return "unknown";
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis sismember failed:",
        sanitizeDbErrorMessage(error)
      );
      return "unknown";
    }
  }

  if (!dbConfigured && !redis) {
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
    await syncRedisVisibilityFromAuthoritativeDb(db, redis, id, false);
  }

  safeRevalidateCatalogCaches(id);
}
