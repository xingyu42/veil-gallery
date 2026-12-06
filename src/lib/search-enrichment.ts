import { after } from "next/server";
import { getDb, type DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { availableImages } from "./search-sql";
import {
  dedupeTags,
  normalizeSearchTags,
  normalizeSearchText,
  normalizeSearchTitle,
} from "./search-normalize";
import type { GalleryDetail, ImageMeta } from "./types";

function cleanOptionalText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Deduplicate raw tags and drop redundant tags that merely repeat the gallery title
 * (either with or without trailing count markers such as `(70P)`).
 */
export function cleanGalleryTags(
  tags: readonly string[] | null | undefined,
  title?: string | null
): string[] {
  if (!tags || tags.length === 0) return [];
  const rawTitleNorm = title ? normalizeSearchText(title) : "";
  const strippedTitleNorm = title ? normalizeSearchTitle(title) : "";

  const deduped = dedupeTags(tags);
  if (!rawTitleNorm && !strippedTitleNorm) return deduped;

  return deduped.filter((tag) => {
    const rawTagNorm = normalizeSearchText(tag);
    if (!rawTagNorm) return false;
    if (rawTitleNorm && rawTagNorm === rawTitleNorm) return false;
    if (strippedTitleNorm && rawTagNorm === strippedTitleNorm) return false;
    return true;
  });
}

async function delistZeroUploadGallery(
  db: DbClient,
  gallery: GalleryDetail,
  expectedUpdatedAt?: string | null
): Promise<void> {
  const updatedAt = gallery.updated_at?.trim() || null;
  if (updatedAt === null && expectedUpdatedAt === undefined) {
    return;
  }

  const uploaded = Math.max(0, gallery.uploaded_images ?? 0);
  const status = gallery.status ?? "ready";
  const coverImageId = gallery.cover?.image_id ?? gallery.cover_image_id ?? null;

  if (updatedAt !== null) {
    await db.query(
      `UPDATE galleries
       SET uploaded_images = $2,
           status = $3,
           cover_image_id = $4,
           updated_at = COALESCE(GREATEST(updated_at, $5::timestamptz), updated_at),
           enriched_at = NULL,
           synced_at = NOW()
       WHERE id = $1
         AND (
           uploaded_images > 0
           OR cover_image_id IS NOT NULL
           OR (updated_at IS NOT NULL AND $5::timestamptz > updated_at)
         )
         AND (updated_at IS NULL OR $5::timestamptz >= updated_at)`,
      [gallery.id, uploaded, status, coverImageId, updatedAt]
    );
    return;
  }

  await db.query(
    `UPDATE galleries
     SET uploaded_images = $2,
         status = $3,
         cover_image_id = $4,
         enriched_at = NULL,
         synced_at = NOW()
     WHERE id = $1
       AND (uploaded_images > 0 OR cover_image_id IS NOT NULL)
       AND updated_at IS NOT DISTINCT FROM $5::timestamptz`,
    [gallery.id, uploaded, status, coverImageId, expectedUpdatedAt ?? null]
  );
}

/**
 * Read-through write of Gallery Enrichment (and Displayable Gallery summary)
 * from a single-gallery detail response. Strictly fail-open unless
 * `options.throwOnDbError` is set (used by offline batch sync).
 */
export async function upsertGalleryEnrichmentFromDetail(
  gallery: GalleryDetail,
  dbClient?: DbClient | null,
  options?: { throwOnDbError?: boolean; expectedUpdatedAt?: string | null }
): Promise<boolean> {
  const db = dbClient === undefined ? getDb() : dbClient;
  if (!db) return false;

  const usableImages = Array.isArray(gallery.images)
    ? availableImages(gallery.images)
    : [];
  const hasExplicitUploaded =
    typeof gallery.uploaded_images === "number" &&
    Number.isFinite(gallery.uploaded_images);
  const uploadedImages = hasExplicitUploaded
    ? gallery.uploaded_images!
    : usableImages.length;
  const explicitCoverId =
    gallery.cover?.image_id ?? gallery.cover_image_id ?? null;
  const coverImageId = explicitCoverId ?? usableImages[0]?.id ?? null;

  if (hasExplicitUploaded && gallery.uploaded_images! <= 0) {
    try {
      await delistZeroUploadGallery(db, gallery, options?.expectedUpdatedAt);
    } catch (error) {
      if (options?.throwOnDbError) throw error;
      console.warn(
        `[search-enrichment] Failed to delist zero-upload gallery ${gallery.id}:`,
        sanitizeDbErrorMessage(error)
      );
    }
    return false;
  }

  if (uploadedImages <= 0 || coverImageId === null) {
    return false;
  }

  const searchTitle = normalizeSearchTitle(gallery.title);
  const dedupedTags = dedupeTags(Array.isArray(gallery.tags) ? gallery.tags : []);
  const cleanedSearchTags = cleanGalleryTags(dedupedTags, gallery.title);
  const searchTags = normalizeSearchTags(cleanedSearchTags, searchTitle);

  const hasTimestamp = Boolean(gallery.updated_at?.trim());
  const hasExplicitImageCount =
    typeof gallery.image_count === "number" &&
    Number.isFinite(gallery.image_count);
  const isFresher = hasTimestamp
    ? "EXCLUDED.updated_at >= galleries.updated_at"
    : "FALSE";
  const isDisplayable =
    "(galleries.uploaded_images > 0 AND galleries.cover_image_id IS NOT NULL)";
  const canUpdateDisplay = hasTimestamp
    ? `(EXCLUDED.updated_at > galleries.updated_at OR (${isDisplayable} AND EXCLUDED.updated_at >= galleries.updated_at))`
    : "FALSE";
  const canUpdateMeta = `(galleries.enriched_at IS NULL OR ${isFresher})`;

  const coverAttrExpr = (
    col: "cover_width" | "cover_height" | "cover_orientation" | "cover_file_name"
  ) =>
    `CASE WHEN ${canUpdateDisplay} THEN COALESCE(EXCLUDED.${col}, galleries.${col}) ELSE galleries.${col} END`;
  const modelAttrExpr = (
    col: "model_name" | "model_name_cn" | "release_time",
    explicit: boolean
  ) =>
    explicit
      ? `CASE WHEN ${canUpdateMeta} THEN EXCLUDED.${col} ELSE galleries.${col} END`
      : `CASE WHEN ${canUpdateMeta} THEN COALESCE(EXCLUDED.${col}, galleries.${col}) ELSE galleries.${col} END`;

  const uploadedExpr = hasExplicitUploaded
    ? `CASE WHEN ${canUpdateDisplay} THEN EXCLUDED.uploaded_images ELSE galleries.uploaded_images END`
    : `CASE WHEN ${canUpdateDisplay} THEN GREATEST(galleries.uploaded_images, EXCLUDED.uploaded_images) ELSE galleries.uploaded_images END`;
  const imageCountExpr = hasExplicitImageCount
    ? `CASE WHEN ${canUpdateDisplay} THEN EXCLUDED.image_count ELSE galleries.image_count END`
    : `CASE WHEN ${canUpdateDisplay} THEN GREATEST(galleries.image_count, EXCLUDED.image_count) ELSE galleries.image_count END`;
  const coverIdExpr =
    explicitCoverId !== null
      ? `CASE WHEN ${canUpdateDisplay} THEN COALESCE(EXCLUDED.cover_image_id, galleries.cover_image_id) ELSE galleries.cover_image_id END`
      : `CASE WHEN ${canUpdateDisplay} THEN COALESCE(galleries.cover_image_id, EXCLUDED.cover_image_id) ELSE galleries.cover_image_id END`;

  const enrichedAtConflictExpr = hasTimestamp
    ? "CASE WHEN EXCLUDED.updated_at >= galleries.updated_at THEN NOW() ELSE galleries.enriched_at END"
    : "COALESCE(galleries.enriched_at, NOW())";
  const conflictWhere = hasTimestamp
    ? "WHERE galleries.enriched_at IS NULL OR EXCLUDED.updated_at >= galleries.updated_at"
    : "WHERE galleries.enriched_at IS NULL";

  try {
    await db.query(
      `INSERT INTO galleries (
         id, title, search_title, search_tags, series_number, category,
         image_count, uploaded_images, status,
         cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name,
         updated_at, model_name, model_name_cn, tags, release_time,
         synced_at, enriched_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10, $11, $12, $13, $14,
         $15::timestamptz, $16, $17, $18::text[], $19::timestamptz,
         NOW(), NOW()
       )
       ON CONFLICT (id) DO UPDATE SET
         title = CASE WHEN ${isFresher} THEN EXCLUDED.title ELSE COALESCE(NULLIF(galleries.title, ''), EXCLUDED.title) END,
         search_title = CASE WHEN ${isFresher} THEN EXCLUDED.search_title WHEN NULLIF(galleries.title, '') IS NULL AND NULLIF(EXCLUDED.title, '') IS NOT NULL THEN EXCLUDED.search_title ELSE galleries.search_title END,
         search_tags = CASE WHEN ${canUpdateMeta} THEN EXCLUDED.search_tags ELSE galleries.search_tags END,
         series_number = CASE WHEN ${isFresher} THEN COALESCE(EXCLUDED.series_number, galleries.series_number) ELSE COALESCE(galleries.series_number, EXCLUDED.series_number) END,
         category = CASE WHEN ${isFresher} THEN COALESCE(EXCLUDED.category, galleries.category) ELSE COALESCE(galleries.category, EXCLUDED.category) END,
         image_count = ${imageCountExpr},
         uploaded_images = ${uploadedExpr},
         status = CASE WHEN ${canUpdateDisplay} THEN EXCLUDED.status ELSE galleries.status END,
         cover_image_id = ${coverIdExpr},
         cover_width = ${coverAttrExpr("cover_width")},
         cover_height = ${coverAttrExpr("cover_height")},
         cover_orientation = ${coverAttrExpr("cover_orientation")},
         cover_file_name = ${coverAttrExpr("cover_file_name")},
         updated_at = ${hasTimestamp ? "GREATEST(galleries.updated_at, EXCLUDED.updated_at)" : "galleries.updated_at"},
         model_name = ${modelAttrExpr("model_name", gallery.model_name !== undefined)},
         model_name_cn = ${modelAttrExpr("model_name_cn", gallery.model_name_cn !== undefined)},
         tags = CASE WHEN ${canUpdateMeta} THEN EXCLUDED.tags ELSE galleries.tags END,
         release_time = ${modelAttrExpr("release_time", gallery.release_time !== undefined)},
         enriched_at = ${enrichedAtConflictExpr},
         synced_at = NOW()
       ${conflictWhere}`,
      [
        gallery.id,
        gallery.title,
        searchTitle,
        searchTags,
        gallery.series_number ?? null,
        cleanOptionalText(gallery.category),
        gallery.image_count ?? uploadedImages,
        uploadedImages,
        gallery.status ?? "ready",
        coverImageId,
        gallery.cover?.width ?? null,
        gallery.cover?.height ?? null,
        gallery.cover?.orientation ?? null,
        gallery.cover?.file_name ?? null,
        gallery.updated_at?.trim() || "1970-01-01T00:00:00.000Z",
        cleanOptionalText(gallery.model_name),
        cleanOptionalText(gallery.model_name_cn),
        dedupedTags,
        cleanOptionalText(gallery.release_time),
      ]
    );
    return true;
  } catch (error) {
    if (options?.throwOnDbError) throw error;
    console.warn(
      `[search-enrichment] Failed to upsert enrichment for gallery ${gallery.id}:`,
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

/**
 * Read-through write of partial Gallery Enrichment from an Image Metadata response.
 * Idempotently inserts orphan Displayable Galleries while preserving existing
 * Gallery Summary fields and `enriched_at` via simple COALESCE fill-missing rules.
 */
export async function upsertGalleryEnrichmentFromImageMeta(
  meta: ImageMeta,
  dbClient?: DbClient | null
): Promise<boolean> {
  const db = dbClient === undefined ? getDb() : dbClient;
  if (!db) return false;

  const gallery = meta.gallery;
  if (!gallery || !gallery.id || !gallery.title?.trim()) {
    return false;
  }
  if (gallery.uploaded_images !== undefined && gallery.uploaded_images <= 0) {
    return false;
  }

  const explicitCoverId = gallery.cover?.image_id ?? gallery.cover_image_id ?? null;
  const coverImageId = explicitCoverId ?? meta.id;
  if (!coverImageId || coverImageId <= 0) {
    return false;
  }

  const title = gallery.title.trim();
  const usedMetaImageAsCover = explicitCoverId === null;
  const hasExplicitUploaded =
    typeof gallery.uploaded_images === "number" &&
    Number.isFinite(gallery.uploaded_images) &&
    gallery.uploaded_images > 0;
  const uploadedImages = hasExplicitUploaded ? gallery.uploaded_images! : 1;

  const searchTitle = normalizeSearchTitle(title);
  const dedupedTags = dedupeTags(Array.isArray(meta.tags) ? meta.tags : []);
  const cleanedSearchTags = cleanGalleryTags(dedupedTags, title);
  const searchTags = normalizeSearchTags(cleanedSearchTags, searchTitle);

  try {
    await db.query(
      `INSERT INTO galleries (
         id, title, search_title, search_tags, series_number, category,
         image_count, uploaded_images, status,
         cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name,
         updated_at, model_name, model_name_cn, tags, release_time,
         synced_at, enriched_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9,
         $10, $11, $12, $13, $14,
         $15::timestamptz, $16, $17, $18::text[], $19::timestamptz,
         NOW(), NULL
       )
       ON CONFLICT (id) DO UPDATE SET
         title = COALESCE(NULLIF(galleries.title, ''), NULLIF(EXCLUDED.title, '')),
         search_title = CASE WHEN NULLIF(galleries.title, '') IS NULL AND NULLIF(EXCLUDED.title, '') IS NOT NULL THEN EXCLUDED.search_title ELSE galleries.search_title END,
         search_tags = CASE WHEN galleries.search_tags = '' THEN EXCLUDED.search_tags ELSE galleries.search_tags END,
         series_number = COALESCE(galleries.series_number, EXCLUDED.series_number),
         category = COALESCE(NULLIF(BTRIM(galleries.category), ''), EXCLUDED.category),
         image_count = CASE WHEN galleries.image_count <= 0 THEN EXCLUDED.image_count ELSE galleries.image_count END,
         uploaded_images = galleries.uploaded_images,
         cover_image_id = COALESCE(galleries.cover_image_id, EXCLUDED.cover_image_id),
         cover_width = CASE WHEN galleries.cover_image_id IS NULL OR galleries.cover_image_id = EXCLUDED.cover_image_id THEN COALESCE(galleries.cover_width, EXCLUDED.cover_width) ELSE galleries.cover_width END,
         cover_height = CASE WHEN galleries.cover_image_id IS NULL OR galleries.cover_image_id = EXCLUDED.cover_image_id THEN COALESCE(galleries.cover_height, EXCLUDED.cover_height) ELSE galleries.cover_height END,
         cover_orientation = CASE WHEN galleries.cover_image_id IS NULL OR galleries.cover_image_id = EXCLUDED.cover_image_id THEN COALESCE(galleries.cover_orientation, EXCLUDED.cover_orientation) ELSE galleries.cover_orientation END,
         cover_file_name = CASE WHEN galleries.cover_image_id IS NULL OR galleries.cover_image_id = EXCLUDED.cover_image_id THEN COALESCE(galleries.cover_file_name, EXCLUDED.cover_file_name) ELSE galleries.cover_file_name END,
         model_name = COALESCE(galleries.model_name, EXCLUDED.model_name),
         model_name_cn = COALESCE(galleries.model_name_cn, EXCLUDED.model_name_cn),
         tags = CASE WHEN cardinality(galleries.tags) = 0 THEN EXCLUDED.tags ELSE galleries.tags END,
         release_time = COALESCE(galleries.release_time, EXCLUDED.release_time),
         enriched_at = galleries.enriched_at,
         synced_at = NOW()
       WHERE galleries.uploaded_images > 0 AND galleries.cover_image_id IS NOT NULL AND galleries.enriched_at IS NULL`,
      [
        gallery.id,
        title,
        searchTitle,
        searchTags,
        cleanOptionalText(gallery.series_number),
        cleanOptionalText(gallery.category),
        Math.max(uploadedImages, gallery.image_count ?? uploadedImages),
        uploadedImages,
        gallery.status ?? "ready",
        coverImageId,
        gallery.cover?.width ?? (usedMetaImageAsCover ? (meta.width ?? null) : null),
        gallery.cover?.height ?? (usedMetaImageAsCover ? (meta.height ?? null) : null),
        gallery.cover?.orientation ?? (usedMetaImageAsCover ? (meta.orientation ?? null) : null),
        gallery.cover?.file_name ?? null,
        gallery.updated_at?.trim() || "1970-01-01T00:00:00.000Z",
        cleanOptionalText(meta.model_name ?? gallery.model_name),
        cleanOptionalText(meta.model_name_cn ?? gallery.model_name_cn),
        dedupedTags,
        cleanOptionalText(meta.release_time ?? gallery.release_time),
      ]
    );
    return true;
  } catch (error) {
    console.warn(
      `[search-enrichment] Failed to upsert partial enrichment for gallery ${gallery.id}:`,
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

/**
 * Schedule an async Gallery Enrichment write via Next.js `after()`.
 * Strictly fail-open: never throws even if called outside a request scope.
 */
export function scheduleGalleryEnrichment(task: () => Promise<unknown>): void {
  try {
    after(async () => {
      try {
        await task();
      } catch (error) {
        console.warn(
          "[search-enrichment] Async enrichment task failed:",
          sanitizeDbErrorMessage(error)
        );
      }
    });
  } catch (error) {
    console.warn(
      "[search-enrichment] Failed to schedule after() task:",
      sanitizeDbErrorMessage(error)
    );
  }
}

/**
 * Populate enrichment metadata (model names, normalized tags, release_time) onto an
 * already-displayable gallery row when `/v1/gallery/:id` lacks a cover or page-1 uploads,
 * preserving existing display state and advancing `enriched_at` so the hourly queue progresses.
 */
export async function updateExistingEnrichmentFromDetail(
  gallery: GalleryDetail,
  dbClient?: DbClient | null
): Promise<boolean> {
  const db = dbClient === undefined ? getDb() : dbClient;
  if (!db) return false;
  const title = cleanOptionalText(gallery.title);
  const searchTitle = title ? normalizeSearchTitle(title) : null;
  const dedupedTags = dedupeTags(gallery.tags ?? []);
  const cleanedSearchTags = cleanGalleryTags(dedupedTags, title);
  const searchTags = normalizeSearchTags(cleanedSearchTags, searchTitle ?? "");
  const updatedAt = gallery.updated_at?.trim() || null;

  const updatedRows = await db.query(
    `UPDATE galleries
     SET title = COALESCE($2, title),
         search_title = COALESCE($3, search_title),
         search_tags = $4,
         tags = $5::text[],
         series_number = COALESCE($6, series_number),
         category = COALESCE($7, category),
         model_name = CASE WHEN $12::boolean THEN $8 ELSE COALESCE($8, model_name) END,
         model_name_cn = CASE WHEN $13::boolean THEN $9 ELSE COALESCE($9, model_name_cn) END,
         release_time = CASE WHEN $14::boolean THEN $10::timestamptz ELSE COALESCE($10::timestamptz, release_time) END,
         updated_at = COALESCE(GREATEST(updated_at, $11::timestamptz), updated_at),
         enriched_at = NOW(),
         synced_at = NOW()
     WHERE id = $1
       AND uploaded_images > 0
       AND cover_image_id IS NOT NULL
       AND (
         ($11::timestamptz IS NOT NULL AND (updated_at IS NULL OR $11::timestamptz >= updated_at))
         OR ($11::timestamptz IS NULL AND enriched_at IS NULL)
       )
     RETURNING id`,
    [
      gallery.id,
      title,
      searchTitle,
      searchTags,
      dedupedTags,
      cleanOptionalText(gallery.series_number),
      cleanOptionalText(gallery.category),
      cleanOptionalText(gallery.model_name),
      cleanOptionalText(gallery.model_name_cn),
      cleanOptionalText(gallery.release_time),
      updatedAt,
      gallery.model_name !== undefined,
      gallery.model_name_cn !== undefined,
      gallery.release_time !== undefined,
    ]
  );

  return updatedRows.length > 0;
}

export type DetailEnrichmentSyncStatus =
  | "upserted"
  | "delisted"
  | "updated_existing"
  | "skipped";

/**
 * Upsert full Gallery Enrichment from a detail payload, falling back to updating
 * metadata on an existing displayable row when the detail lacks cover/page-1 uploads
 * without reporting authoritative `uploaded_images <= 0`.
 */
export async function syncGalleryDetailEnrichment(
  detail: GalleryDetail,
  dbClient?: DbClient | null,
  options?: { throwOnDbError?: boolean; expectedUpdatedAt?: string | null }
): Promise<DetailEnrichmentSyncStatus> {
  const saved = await upsertGalleryEnrichmentFromDetail(
    detail,
    dbClient,
    options
  );
  if (saved) {
    return "upserted";
  }

  const hasAuthoritativeZeroUploads =
    typeof detail.uploaded_images === "number" &&
    Number.isFinite(detail.uploaded_images) &&
    detail.uploaded_images <= 0;
  if (hasAuthoritativeZeroUploads) {
    return "delisted";
  }

  const metadataSaved = await updateExistingEnrichmentFromDetail(
    detail,
    dbClient
  );
  return metadataSaved ? "updated_existing" : "skipped";
}
