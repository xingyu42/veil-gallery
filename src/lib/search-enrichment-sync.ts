import type { DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import {
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
} from "./search-enrichment";
import { DISPLAYABLE_GALLERY_SQL } from "./search-sql";
import {
  UpstreamNotFoundError,
  type UpstreamStopReason,
  classifyUpstreamStopReason,
  createUpstreamPacer,
  fetchUpstreamJson,
  readSyncState,
  upsertSyncState,
} from "./search-sync-helpers";
import type { GalleryDetail } from "./types";

export const DEFAULT_ENRICHMENT_SYNC_DELAY_MS = 3500;
export const MAX_ENRICHMENT_BATCH_LIMIT = 80;
const ENRICHMENT_BACKOFF_KEY = "enrichment_stale_backoff";
const STALE_DETAIL_BACKOFF_MS = 6 * 60 * 60 * 1000;

export type EnrichmentStopReason = UpstreamStopReason;
export { UpstreamNotFoundError };

export interface SyncGalleryEnrichmentOptions {
  limit?: number;
  minDelayMs?: number;
  fetchJson?: (path: string) => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onProgress?: (info: {
    galleryId: number;
    processedCount: number;
    selectedCount: number;
    enrichedCount: number;
  }) => void;
}

export interface SyncGalleryEnrichmentResult {
  selectedCount: number;
  enrichedCount: number;
  notFoundCount: number;
  skippedCount: number;
  stoppedEarly: boolean;
  stopReason: EnrichmentStopReason | null;
}

export function clampEnrichmentBatchLimit(limit?: number): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return MAX_ENRICHMENT_BATCH_LIMIT;
  }
  return Math.max(1, Math.min(MAX_ENRICHMENT_BATCH_LIMIT, Math.floor(limit)));
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof UpstreamNotFoundError) return true;
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 404
  ) {
    return true;
  }
  return error instanceof Error && /^API\s+404\b/i.test(error.message);
}

async function markNotFoundGallery(
  db: DbClient,
  galleryId: number,
  expectedUpdatedAt: string | null
): Promise<void> {
  // Zero out uploaded_images to dequeue the 404 gallery only if the row still matches
  // the version selected for this batch, preventing stale 404s from delisting newer writes.
  await db.query(
    `UPDATE galleries
     SET uploaded_images = 0,
         status = 'not_found',
         enriched_at = NULL,
         synced_at = NOW()
     WHERE id = $1
       AND enriched_at IS NULL
       AND updated_at IS NOT DISTINCT FROM $2::timestamptz`,
    [galleryId, expectedUpdatedAt]
  );
}

/**
 * Select up to 80 un-enriched Displayable Galleries (ordered id DESC) and fetch
 * single-gallery detail directly from upstream to populate Gallery Enrichment.
 */
