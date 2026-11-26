import type { DbClient } from "./db";
import { upsertGalleryEnrichmentFromDetail } from "./search-enrichment";
import { DISPLAYABLE_GALLERY_SQL } from "./search-sql";
import {
  UpstreamNotFoundError,
  type UpstreamStopReason,
  classifyUpstreamStopReason,
  createUpstreamPacer,
  fetchUpstreamJson,
} from "./search-sync-helpers";
import type { GalleryDetail } from "./types";

export const DEFAULT_ENRICHMENT_SYNC_DELAY_MS = 3500;
export const MAX_ENRICHMENT_BATCH_LIMIT = 80;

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

async function markEnrichedOnNotFound(
  db: DbClient,
  galleryId: number
): Promise<void> {
  try {
    await db.query(
      `UPDATE galleries
       SET uploaded_images = 0,
           status = 'not_found',
           enriched_at = NOW()
       WHERE id = $1`,
      [galleryId]
    );
  } catch (error) {
    console.warn(
      `[sync:enrichment] Failed to mark 404 gallery ${galleryId} non-displayable:`,
      error
    );
  }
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

  const rows = await db.query(
    `SELECT id
     FROM galleries
     WHERE enriched_at IS NULL
       AND ${DISPLAYABLE_GALLERY_SQL}
     ORDER BY id DESC
     LIMIT $1`,
    [limit]
  );

  const ids = rows
    .map((row) => Number(row.id))
    .filter((id) => Number.isInteger(id) && id > 0);

  let enrichedCount = 0;
  let notFoundCount = 0;
  let skippedCount = 0;
  let stoppedEarly = false;
  let stopReason: EnrichmentStopReason | null = null;

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i]!;
    await waitTurn();

    let detail: GalleryDetail;
    try {
      detail = (await fetchJson(`/v1/gallery/${id}`)) as GalleryDetail;
    } catch (error) {
      if (isNotFoundError(error)) {
        await markEnrichedOnNotFound(db, id);
        notFoundCount += 1;
        options.onProgress?.({
          galleryId: id,
          processedCount: i + 1,
          selectedCount: ids.length,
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

    const saved = await upsertGalleryEnrichmentFromDetail(detail, db);
    if (saved) {
      enrichedCount += 1;
    } else {
      skippedCount += 1;
    }

    options.onProgress?.({
      galleryId: id,
      processedCount: i + 1,
      selectedCount: ids.length,
      enrichedCount,
    });
  }

  return {
    selectedCount: ids.length,
    enrichedCount,
    notFoundCount,
    skippedCount,
    stoppedEarly,
    stopReason,
  };
}
