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

interface EnrichmentPayload {
  id: number;
  title: string;
  seriesNumber: string | null;
  category: string | null;
  imageCount: number;
  uploadedImages: number;
  status: string;
  coverImageId: number;
  hasExplicitCover: boolean;
  coverWidth: number | null;
  coverHeight: number | null;
  coverOrientation: string | null;
  coverFileName: string | null;
  updatedAt: string;
  modelName: string | null;
  modelNameCn: string | null;
  tags: string[];
  releaseTime: string | null;
  authoritativeSummary: boolean;
  authoritativeUploadedImages: boolean;
  authoritativeImageCount: boolean;
  authoritativeTimestamp: boolean;
  explicitModelName: boolean;
  explicitModelNameCn: boolean;
  explicitReleaseTime: boolean;
  markEnriched: boolean;
  throwOnDbError?: boolean;
}

async function executeEnrichmentUpsert(
  db: DbClient,
  payload: EnrichmentPayload
): Promise<boolean> {
  const searchTitle = normalizeSearchTitle(payload.title);
  const dedupedTags = dedupeTags(payload.tags);
  const cleanedSearchTags = cleanGalleryTags(dedupedTags, payload.title);
  const searchTags = normalizeSearchTags(cleanedSearchTags, searchTitle);

  const enrichedAtExpr = payload.markEnriched ? "NOW()" : "NULL";
  const isDetailFresherOrEqual = payload.authoritativeTimestamp
    ? "EXCLUDED.updated_at >= galleries.updated_at"
    : "FALSE";
  const isStrictNewer = payload.authoritativeTimestamp
    ? "EXCLUDED.updated_at > galleries.updated_at"
    : "FALSE";
  const isExistingDisplayable =
    "(galleries.uploaded_images > 0 AND galleries.cover_image_id IS NOT NULL)";
  const metaCoverAttrExpr = (
    col: "cover_width" | "cover_height" | "cover_orientation" | "cover_file_name"
  ) => `CASE
         WHEN ${isExistingDisplayable}
           AND (galleries.cover_image_id IS NULL OR galleries.cover_image_id = EXCLUDED.cover_image_id)
           THEN COALESCE(galleries.${col}, EXCLUDED.${col})
         ELSE galleries.${col}
       END`;
  const enrichedAtConflictExpr = payload.markEnriched
    ? payload.authoritativeTimestamp
      ? `CASE
           WHEN ${isDetailFresherOrEqual} THEN NOW()
           ELSE galleries.enriched_at
         END`
      : `CASE
           WHEN galleries.enriched_at IS NULL THEN NOW()
           ELSE galleries.enriched_at
         END`
    : "galleries.enriched_at";

  // Do not let stale/equal-version detail responses re-list a gallery delisted by list sync
  // or inflate an authoritative corrected count with an older cached lower bound.
  const canUpdateDisplayState = `(
    (${isStrictNewer})
    OR (
      ${isExistingDisplayable}
      AND ${isDetailFresherOrEqual}
    )
  )`;
  const updatedImagesExpr = payload.authoritativeUploadedImages
    ? `CASE
         WHEN ${canUpdateDisplayState} THEN EXCLUDED.uploaded_images
         ELSE galleries.uploaded_images
       END`
    : `CASE
         WHEN ${canUpdateDisplayState}
           THEN GREATEST(galleries.uploaded_images, EXCLUDED.uploaded_images)
         ELSE galleries.uploaded_images
       END`;
  const detailImageCountExpr = payload.authoritativeImageCount
    ? `CASE
         WHEN ${canUpdateDisplayState} THEN EXCLUDED.image_count
         ELSE galleries.image_count
       END`
    : `CASE
         WHEN ${canUpdateDisplayState}
           THEN GREATEST(galleries.image_count, EXCLUDED.image_count)
         ELSE galleries.image_count
       END`;
  const canOverwriteEnrichmentFields = `(galleries.enriched_at IS NULL OR ${isDetailFresherOrEqual})`;
  const detailModelExpr = (col: "model_name" | "model_name_cn" | "release_time", explicit: boolean) =>
    explicit
      ? `CASE
           WHEN ${isDetailFresherOrEqual} THEN EXCLUDED.${col}
           WHEN galleries.enriched_at IS NULL THEN COALESCE(EXCLUDED.${col}, galleries.${col})
           ELSE galleries.${col}
         END`
      : `CASE
           WHEN ${canOverwriteEnrichmentFields} THEN COALESCE(EXCLUDED.${col}, galleries.${col})
           ELSE COALESCE(galleries.${col}, EXCLUDED.${col})
         END`;

  const detailCoverAttrExpr = (
    col: "cover_width" | "cover_height" | "cover_orientation" | "cover_file_name"
  ) => `CASE
         WHEN ${canUpdateDisplayState} THEN ${
           payload.hasExplicitCover
             ? `CASE
                  WHEN galleries.cover_image_id IS NOT DISTINCT FROM EXCLUDED.cover_image_id
                    THEN COALESCE(EXCLUDED.${col}, galleries.${col})
                  ELSE EXCLUDED.${col}
                END`
             : `CASE
                  WHEN galleries.cover_image_id IS NULL THEN COALESCE(EXCLUDED.${col}, galleries.${col})
                  ELSE galleries.${col}
                END`
         }
         ELSE galleries.${col}
       END`;

  const onConflictSet = payload.authoritativeSummary
    ? `title = CASE
         WHEN ${isDetailFresherOrEqual} THEN EXCLUDED.title
         ELSE COALESCE(NULLIF(galleries.title, ''), EXCLUDED.title)
       END,
       search_title = CASE
         WHEN ${isDetailFresherOrEqual} THEN EXCLUDED.search_title
         WHEN NULLIF(galleries.title, '') IS NULL AND NULLIF(EXCLUDED.title, '') IS NOT NULL THEN EXCLUDED.search_title
         ELSE galleries.search_title
       END,
       search_tags = CASE
         WHEN ${canOverwriteEnrichmentFields} THEN EXCLUDED.search_tags
         ELSE galleries.search_tags
       END,
       series_number = CASE
         WHEN ${isDetailFresherOrEqual} THEN COALESCE(EXCLUDED.series_number, galleries.series_number)
         ELSE COALESCE(galleries.series_number, EXCLUDED.series_number)
       END,
       category = CASE
         WHEN ${isDetailFresherOrEqual} THEN COALESCE(EXCLUDED.category, galleries.category)
         ELSE COALESCE(galleries.category, EXCLUDED.category)
       END,
       image_count = ${detailImageCountExpr},
       uploaded_images = ${updatedImagesExpr},
       status = CASE
         WHEN ${canUpdateDisplayState} THEN EXCLUDED.status
         ELSE galleries.status
       END,
       cover_image_id = CASE
         WHEN ${canUpdateDisplayState} THEN ${
           payload.hasExplicitCover
             ? "COALESCE(EXCLUDED.cover_image_id, galleries.cover_image_id)"
             : "COALESCE(galleries.cover_image_id, EXCLUDED.cover_image_id)"
         }
         ELSE galleries.cover_image_id
       END,
       cover_width = ${detailCoverAttrExpr("cover_width")},
       cover_height = ${detailCoverAttrExpr("cover_height")},
       cover_orientation = ${detailCoverAttrExpr("cover_orientation")},
       cover_file_name = ${detailCoverAttrExpr("cover_file_name")},
       updated_at = ${
         payload.authoritativeTimestamp
           ? "GREATEST(galleries.updated_at, EXCLUDED.updated_at)"
           : "galleries.updated_at"
       },
       model_name = ${detailModelExpr("model_name", payload.explicitModelName)},
       model_name_cn = ${detailModelExpr("model_name_cn", payload.explicitModelNameCn)},
       tags = CASE
         WHEN ${canOverwriteEnrichmentFields} THEN EXCLUDED.tags
         ELSE galleries.tags
       END,
       release_time = ${detailModelExpr("release_time", payload.explicitReleaseTime)},
       enriched_at = ${enrichedAtConflictExpr}`
    : `title = COALESCE(NULLIF(galleries.title, ''), NULLIF(EXCLUDED.title, '')),
       search_title = CASE WHEN NULLIF(galleries.title, '') IS NULL AND NULLIF(EXCLUDED.title, '') IS NOT NULL THEN EXCLUDED.search_title ELSE galleries.search_title END,
       search_tags = CASE
         WHEN galleries.enriched_at IS NOT NULL THEN galleries.search_tags
         WHEN cardinality(EXCLUDED.tags) = 0 OR EXCLUDED.search_tags = '' THEN galleries.search_tags
         ELSE COALESCE((
           SELECT string_agg(tok, ' ' ORDER BY first_ord)
           FROM (
             SELECT tok, MIN(ord) AS first_ord
             FROM regexp_split_to_table(
               BTRIM(concat_ws(' ', galleries.search_tags, EXCLUDED.search_tags)),
               '\\s+'
             ) WITH ORDINALITY AS t(tok, ord)
             WHERE tok <> ''
             GROUP BY tok
           ) merged
         ), '')
       END,
       series_number = COALESCE(galleries.series_number, EXCLUDED.series_number),
       category = COALESCE(NULLIF(BTRIM(galleries.category), ''), EXCLUDED.category),
       image_count = ${
         payload.authoritativeImageCount && payload.authoritativeTimestamp
           ? `CASE
                WHEN ${isStrictNewer} AND ${isExistingDisplayable} THEN EXCLUDED.image_count
                WHEN ${isExistingDisplayable} AND galleries.image_count <= 0 THEN EXCLUDED.image_count
                ELSE galleries.image_count
              END`
           : payload.authoritativeUploadedImages && payload.authoritativeTimestamp
             ? `CASE
                  WHEN ${isStrictNewer} AND ${isExistingDisplayable}
                    THEN GREATEST(galleries.image_count, EXCLUDED.image_count)
                  WHEN ${isExistingDisplayable} AND galleries.image_count <= 0 THEN EXCLUDED.image_count
                  ELSE galleries.image_count
                END`
             : `CASE
                  WHEN ${isExistingDisplayable} AND galleries.image_count <= 0 THEN EXCLUDED.image_count
                  ELSE galleries.image_count
                END`
       },
       uploaded_images = ${
         payload.authoritativeUploadedImages && payload.authoritativeTimestamp
           ? `CASE
                WHEN ${isExistingDisplayable} AND ${isStrictNewer} THEN EXCLUDED.uploaded_images
                ELSE galleries.uploaded_images
              END`
           : "galleries.uploaded_images"
       },
       cover_image_id = CASE
         WHEN ${isExistingDisplayable} THEN COALESCE(galleries.cover_image_id, EXCLUDED.cover_image_id)
         ELSE galleries.cover_image_id
       END,
       cover_width = ${metaCoverAttrExpr("cover_width")},
       cover_height = ${metaCoverAttrExpr("cover_height")},
       cover_orientation = ${metaCoverAttrExpr("cover_orientation")},
       cover_file_name = ${metaCoverAttrExpr("cover_file_name")},
       updated_at = ${
         payload.authoritativeTimestamp
           ? `CASE
                WHEN ${isExistingDisplayable} THEN GREATEST(galleries.updated_at, EXCLUDED.updated_at)
                ELSE galleries.updated_at
              END`
           : "galleries.updated_at"
       },
       model_name = CASE
         WHEN galleries.enriched_at IS NOT NULL THEN galleries.model_name
         ELSE COALESCE(galleries.model_name, EXCLUDED.model_name)
       END,
       model_name_cn = CASE
         WHEN galleries.enriched_at IS NOT NULL THEN galleries.model_name_cn
         ELSE COALESCE(galleries.model_name_cn, EXCLUDED.model_name_cn)
       END,
       tags = CASE
         WHEN galleries.enriched_at IS NOT NULL THEN galleries.tags
         WHEN cardinality(EXCLUDED.tags) = 0 THEN galleries.tags
         ELSE ARRAY(
           SELECT x
           FROM (
             SELECT DISTINCT ON (LOWER(BTRIM(x))) x, ord
             FROM unnest(galleries.tags || EXCLUDED.tags) WITH ORDINALITY AS t(x, ord)
             ORDER BY LOWER(BTRIM(x)), ord
           ) merged
           ORDER BY ord
         )
       END,
       release_time = CASE
         WHEN galleries.enriched_at IS NOT NULL THEN galleries.release_time
         ELSE COALESCE(galleries.release_time, EXCLUDED.release_time)
       END,
       enriched_at = ${
         payload.authoritativeTimestamp
           ? `CASE
                WHEN ${isExistingDisplayable} AND ${isStrictNewer} THEN NULL
                ELSE galleries.enriched_at
              END`
           : enrichedAtConflictExpr
       }`;

  const onConflictWhere = payload.authoritativeSummary
    ? `WHERE (
         galleries.enriched_at IS NULL
         OR ${isStrictNewer}
         OR (
           ${isDetailFresherOrEqual}
           AND (
             galleries.title IS DISTINCT FROM EXCLUDED.title
             OR galleries.search_title IS DISTINCT FROM EXCLUDED.search_title
             OR galleries.search_tags IS DISTINCT FROM EXCLUDED.search_tags
             OR galleries.tags IS DISTINCT FROM EXCLUDED.tags
             OR galleries.series_number IS DISTINCT FROM COALESCE(EXCLUDED.series_number, galleries.series_number)
             OR galleries.category IS DISTINCT FROM COALESCE(EXCLUDED.category, galleries.category)
             OR galleries.model_name IS DISTINCT FROM ${
               payload.explicitModelName
                 ? "EXCLUDED.model_name"
                 : "COALESCE(EXCLUDED.model_name, galleries.model_name)"
             }
             OR galleries.model_name_cn IS DISTINCT FROM ${
               payload.explicitModelNameCn
                 ? "EXCLUDED.model_name_cn"
                 : "COALESCE(EXCLUDED.model_name_cn, galleries.model_name_cn)"
             }
             OR galleries.release_time IS DISTINCT FROM ${
               payload.explicitReleaseTime
                 ? "EXCLUDED.release_time"
                 : "COALESCE(EXCLUDED.release_time, galleries.release_time)"
             }
             ${
               payload.authoritativeImageCount
                 ? "OR galleries.image_count IS DISTINCT FROM EXCLUDED.image_count"
                 : "OR (EXCLUDED.image_count > galleries.image_count)"
             }
             ${
               payload.authoritativeUploadedImages
                 ? "OR galleries.uploaded_images IS DISTINCT FROM EXCLUDED.uploaded_images"
                 : "OR (EXCLUDED.uploaded_images > galleries.uploaded_images)"
             }
             OR galleries.status IS DISTINCT FROM EXCLUDED.status
             ${
               payload.hasExplicitCover
                 ? "OR (EXCLUDED.cover_image_id IS NOT NULL AND galleries.cover_image_id IS DISTINCT FROM EXCLUDED.cover_image_id)"
                 : ""
             }
           )
         )
       )`
    : `WHERE ${isExistingDisplayable} AND (
         ${payload.authoritativeTimestamp ? `${isStrictNewer} OR ` : ""}
         (
           galleries.enriched_at IS NULL
           AND cardinality(EXCLUDED.tags) > 0
           AND (
             EXISTS (
               SELECT 1
               FROM unnest(EXCLUDED.tags) AS _nt
               WHERE NOT EXISTS (
                 SELECT 1
                 FROM unnest(galleries.tags) AS _et
                 WHERE LOWER(BTRIM(_et)) = LOWER(BTRIM(_nt))
               )
             )
             OR (
               EXCLUDED.search_tags <> ''
               AND EXISTS (
                 SELECT 1
                 FROM regexp_split_to_table(BTRIM(EXCLUDED.search_tags), '\\s+') AS _ns
                 WHERE _ns <> ''
                   AND NOT (
                     string_to_array(BTRIM(galleries.search_tags), ' ') @> ARRAY[_ns]::text[]
                   )
               )
             )
           )
         )
         OR (galleries.image_count <= 0 AND EXCLUDED.image_count > 0)
         OR (galleries.cover_image_id IS NULL AND EXCLUDED.cover_image_id IS NOT NULL)
         OR (NULLIF(galleries.title, '') IS NULL AND NULLIF(EXCLUDED.title, '') IS NOT NULL)
         OR (galleries.series_number IS NULL AND EXCLUDED.series_number IS NOT NULL)
         OR (NULLIF(BTRIM(galleries.category), '') IS NULL AND EXCLUDED.category IS NOT NULL)
         OR (galleries.enriched_at IS NULL AND (
           (galleries.model_name IS NULL AND EXCLUDED.model_name IS NOT NULL)
           OR (galleries.model_name_cn IS NULL AND EXCLUDED.model_name_cn IS NOT NULL)
           OR (galleries.release_time IS NULL AND EXCLUDED.release_time IS NOT NULL)
         ))
       )`;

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
         NOW(), ${enrichedAtExpr}
       )
       ON CONFLICT (id) DO UPDATE SET
         ${onConflictSet}
       ${onConflictWhere}`,
      [
        payload.id,
        payload.title,
        searchTitle,
        searchTags,
        payload.seriesNumber,
        payload.category,
        payload.imageCount,
        payload.uploadedImages,
        payload.status,
        payload.coverImageId,
        payload.coverWidth,
        payload.coverHeight,
        payload.coverOrientation,
        payload.coverFileName,
        payload.updatedAt,
        payload.modelName,
        payload.modelNameCn,
        dedupedTags,
        payload.releaseTime,
      ]
    );
    return true;
  } catch (error) {
    if (payload.throwOnDbError) {
      throw error;
    }
    console.warn(
      `[search-enrichment] Failed to upsert enrichment for gallery ${payload.id}:`,
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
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
    // Detail explicitly reports zero uploaded images:
    // - With an explicit detail timestamp, version-conditionally delist any existing row.
    // - Without a detail timestamp online, preserve existing display state; offline backfill
    //   may supply `expectedUpdatedAt` from candidate selection for optimistic concurrency.
    const updatedAt = gallery.updated_at?.trim() || null;
    if (updatedAt === null && options?.expectedUpdatedAt === undefined) {
      return false;
    }
    try {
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
          [
            gallery.id,
            Math.max(0, gallery.uploaded_images!),
            gallery.status ?? "ready",
            explicitCoverId,
            updatedAt,
          ]
        );
      } else {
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
          [
            gallery.id,
            Math.max(0, gallery.uploaded_images!),
            gallery.status ?? "ready",
            explicitCoverId,
            options?.expectedUpdatedAt ?? null,
          ]
        );
      }
    } catch (error) {
      if (options?.throwOnDbError) {
        throw error;
      }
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

  return executeEnrichmentUpsert(db, {
    id: gallery.id,
    title: gallery.title,
    seriesNumber: gallery.series_number ?? null,
    category: cleanOptionalText(gallery.category),
    imageCount: gallery.image_count ?? uploadedImages,
    uploadedImages,
    status: gallery.status ?? "ready",
    coverImageId,
    hasExplicitCover: explicitCoverId !== null,
    coverWidth: gallery.cover?.width ?? null,
    coverHeight: gallery.cover?.height ?? null,
    coverOrientation: gallery.cover?.orientation ?? null,
    coverFileName: gallery.cover?.file_name ?? null,
    updatedAt: gallery.updated_at?.trim() || "1970-01-01T00:00:00.000Z",
    modelName: cleanOptionalText(gallery.model_name),
    modelNameCn: cleanOptionalText(gallery.model_name_cn),
    tags: Array.isArray(gallery.tags) ? gallery.tags : [],
    releaseTime: cleanOptionalText(gallery.release_time),
    authoritativeSummary: true,
    authoritativeUploadedImages: hasExplicitUploaded,
    authoritativeImageCount:
      typeof gallery.image_count === "number" &&
      Number.isFinite(gallery.image_count),
    authoritativeTimestamp: Boolean(gallery.updated_at?.trim()),
    explicitModelName: gallery.model_name !== undefined,
    explicitModelNameCn: gallery.model_name_cn !== undefined,
    explicitReleaseTime: gallery.release_time !== undefined,
    markEnriched: true,
    throwOnDbError: options?.throwOnDbError,
  });
}

/**
 * Read-through write of partial Gallery Enrichment from an Image Metadata response.
 * Idempotently inserts orphan Displayable Galleries while preserving existing
 * Gallery Summary fields on conflict, and keeps `enriched_at` untouched so the
 * hourly authoritative detail backfill still captures full model/tag metadata.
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

  const modelName = cleanOptionalText(meta.model_name ?? gallery.model_name);
  const modelNameCn = cleanOptionalText(
    meta.model_name_cn ?? gallery.model_name_cn
  );
  const releaseTime = cleanOptionalText(
    meta.release_time ?? gallery.release_time
  );
  const rawTags = Array.isArray(meta.tags) ? meta.tags : [];

  return executeEnrichmentUpsert(db, {
    id: gallery.id,
    title,
    seriesNumber: cleanOptionalText(gallery.series_number),
    category: cleanOptionalText(gallery.category),
    imageCount: Math.max(uploadedImages, gallery.image_count ?? uploadedImages),
    uploadedImages,
    status: gallery.status ?? "ready",
    coverImageId,
    hasExplicitCover: explicitCoverId !== null,
    coverWidth:
      gallery.cover?.width ?? (usedMetaImageAsCover ? (meta.width ?? null) : null),
    coverHeight:
      gallery.cover?.height ??
      (usedMetaImageAsCover ? (meta.height ?? null) : null),
    coverOrientation:
      gallery.cover?.orientation ??
      (usedMetaImageAsCover ? (meta.orientation ?? null) : null),
    coverFileName: gallery.cover?.file_name ?? null,
    updatedAt: gallery.updated_at?.trim() || "1970-01-01T00:00:00.000Z",
    modelName,
    modelNameCn,
    tags: rawTags,
    releaseTime,
    authoritativeSummary: false,
    authoritativeUploadedImages: hasExplicitUploaded,
    authoritativeImageCount:
      typeof gallery.image_count === "number" &&
      Number.isFinite(gallery.image_count) &&
      gallery.image_count > 0,
    authoritativeTimestamp: Boolean(gallery.updated_at?.trim()),
    explicitModelName: false,
    explicitModelNameCn: false,
    explicitReleaseTime: false,
    markEnriched: false,
  });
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

  // Never let versionless (updated_at IS NULL) or known-stale partial details overwrite already-enriched metadata
  const isDetailFresherOrEqual =
    "($11::timestamptz IS NOT NULL AND (updated_at IS NULL OR $11::timestamptz >= updated_at))";
  const isVersionlessUnenriched =
    "($11::timestamptz IS NULL AND enriched_at IS NULL)";
  const canOverwriteEnrichmentFields = `(${isDetailFresherOrEqual} OR ${isVersionlessUnenriched})`;

  const updatedRows = await db.query(
    `UPDATE galleries
     SET title = CASE
           WHEN $2::text IS NOT NULL AND ${isDetailFresherOrEqual} THEN $2
           WHEN $2::text IS NOT NULL AND NULLIF(title, '') IS NULL THEN $2
           ELSE title
         END,
         search_title = CASE
           WHEN $3::text IS NOT NULL AND ${isDetailFresherOrEqual} THEN $3
           WHEN NULLIF(title, '') IS NULL AND NULLIF($2::text, '') IS NOT NULL THEN $3
           ELSE search_title
         END,
         search_tags = CASE
           WHEN ${canOverwriteEnrichmentFields} THEN $4
           ELSE search_tags
         END,
         tags = CASE
           WHEN ${canOverwriteEnrichmentFields} THEN $5::text[]
           ELSE tags
         END,
         series_number = CASE
           WHEN ${isDetailFresherOrEqual} THEN COALESCE($6, series_number)
           ELSE COALESCE(series_number, $6)
         END,
         category = CASE
           WHEN ${isDetailFresherOrEqual} THEN COALESCE($7, category)
           ELSE COALESCE(category, $7)
         END,
         model_name = CASE
           WHEN $12::boolean AND ${isDetailFresherOrEqual} THEN $8
           WHEN ${isVersionlessUnenriched} THEN COALESCE($8, model_name)
           WHEN NOT $12::boolean THEN COALESCE(model_name, $8)
           ELSE model_name
         END,
         model_name_cn = CASE
           WHEN $13::boolean AND ${isDetailFresherOrEqual} THEN $9
           WHEN ${isVersionlessUnenriched} THEN COALESCE($9, model_name_cn)
           WHEN NOT $13::boolean THEN COALESCE(model_name_cn, $9)
           ELSE model_name_cn
         END,
         release_time = CASE
           WHEN $14::boolean AND ${isDetailFresherOrEqual} THEN $10::timestamptz
           WHEN ${isVersionlessUnenriched} THEN COALESCE($10::timestamptz, release_time)
           WHEN NOT $14::boolean THEN COALESCE(release_time, $10::timestamptz)
           ELSE release_time
         END,
         updated_at = COALESCE(GREATEST(updated_at, $11::timestamptz), updated_at),
         enriched_at = CASE
           WHEN ${isDetailFresherOrEqual} THEN NOW()
           WHEN ${isVersionlessUnenriched} THEN NOW()
           ELSE enriched_at
         END,
         synced_at = NOW()
     WHERE id = $1
       AND uploaded_images > 0
       AND cover_image_id IS NOT NULL
       AND (${canOverwriteEnrichmentFields})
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