export async function syncGalleryEnrichment(
  db: DbClient,
  options: SyncGalleryEnrichmentOptions = {}
): Promise<SyncGalleryEnrichmentResult> {
  const limit = clampEnrichmentBatchLimit(options.limit);
  const minDelayMs = Math.max(
    0,
    options.minDelayMs ?? DEFAULT_ENRICHMENT_SYNC_DELAY_MS
  );
  const fetchJson =
    options.fetchJson ??
    ((path: string) =>
      fetchUpstreamJson(path, { timeoutMs: 20_000, throwOn404: true }));
  const waitTurn = createUpstreamPacer({
    minDelayMs,
    sleep: options.sleep,
    now: options.now,
  });

  const nowFn = options.now ?? Date.now;
  const nowMs = nowFn();
  const rawBackoffState = await readSyncState<{
    deferred?: Record<string, string>;
  }>(db, ENRICHMENT_BACKOFF_KEY);
  const deferred: Record<string, string> = {};
  let backoffDirty = false;
  if (rawBackoffState?.deferred && typeof rawBackoffState.deferred === "object") {
    for (const [key, until] of Object.entries(rawBackoffState.deferred)) {
      const untilMs = Date.parse(until);
      if (Number.isFinite(untilMs) && untilMs > nowMs && /^\d+$/.test(key)) {
        deferred[key] = until;
      } else {
        backoffDirty = true;
      }
    }
  }
  const deferredIds = Object.keys(deferred)
    .map((key) => Number.parseInt(key, 10))
    .filter((id) => Number.isInteger(id) && id > 0);

  const rows =
    deferredIds.length > 0
      ? await db.query(
          `SELECT id, updated_at::text AS updated_at_text
           FROM galleries
           WHERE enriched_at IS NULL
             AND ${DISPLAYABLE_GALLERY_SQL}
             AND NOT (id = ANY($2::int[]))
           ORDER BY id DESC
           LIMIT $1`,
          [limit, deferredIds]
        )
      : await db.query(
          `SELECT id, updated_at::text AS updated_at_text
           FROM galleries
           WHERE enriched_at IS NULL
             AND ${DISPLAYABLE_GALLERY_SQL}
           ORDER BY id DESC
           LIMIT $1`,
          [limit]
        );

  const candidates = rows
    .map((row) => ({
      id: Number(row.id),
      updatedAt:
        typeof row.updated_at_text === "string" && row.updated_at_text.trim()
          ? row.updated_at_text.trim()
          : row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : typeof row.updated_at === "string" && row.updated_at.trim()
              ? row.updated_at.trim()
              : null,
    }))
    .filter((entry) => Number.isInteger(entry.id) && entry.id > 0);

  let enrichedCount = 0;
  let notFoundCount = 0;
  let skippedCount = 0;
  let stoppedEarly = false;
  let stopReason: EnrichmentStopReason | null = null;

  let loopThrew = false;
  try {
    for (let i = 0; i < candidates.length; i += 1) {
      const { id, updatedAt } = candidates[i]!;
      await waitTurn();

      let detail: GalleryDetail;
      try {
        detail = (await fetchJson(`/v1/gallery/${id}`)) as GalleryDetail;
      } catch (error) {
        if (isNotFoundError(error)) {
          await markNotFoundGallery(db, id, updatedAt);
          notFoundCount += 1;
          if (deferred[String(id)]) {
            delete deferred[String(id)];
            backoffDirty = true;
          }
          options.onProgress?.({
            galleryId: id,
            processedCount: i + 1,
            selectedCount: candidates.length,
            enrichedCount,
          });
          continue;
        }
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          stoppedEarly = true;
          stopReason = reason;
          console.warn(
            `[sync:enrichment] Stopping early at gallery ${id} (${reason}) after enriching ${enrichedCount} galleries.`
          );
          break;
        }
        throw error;
      }

      const saved = await upsertGalleryEnrichmentFromDetail(detail, db, {
        throwOnDbError: true,
        expectedUpdatedAt: updatedAt,
      });
      if (saved) {
        enrichedCount += 1;
        if (deferred[String(id)]) {
          delete deferred[String(id)];
          backoffDirty = true;
        }
      } else {
        const hasAuthoritativeZeroUploads =
          typeof detail.uploaded_images === "number" &&
          Number.isFinite(detail.uploaded_images) &&
          detail.uploaded_images <= 0;
        if (hasAuthoritativeZeroUploads) {
          // upsertGalleryEnrichmentFromDetail already executed the version-gated delist UPDATE.
          skippedCount += 1;
          if (deferred[String(id)]) {
            delete deferred[String(id)];
            backoffDirty = true;
          }
        } else {
          // Detail lacks cover/page-1 uploads without saying uploaded_images=0:
          // preserve existing display state and only stamp enriched_at when not rejected as stale.
          const metadataSaved = await updateExistingEnrichmentFromDetail(detail, db);
          if (metadataSaved) {
            enrichedCount += 1;
            if (deferred[String(id)]) {
              delete deferred[String(id)];
              backoffDirty = true;
            }
          } else {
            skippedCount += 1;
            deferred[String(id)] = new Date(
              nowFn() + STALE_DETAIL_BACKOFF_MS
            ).toISOString();
            backoffDirty = true;
          }
        }
      }

      options.onProgress?.({
        galleryId: id,
        processedCount: i + 1,
        selectedCount: candidates.length,
        enrichedCount,
      });
    }
  } catch (error) {
    loopThrew = true;
    throw error;
  } finally {
    if (backoffDirty) {
      if (loopThrew) {
        try {
          await upsertSyncState(db, ENRICHMENT_BACKOFF_KEY, { deferred });
        } catch (persistError) {
          console.warn(
            "[sync:enrichment] Failed to persist stale backoff state:",
            sanitizeDbErrorMessage(persistError)
          );
        }
      } else {
        await upsertSyncState(db, ENRICHMENT_BACKOFF_KEY, { deferred });
      }
    }
  }

  return {
    selectedCount: candidates.length,
    enrichedCount,
    notFoundCount,
    skippedCount,
    stoppedEarly,
    stopReason,
  };
}
