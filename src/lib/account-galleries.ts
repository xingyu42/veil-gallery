import { parsePositiveIntId } from "./account-types";
import { getGallery } from "./api";
import type { DbClient, DbRow } from "./db";
import {
  scheduleGalleryEnrichment,
  upsertGalleryEnrichmentFromDetail,
} from "./search-enrichment";
import { mapRowToGalleryListItem } from "./search-galleries";
import type { GalleryListItem } from "./types";

const MAX_MISSING_ENRICHMENT_PER_PAGE = 5;

export const JOINED_GALLERY_SELECT_COLUMNS = `
  g.id, g.title, g.series_number, g.category,
  g.image_count, g.uploaded_images, g.status, g.updated_at,
  g.cover_image_id, g.cover_width, g.cover_height, g.cover_orientation, g.cover_file_name
`;

/**
 * Map a `LEFT JOIN galleries g ON g.id = t.gallery_id` row to a `GalleryListItem`.
 * Falls back to a minimal placeholder when `g.id` is null (gallery not yet synced).
 */
export function mapJoinedGalleryRow(row: DbRow): GalleryListItem {
  if (row.id != null) {
    return mapRowToGalleryListItem(row);
  }

  const galleryId = Number(row.gallery_id ?? 0);
  return {
    id: galleryId,
    title: `图集 #${galleryId}`,
    series_number: null,
    category: null,
    image_count: 0,
    uploaded_images: 0,
    status: "ready",
    updated_at: "",
    cover: null,
  };
}

/**
 * Schedule a fail-open `after()` fetch and enrichment write for a gallery known
 * to be absent from `galleries`.
 */
export function enqueueGalleryEnrichment(db: DbClient, galleryId: number): void {
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) {
    return;
  }
  scheduleGalleryEnrichment(async () => {
    const detail = await getGallery(String(galleryId));
    await upsertGalleryEnrichmentFromDetail(detail, db);
  });
}

/**
 * Check if `galleryId` exists in `galleries`; if absent, schedule a fail-open
 * server-side `after()` fetch + enrichment write without ever trusting client metadata.
 */
export async function scheduleMissingGalleryEnrichment(
  db: DbClient,
  galleryId: number
): Promise<void> {
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) {
    return;
  }

  try {
    const existing = await db.query(
      "SELECT 1 FROM galleries WHERE id = $1 LIMIT 1",
      [galleryId]
    );
    if (existing.length > 0) {
      return;
    }
  } catch {
    return;
  }

  enqueueGalleryEnrichment(db, galleryId);
}

/**
 * Schedule fail-open server-side `after()` enrichment once per distinct missing
 * `gallery_id` (`row.id == null`) from a `LEFT JOIN galleries` list query,
 * bounded to `maxPerPage` galleries (default 5) per page read.
 */
export function scheduleMissingGalleriesEnrichment(
  db: DbClient,
  rows: readonly DbRow[],
  maxPerPage = MAX_MISSING_ENRICHMENT_PER_PAGE
): void {
  const cap = Math.max(0, Math.floor(maxPerPage));
  if (cap === 0 || rows.length === 0) return;

  const seen = new Set<number>();
  let scheduled = 0;

  for (const row of rows) {
    if (row.id != null) continue;
    const galleryId = parsePositiveIntId(row.gallery_id);
    if (galleryId === null || seen.has(galleryId)) continue;
    seen.add(galleryId);
    enqueueGalleryEnrichment(db, galleryId);
    scheduled += 1;
    if (scheduled >= cap) break;
  }
}
