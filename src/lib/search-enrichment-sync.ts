import type { DbClient } from "./db";
import { upsertGalleryEnrichmentFromDetail } from "./search-enrichment";
import type { GalleryDetail } from "./types";
import { USER_AGENT, upstreamUrl } from "./upstream";
import {
  UPSTREAM_FORBIDDEN,
  getUpstreamError,
  isUpstreamRateLimitError,
} from "./upstream-error";

export const DEFAULT_ENRICHMENT_SYNC_DELAY_MS = 3500;
export const MAX_ENRICHMENT_BATCH_LIMIT = 80;

export type EnrichmentStopReason =
  | "rate_limit"
  | "forbidden"
  | "timeout"
  | "network_error";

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

export class UpstreamNotFoundError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`API 404: ${path}`);
    this.name = "UpstreamNotFoundError";
  }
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

function classifyStopReason(error: unknown): EnrichmentStopReason | null {
  if (isUpstreamRateLimitError(error)) return "rate_limit";
  if (error instanceof Error && error.message === UPSTREAM_FORBIDDEN) {
    return "forbidden";
  }

  const name =
    error instanceof Error || error instanceof DOMException ? error.name : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    /timeout|timed out|aborted/i.test(message)
  ) {
    return "timeout";
  }

  if (
    error instanceof TypeError ||
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    /fetch failed|network/i.test(message)
  ) {
    return "network_error";
  }

  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function defaultFetchJson(path: string): Promise<unknown> {
  const res = await fetch(upstreamUrl(path), {
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    if (res.status === 404) throw new UpstreamNotFoundError(path);
    const upstreamError = getUpstreamError(res.status);
    if (upstreamError) throw upstreamError;
    throw new Error(`API ${res.status}: ${path}`);
  }
  return res.json();
}

async function markEnrichedOnNotFound(
  db: DbClient,
  galleryId: number
): Promise<void> {
  try {
    await db.query(
      `UPDATE galleries
       SET enriched_at = NOW()
       WHERE id = $1 AND enriched_at IS NULL`,
      [galleryId]
    );
  } catch (error) {
    console.warn(
      `[sync:enrichment] Failed to mark enriched_at for 404 gallery ${galleryId}:`,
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
  const fetchJson = options.fetchJson ?? defaultFetchJson;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  const rows = await db.query(
    `SELECT id
     FROM galleries
     WHERE enriched_at IS NULL
       AND uploaded_images > 0
       AND cover_image_id IS NOT NULL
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
  let lastRequestAt: number | null = null;

  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i]!;
    if (lastRequestAt !== null && minDelayMs > 0) {
      const elapsed = now() - lastRequestAt;
      if (elapsed < minDelayMs) {
        await sleep(minDelayMs - elapsed);
      }
    }
    lastRequestAt = now();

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
      const reason = classifyStopReason(error);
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
