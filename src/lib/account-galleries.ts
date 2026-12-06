import { parsePositiveIntId } from "./account-types";
import { getGallery } from "./api";
import type { DbClient, DbRow } from "./db";
import {
  scheduleGalleryEnrichment,
  upsertGalleryEnrichmentFromDetail,
} from "./search-enrichment";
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
    const coverId = row.cover_image_id != null ? Number(row.cover_image_id) : null;
    const updatedAt =
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at ?? "");

    return {
      id: Number(row.id),
      title: String(row.title ?? ""),
      series_number: row.series_number != null ? String(row.series_number) : null,
      category: row.category != null ? String(row.category) : null,
      image_count: Number(row.image_count ?? 0),
      uploaded_images: Number(row.uploaded_images ?? 0),
      status: String(row.status ?? "ready"),
      updated_at: updatedAt,
      cover:
        coverId !== null
          ? {
              image_id: coverId,
              width: row.cover_width != null ? Number(row.cover_width) : null,
              height: row.cover_height != null ? Number(row.cover_height) : null,
              orientation:
                row.cover_orientation != null
                  ? String(row.cover_orientation)
                  : null,
              ...(row.cover_file_name
                ? { file_name: String(row.cover_file_name) }
                : {}),
            }
          : null,
    };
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

function enqueueGalleryEnrichment(db: DbClient, galleryId: number): void {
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
