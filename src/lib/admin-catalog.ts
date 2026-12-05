import type { AdminGallerySummary } from "./account-types";
import type { DbRow } from "./db";

export const ADMIN_GALLERY_SELECT_COLUMNS = `
  g.id,
  g.title,
  g.category,
  g.image_count,
  g.uploaded_images,
  g.cover_image_id,
  g.hidden_at,
  g.enriched_at,
  g.updated_at,
  COALESCE((SELECT COUNT(*)::int FROM user_likes ul WHERE ul.gallery_id = g.id), 0) AS like_count
`;

function toOptionalIso(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : value;
  }
  return null;
}

/**
 * Map a `galleries` row (with `like_count`) to a serialized `AdminGallerySummary`.
 */
export function mapAdminGalleryRow(row: DbRow): AdminGallerySummary {
  const coverRaw = row.cover_image_id != null ? Number(row.cover_image_id) : null;
  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    category:
      typeof row.category === "string" && row.category.trim()
        ? row.category.trim()
        : null,
    imageCount: Math.max(0, Number(row.image_count ?? 0) || 0),
    uploadedImages: Math.max(0, Number(row.uploaded_images ?? 0) || 0),
    coverImageId:
      coverRaw !== null && Number.isFinite(coverRaw) && coverRaw > 0
        ? Math.floor(coverRaw)
        : null,
    likeCount: Math.max(0, Number(row.like_count ?? 0) || 0),
    hiddenAt: toOptionalIso(row.hidden_at),
    enrichedAt: toOptionalIso(row.enriched_at),
    updatedAt: toOptionalIso(row.updated_at) ?? new Date(0).toISOString(),
  };
}
