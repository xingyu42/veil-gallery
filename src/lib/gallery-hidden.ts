import { revalidatePath } from "next/cache";
import { parsePositiveIntId } from "./account-types";
import { getDb, type DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { removeGalleryFromPopular } from "./gallery-views";
import { getRedis } from "./redis";

export const GALLERY_HIDDEN_SET_KEY = "gallery:hidden";

function safeRevalidateGalleryPath(galleryId: number): void {
  try {
    revalidatePath(`/gallery/${galleryId}`);
  } catch {
    // Ignore outside Next.js request/cache contexts (e.g. unit tests, CLI scripts).
  }
}

/**
 * Determine whether a gallery is currently hidden (`hidden_at IS NOT NULL`).
 * Checks Redis Set `gallery:hidden` first (zero DB queries on hit), falling back
 * to Neon Postgres on `0` or Redis unavailability and syncing Redis only when hidden.
 * Strictly fail-open (`false`) when neither store confirms hidden status.
 */
export async function isGalleryHidden(
  galleryId: number,
  dbClient?: DbClient | null
): Promise<boolean> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) return false;

  const member = String(id);
  const redis = getRedis();
  if (redis) {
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

  const db = dbClient === undefined ? getDb() : dbClient;
  if (!db) return false;

  try {
    const rows = await db.query(
      "SELECT 1 FROM galleries WHERE id = $1 AND hidden_at IS NOT NULL LIMIT 1",
      [id]
    );
    if (rows.length > 0) {
      if (redis) {
        try {
          await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
        } catch (error) {
          console.warn(
            "[gallery-hidden] Redis sadd backfill failed:",
            sanitizeDbErrorMessage(error)
          );
        }
      }
      return true;
    }
    return false;
  } catch (error) {
    console.warn(
      "[gallery-hidden] DB lookup failed:",
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

/**
 * Hide a gallery site-wide without modifying upstream:
 * 1. Idempotently sets `galleries.hidden_at` (inserting a non-displayable placeholder if absent).
 * 2. Adds `galleryId` to Redis Set `gallery:hidden` and removes it from all `/popular` boards.
 * 3. Revalidates `/gallery/{id}` ISR cache.
 */
export async function hideGallery(
  db: DbClient,
  galleryId: number
): Promise<void> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) {
    throw new RangeError("Invalid galleryId");
  }

  await db.query(
    `INSERT INTO galleries (id, title, search_title, uploaded_images, cover_image_id, updated_at, hidden_at)
     VALUES ($1, $2, '', 0, NULL, '1970-01-01T00:00:00.000Z'::timestamptz, NOW())
     ON CONFLICT (id) DO UPDATE
     SET hidden_at = COALESCE(galleries.hidden_at, NOW())`,
    [id, `Gallery #${id}`]
  );

  const member = String(id);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.sadd(GALLERY_HIDDEN_SET_KEY, member);
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis sadd failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  await removeGalleryFromPopular(id, "all_windows");
  safeRevalidateGalleryPath(id);
}

/**
 * Restore visibility of a previously hidden gallery by clearing `galleries.hidden_at`,
 * removing it from Redis `gallery:hidden`, and revalidating `/gallery/{id}`.
 */
export async function unhideGallery(
  db: DbClient,
  galleryId: number
): Promise<void> {
  const id = parsePositiveIntId(galleryId);
  if (id === null) {
    throw new RangeError("Invalid galleryId");
  }

  await db.query(
    "UPDATE galleries SET hidden_at = NULL WHERE id = $1 RETURNING id",
    [id]
  );

  const redis = getRedis();
  if (redis) {
    try {
      await redis.srem(GALLERY_HIDDEN_SET_KEY, String(id));
    } catch (error) {
      console.warn(
        "[gallery-hidden] Redis srem failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  safeRevalidateGalleryPath(id);
}
