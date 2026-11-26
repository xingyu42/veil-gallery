import { isDisplayableGallery } from "./api";
import type { DbClient } from "./db";
import { normalizeSearchTitle } from "./search-normalize";
import {
  type UpstreamStopReason,
  classifyUpstreamStopReason,
  createUpstreamPacer,
  fetchUpstreamJson,
  readSyncState,
  upsertSyncState,
} from "./search-sync-helpers";
import type { GalleryListItem, Paginated } from "./types";

export const DEFAULT_SYNC_DELAY_MS = 3500;
const DEFAULT_BATCH_SIZE = 100;
const FULL_BACKTRACK_EMPTY_WINDOWS = 4;
const MAX_REWINDS_PER_PHASE = 10;
const CURSOR_KEY = "galleries_cursor";

export interface GalleriesSyncCheckpoint {
  mode: "full" | "incremental";
  phase?: "head" | "main" | "prefix";
  nextOffset: number;
  startOffset: number;
  total: number;
  pagesFetched: number;
  upsertedCount: number;
  skippedCount: number;
  maxSyncedId: number | null;
  denseBoundaryId?: number | null;
  denseStartOffset?: number | null;
  holeStreak?: number;
  lastProcessedId?: number | null;
  headMaxId?: number | null;
  prefixOffset?: number | null;
  prefixEndOffset?: number | null;
  previousMaxSyncedId: number | null;
  stoppedReason: UpstreamStopReason | null;
  stoppedAt: string;
}

export interface GalleriesSyncCursor {
  total: number;
  denseCount: number;
  startOffset: number;
  maxSyncedId: number | null;
  denseBoundaryId?: number | null;
  headMaxId?: number | null;
  lastFullSyncAt?: string;
  lastIncrementalSyncAt?: string;
  checkpoint?: GalleriesSyncCheckpoint | null;
}

export interface SyncGalleriesOptions {
  mode?: "full" | "incremental";
  batchSize?: number;
  minDelayMs?: number;
  checkpointEveryPages?: number;
  startOffsetOverride?: number;
  maxDurationMs?: number;
  fetchJson?: (path: string) => Promise<unknown>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onProgress?: (info: {
    offset: number;
    total: number;
    upsertedCount: number;
    pagesFetched: number;
  }) => void;
}

export interface SyncGalleriesResult {
  mode: "full" | "incremental";
  total: number;
  startOffset: number;
  pagesFetched: number;
  upsertedCount: number;
  skippedCount: number;
  maxSyncedId: number | null;
  nextOffset: number;
  stoppedEarly: boolean;
  stoppedReason: UpstreamStopReason | null;
}

interface GalleryPageWindow {
  items: GalleryListItem[];
  total: number;
  offset: number;
}

function parseGalleryPage(
  payload: unknown,
  expectedOffset: number
): GalleryPageWindow {
  const page = payload as Partial<Paginated<GalleryListItem>>;
  if (
    !page ||
    !Array.isArray(page.items) ||
    !Number.isInteger(page.total) ||
    Number(page.total) < 0 ||
    !Number.isInteger(page.offset)
  ) {
    throw new Error("INVALID_UPSTREAM_GALLERY_PAGE");
  }
  if (Number(page.offset) !== expectedOffset) {
    throw new Error(
      `UPSTREAM_GALLERY_OFFSET_MISMATCH: expected ${expectedOffset}, got ${page.offset}`
    );
  }
  return {
    items: page.items,
    total: Number(page.total),
    offset: Number(page.offset),
  };
}

function firstDisplayableIndex(window: GalleryPageWindow): number {
  return window.items.findIndex(isDisplayableGallery);
}

function shiftOffset(
  offset: number,
  delta: number,
  total: number,
  onlyIfPositive = false
): number {
  if (onlyIfPositive && offset <= 0) return offset;
  return Math.max(0, Math.min(total, offset + delta));
}

async function markNonDisplayableExisting(
  db: DbClient,
  galleries: GalleryListItem[]
): Promise<void> {
  if (galleries.length === 0) return;

  const ids: number[] = [];
  const uploadedImages: number[] = [];
  const statuses: string[] = [];
  const coverImageIds: (number | null)[] = [];
  const updatedAts: (string | null)[] = [];

  for (const g of galleries) {
    ids.push(g.id);
    uploadedImages.push(Math.max(0, g.uploaded_images ?? 0));
    statuses.push(g.status ?? "ready");
    coverImageIds.push(g.cover?.image_id ?? null);
    updatedAts.push(g.updated_at?.trim() || null);
  }

  await db.query(
    `UPDATE galleries AS g
     SET uploaded_images = t.uploaded_images,
         status = t.status,
         cover_image_id = t.cover_image_id,
         updated_at = COALESCE(t.updated_at, g.updated_at),
         synced_at = NOW()
     FROM UNNEST($1::int[], $2::int[], $3::text[], $4::int[], $5::timestamptz[])
       AS t(id, uploaded_images, status, cover_image_id, updated_at)
     WHERE g.id = t.id
       AND (t.updated_at IS NULL OR g.updated_at IS NULL OR t.updated_at >= g.updated_at)
       AND (
         g.uploaded_images > 0
         OR g.cover_image_id IS NOT NULL
         OR (
           t.updated_at IS NOT NULL
           AND g.updated_at IS NOT NULL
           AND t.updated_at > g.updated_at
         )
       )`,
    [ids, uploadedImages, statuses, coverImageIds, updatedAts]
  );
}

async function readCursor(db: DbClient): Promise<GalleriesSyncCursor | null> {
  const parsed = await readSyncState<Partial<GalleriesSyncCursor>>(
    db,
    CURSOR_KEY
  );
  if (
    !parsed ||
    !Number.isInteger(parsed.total) ||
    !Number.isInteger(parsed.denseCount) ||
    !Number.isInteger(parsed.startOffset)
  ) {
    return null;
  }
  return {
    total: Number(parsed.total),
    denseCount: Number(parsed.denseCount),
    startOffset: Number(parsed.startOffset),
    maxSyncedId:
      typeof parsed.maxSyncedId === "number" ? parsed.maxSyncedId : null,
    denseBoundaryId:
      typeof parsed.denseBoundaryId === "number" ? parsed.denseBoundaryId : null,
    headMaxId:
      typeof parsed.headMaxId === "number" ? parsed.headMaxId : null,
    lastFullSyncAt: parsed.lastFullSyncAt,
    lastIncrementalSyncAt: parsed.lastIncrementalSyncAt,
    checkpoint: parsed.checkpoint ?? null,
  };
}

async function upsertGalleryBatch(
  db: DbClient,
  galleries: GalleryListItem[]
): Promise<void> {
  if (galleries.length === 0) return;

  const ids: number[] = [];
  const titles: string[] = [];
  const searchTitles: string[] = [];
  const seriesNumbers: (string | null)[] = [];
  const categories: (string | null)[] = [];
  const imageCounts: number[] = [];
  const uploadedImages: number[] = [];
  const statuses: string[] = [];
  const coverImageIds: (number | null)[] = [];
  const coverWidths: (number | null)[] = [];
  const coverHeights: (number | null)[] = [];
  const coverOrientations: (string | null)[] = [];
  const coverFileNames: (string | null)[] = [];
  const updatedAts: string[] = [];

  for (const g of galleries) {
    ids.push(g.id);
    titles.push(g.title);
    searchTitles.push(normalizeSearchTitle(g.title));
    seriesNumbers.push(g.series_number ?? null);
    const trimmedCategory = g.category?.trim();
    categories.push(trimmedCategory ? trimmedCategory : null);
    imageCounts.push(g.image_count ?? 0);
    uploadedImages.push(g.uploaded_images ?? 0);
    statuses.push(g.status ?? "ready");
    coverImageIds.push(g.cover?.image_id ?? null);
    coverWidths.push(g.cover?.width ?? null);
    coverHeights.push(g.cover?.height ?? null);
    coverOrientations.push(g.cover?.orientation ?? null);
    coverFileNames.push(g.cover?.file_name ?? null);
    updatedAts.push(g.updated_at || new Date().toISOString());
  }

  await db.query(
    `INSERT INTO galleries (
       id, title, search_title, series_number, category,
       image_count, uploaded_images, status,
       cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name,
       updated_at, synced_at
     )
     SELECT * FROM UNNEST(
       $1::int[], $2::text[], $3::text[], $4::text[], $5::text[],
       $6::int[], $7::int[], $8::text[],
       $9::int[], $10::int[], $11::int[], $12::text[], $13::text[],
       $14::timestamptz[]
     ) AS t(
       id, title, search_title, series_number, category,
       image_count, uploaded_images, status,
       cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name,
       updated_at
     ), LATERAL (SELECT NOW() AS synced_at) AS ts
     ON CONFLICT (id) DO UPDATE SET
       title = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.title
         ELSE galleries.title
       END,
       search_title = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.search_title
         ELSE galleries.search_title
       END,
       series_number = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.series_number
         ELSE galleries.series_number
       END,
       category = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.category
         ELSE galleries.category
       END,
       image_count = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.image_count
         ELSE galleries.image_count
       END,
       uploaded_images = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.uploaded_images
         ELSE galleries.uploaded_images
       END,
       status = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.status
         ELSE galleries.status
       END,
       cover_image_id = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.cover_image_id
         ELSE galleries.cover_image_id
       END,
       cover_width = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.cover_width
         ELSE galleries.cover_width
       END,
       cover_height = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.cover_height
         ELSE galleries.cover_height
       END,
       cover_orientation = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.cover_orientation
         ELSE galleries.cover_orientation
       END,
       cover_file_name = CASE
         WHEN EXCLUDED.updated_at >= galleries.updated_at THEN EXCLUDED.cover_file_name
         ELSE galleries.cover_file_name
       END,
       updated_at = GREATEST(galleries.updated_at, EXCLUDED.updated_at),
       enriched_at = CASE
         WHEN galleries.updated_at IS NOT NULL
           AND EXCLUDED.updated_at > galleries.updated_at
         THEN NULL
         ELSE galleries.enriched_at
       END,
       synced_at = NOW()
     WHERE EXCLUDED.updated_at > galleries.updated_at
        OR (
          EXCLUDED.updated_at = galleries.updated_at
          AND (
            galleries.title IS DISTINCT FROM EXCLUDED.title
            OR galleries.search_title IS DISTINCT FROM EXCLUDED.search_title
            OR galleries.series_number IS DISTINCT FROM EXCLUDED.series_number
            OR galleries.category IS DISTINCT FROM EXCLUDED.category
            OR galleries.image_count IS DISTINCT FROM EXCLUDED.image_count
            OR galleries.uploaded_images IS DISTINCT FROM EXCLUDED.uploaded_images
            OR galleries.status IS DISTINCT FROM EXCLUDED.status
            OR galleries.cover_image_id IS DISTINCT FROM EXCLUDED.cover_image_id
            OR galleries.cover_width IS DISTINCT FROM EXCLUDED.cover_width
            OR galleries.cover_height IS DISTINCT FROM EXCLUDED.cover_height
            OR galleries.cover_orientation IS DISTINCT FROM EXCLUDED.cover_orientation
            OR galleries.cover_file_name IS DISTINCT FROM EXCLUDED.cover_file_name
          )
        )`,
    [
      ids,
      titles,
      searchTitles,
      seriesNumbers,
      categories,
      imageCounts,
      uploadedImages,
      statuses,
      coverImageIds,
      coverWidths,
      coverHeights,
      coverOrientations,
      coverFileNames,
      updatedAts,
    ]
  );
}

/**
 * Synchronize Displayable Galleries from upstream `/v1/galleries` into Neon Postgres.
 * Enforces >= 3.5s delay between upstream requests, uses idempotent UPSERTs only,
 * and persists a resumable checkpoint on transient/quota failures.
 */
export async function syncGalleries(
  db: DbClient,
  options: SyncGalleriesOptions = {}
): Promise<SyncGalleriesResult> {
  const requestedMode = options.mode ?? "incremental";
  const batchSize = Math.max(
    1,
    Math.min(100, Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE))
  );
  const minDelayMs = Math.max(0, options.minDelayMs ?? DEFAULT_SYNC_DELAY_MS);
  const checkpointEveryPages = Math.max(
    1,
    Math.floor(options.checkpointEveryPages ?? 5)
  );
  const fetchJson =
    options.fetchJson ??
    ((path: string) => fetchUpstreamJson(path, { timeoutMs: 20_000 }));
  const waitTurn = createUpstreamPacer({
    minDelayMs,
    sleep: options.sleep,
    now: options.now,
  });

  const nowFn = options.now ?? Date.now;
  const startedAtMs = nowFn();
  const maxDurationMs =
    typeof options.maxDurationMs === "number" && options.maxDurationMs > 0
      ? options.maxDurationMs
      : null;
  const hasTimeBudgetElapsed = () =>
    maxDurationMs !== null && nowFn() - startedAtMs >= maxDurationMs;

  let pagesFetched = 0;

  async function fetchWindow(
    offset: number,
    limit: number
  ): Promise<GalleryPageWindow> {
    await waitTurn();
    const payload = await fetchJson(
      `/v1/galleries?limit=${limit}&offset=${offset}`
    );
    pagesFetched += 1;
    return parseGalleryPage(payload, offset);
  }

  const existingCursor = await readCursor(db);
  const rawCheckpoint =
    options.startOffsetOverride === undefined
      ? (existingCursor?.checkpoint ?? null)
      : null;
  const activeCheckpoint =
    rawCheckpoint &&
    (requestedMode !== "full" || rawCheckpoint.mode === "full")
      ? rawCheckpoint
      : null;

  const effectiveMode: "full" | "incremental" = activeCheckpoint
    ? activeCheckpoint.mode
    : requestedMode === "full" ||
        !existingCursor ||
        existingCursor.maxSyncedId === null
      ? "full"
      : "incremental";

  const previousMaxSyncedId = activeCheckpoint
    ? activeCheckpoint.previousMaxSyncedId
    : effectiveMode === "incremental"
      ? (existingCursor?.denseBoundaryId ?? existingCursor?.maxSyncedId ?? null)
      : null;

  // 1. Read total and newest ID from head
  let head: GalleryPageWindow;
  try {
    head = await fetchWindow(0, 1);
  } catch (error) {
    const reason = classifyUpstreamStopReason(error);
    if (reason) {
      console.warn(
        `[sync:galleries] Stopping early before head probe (${reason}).`
      );
      return {
        mode: effectiveMode,
        total: existingCursor?.total ?? 0,
        startOffset: existingCursor?.startOffset ?? 0,
        pagesFetched,
        upsertedCount: 0,
        skippedCount: 0,
        maxSyncedId: existingCursor?.maxSyncedId ?? null,
        nextOffset:
          activeCheckpoint?.nextOffset ?? existingCursor?.startOffset ?? 0,
        stoppedEarly: true,
        stoppedReason: reason,
      };
    }
    throw error;
  }

  let total = head.total;
  const initialHeadId = head.items[0]?.id ?? null;
  if (total === 0) {
    return {
      mode: effectiveMode,
      total: 0,
      startOffset: 0,
      pagesFetched,
      upsertedCount: 0,
      skippedCount: 0,
      maxSyncedId: existingCursor?.maxSyncedId ?? null,
      nextOffset: 0,
      stoppedEarly: false,
      stoppedReason: null,
    };
  }

  // 2. Locate dense-tail startOffset (or restore checkpoint)
  const windowSize = Math.min(batchSize, total);
  let startOffset: number;
  let cursorOffset: number;
  let prefixOffset: number | null = null;
  let prefixEndOffset: number | null = null;
  let upsertedCount = 0;
  let skippedCount = 0;
  const seenIds = new Set<number>();
  let maxSyncedId =
    activeCheckpoint?.maxSyncedId ?? existingCursor?.maxSyncedId ?? null;
  let denseBoundaryId: number | null =
    activeCheckpoint?.denseBoundaryId ?? null;
  let denseStartOffset: number | null = null;
  const holeResetThreshold = Math.max(3, Math.ceil(batchSize / 4));
  let holeStreak = activeCheckpoint?.holeStreak ?? 0;
  let lastMinId: number | null = activeCheckpoint?.lastProcessedId ?? null;
  let resumeOverlapVerified = activeCheckpoint?.lastProcessedId == null;
  let observedHeadMaxId: number | null = initialHeadId;
  let checkpointHeadMaxId: number | null =
    activeCheckpoint?.headMaxId ?? existingCursor?.headMaxId ?? initialHeadId;
  let headScanCompleted = true;
  let shouldScanHead = false;
  let headStopId: number | null = existingCursor?.headMaxId ?? null;

  async function processPageItems(
    items: readonly GalleryListItem[],
    trackDenseBoundary: boolean,
    pageStartOffset = 0
  ): Promise<{ minId: number | null; maxId: number | null }> {
    const displayable: GalleryListItem[] = [];
    const nonDisplayable: GalleryListItem[] = [];
    let minId: number | null = null;
    let maxId: number | null = null;

    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx]!;
      if (minId === null || item.id < minId) minId = item.id;
      if (maxId === null || item.id > maxId) maxId = item.id;
      if (observedHeadMaxId === null || item.id > observedHeadMaxId) {
        observedHeadMaxId = item.id;
      }
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);

      if (isDisplayableGallery(item)) {
        if (trackDenseBoundary) {
          holeStreak = 0;
          if (denseBoundaryId === null) {
            denseBoundaryId = item.id;
            denseStartOffset = pageStartOffset + idx;
          }
        }
        displayable.push(item);
        if (maxSyncedId === null || item.id > maxSyncedId) {
          maxSyncedId = item.id;
        }
      } else {
        if (trackDenseBoundary) {
          holeStreak += 1;
          if (holeStreak >= holeResetThreshold) {
            denseBoundaryId = null;
            denseStartOffset = null;
          }
          skippedCount += 1;
        }
        nonDisplayable.push(item);
      }
    }

    if (displayable.length > 0) {
      await upsertGalleryBatch(db, displayable);
      upsertedCount += displayable.length;
    }
    if (nonDisplayable.length > 0) {
      await markNonDisplayableExisting(db, nonDisplayable);
    }

    return { minId, maxId };
  }

  function buildResult(
    nextOffset: number,
    stoppedReason: UpstreamStopReason | null
  ): SyncGalleriesResult {
    return {
      mode: effectiveMode,
      total,
      startOffset,
      pagesFetched,
      upsertedCount,
      skippedCount,
      maxSyncedId,
      nextOffset,
      stoppedEarly: stoppedReason !== null,
      stoppedReason,
    };
  }

  async function persistCheckpoint(
    reason: UpstreamStopReason | null,
    phase: "head" | "main" | "prefix"
  ): Promise<void> {
    await upsertSyncState(db, CURSOR_KEY, {
      total: existingCursor?.total ?? 0,
      denseCount: existingCursor?.denseCount ?? 0,
      startOffset: existingCursor?.startOffset ?? startOffset,
      maxSyncedId: existingCursor?.maxSyncedId ?? null,
      denseBoundaryId: existingCursor?.denseBoundaryId ?? null,
      headMaxId: existingCursor?.headMaxId ?? null,
      lastFullSyncAt: existingCursor?.lastFullSyncAt,
      lastIncrementalSyncAt: existingCursor?.lastIncrementalSyncAt,
      checkpoint: {
        mode: effectiveMode,
        phase,
        nextOffset: cursorOffset,
        startOffset,
        total,
        pagesFetched: (activeCheckpoint?.pagesFetched ?? 0) + pagesFetched,
        upsertedCount: (activeCheckpoint?.upsertedCount ?? 0) + upsertedCount,
        skippedCount: (activeCheckpoint?.skippedCount ?? 0) + skippedCount,
        maxSyncedId,
        denseBoundaryId,
        denseStartOffset,
        holeStreak,
        lastProcessedId: lastMinId,
        headMaxId: headScanCompleted
          ? (observedHeadMaxId ?? checkpointHeadMaxId)
          : checkpointHeadMaxId,
        prefixOffset,
        prefixEndOffset,
        previousMaxSyncedId,
        stoppedReason: reason,
        stoppedAt: new Date().toISOString(),
      },
    } satisfies GalleriesSyncCursor);
  }

  if (activeCheckpoint) {
    const resumeDelta = total - activeCheckpoint.total;
    startOffset = shiftOffset(activeCheckpoint.startOffset, resumeDelta, total, true);
    cursorOffset = shiftOffset(activeCheckpoint.nextOffset, resumeDelta, total);
    denseStartOffset =
      activeCheckpoint.denseStartOffset != null
        ? shiftOffset(activeCheckpoint.denseStartOffset, resumeDelta, total, true)
        : null;
    prefixOffset =
      activeCheckpoint.prefixOffset != null
        ? shiftOffset(activeCheckpoint.prefixOffset, resumeDelta, total, true)
        : null;
    prefixEndOffset =
      activeCheckpoint.prefixEndOffset != null
        ? shiftOffset(activeCheckpoint.prefixEndOffset, resumeDelta, total)
        : null;

    const priorHeadId =
      activeCheckpoint.phase === "head"
        ? (existingCursor?.headMaxId ?? activeCheckpoint.headMaxId ?? null)
        : (activeCheckpoint.headMaxId ?? existingCursor?.headMaxId ?? null);
    headStopId = priorHeadId;
    shouldScanHead =
      activeCheckpoint.phase === "head" ||
      (initialHeadId !== null &&
        priorHeadId !== null &&
        initialHeadId > priorHeadId);

    if (!shouldScanHead && head.items.length > 0 && !isDisplayableGallery(head.items[0]!)) {
      await markNonDisplayableExisting(db, [head.items[0]!]);
    }
  } else if (
    typeof options.startOffsetOverride === "number" &&
    options.startOffsetOverride >= 0
  ) {
    startOffset = Math.min(total, Math.floor(options.startOffsetOverride));
    cursorOffset = startOffset;
  } else {
    try {
      let low = 0;
      let high = total;
      let bestStartOffset: number | null = null;
      const probedEntries = new Map<
        number,
        { offset: number; item: GalleryListItem }
      >();
      const recordProbedWindow = (
        baseOffset: number,
        items: readonly GalleryListItem[]
      ) => {
        for (let idx = 0; idx < items.length; idx += 1) {
          const item = items[idx]!;
          probedEntries.set(item.id, { offset: baseOffset + idx, item });
        }
      };
      const shiftProbedOffsets = (delta: number) => {
        if (delta === 0) return;
        for (const entry of probedEntries.values()) {
          entry.offset = Math.max(0, entry.offset + delta);
        }
      };
      recordProbedWindow(0, head.items);

      // Local probe around cached denseCount when available
      if (existingCursor && existingCursor.denseCount > 0) {
        const predicted = Math.max(
          0,
          Math.min(total - windowSize, total - existingCursor.denseCount)
        );
        const probeStart = Math.max(0, predicted - Math.floor(windowSize / 2));
        const probe = await fetchWindow(
          probeStart,
          Math.min(windowSize, total - probeStart)
        );
        if (probe.total !== total) {
          const probeDelta = probe.total - total;
          total = probe.total;
          shiftProbedOffsets(probeDelta);
          high = Math.min(high, total);
        }
        recordProbedWindow(probeStart, probe.items);
        if (probe.items.length === 0) {
          high = Math.min(high, probeStart);
        } else {
          const idx = firstDisplayableIndex(probe);
          if (idx >= 0) {
            bestStartOffset = probeStart + idx;
            high = Math.min(high, probeStart);
          } else {
            low = Math.min(high, probeStart + probe.items.length);
          }
        }
      }

      // Logarithmic binary search for dense-tail boundary
      const maxProbeSteps = 32;
      let probeSteps = 0;
      while (low < high && probeSteps < maxProbeSteps) {
        probeSteps += 1;
        const span = high - low;
        const limit = Math.min(windowSize, span);
        const offset =
          span <= windowSize
            ? low
            : Math.max(low, Math.floor((low + high - limit) / 2));
        const page = await fetchWindow(offset, limit);
        if (page.total !== total) {
          const pageDelta = page.total - total;
          total = page.total;
          shiftProbedOffsets(pageDelta);
          high = Math.min(high, total);
          low = Math.min(low, high);
          if (bestStartOffset !== null) {
            bestStartOffset =
              pageDelta > 0
                ? Math.min(total, bestStartOffset + pageDelta)
                : bestStartOffset > total
                  ? null
                  : bestStartOffset;
          }
        }
        recordProbedWindow(offset, page.items);
        if (page.items.length === 0) {
          high = Math.min(high, offset);
          low = Math.min(low, high);
          continue;
        }
        const prevLow = low;
        const prevHigh = high;
        const idx = firstDisplayableIndex(page);
        if (idx >= 0) {
          const candidate = offset + idx;
          bestStartOffset =
            bestStartOffset === null
              ? candidate
              : Math.min(bestStartOffset, candidate);
          high = Math.min(high, offset);
        } else {
          low = Math.min(high, offset + page.items.length);
        }
        if (low === prevLow && high === prevHigh) {
          break;
        }
      }

      startOffset = Math.min(bestStartOffset ?? low, total);

      // In full baseline mode, backtrack across bounded empty windows to absorb nearby interior holes
      let backtrackCoveredFullPrefix = false;
      if (effectiveMode === "full" && startOffset > 0) {
        let probeCursor = startOffset;
        let consecutiveEmpty = 0;
        let backtrackDeltaOccurred = false;
        while (
          probeCursor > 0 &&
          consecutiveEmpty < FULL_BACKTRACK_EMPTY_WINDOWS
        ) {
          const prevOffset = Math.max(0, probeCursor - windowSize);
          const backPage = await fetchWindow(prevOffset, probeCursor - prevOffset);
          if (backPage.total !== total) {
            backtrackDeltaOccurred = true;
            const backDelta = backPage.total - total;
            total = backPage.total;
            shiftProbedOffsets(backDelta);
            startOffset =
              backDelta > 0
                ? Math.min(total, startOffset + backDelta)
                : Math.min(total, startOffset);
          }
          recordProbedWindow(prevOffset, backPage.items);
          const idx = firstDisplayableIndex(backPage);
          if (idx >= 0) {
            startOffset = Math.min(startOffset, prevOffset + idx);
            consecutiveEmpty = 0;
          } else {
            consecutiveEmpty += 1;
          }
          probeCursor = prevOffset;
        }
        backtrackCoveredFullPrefix = probeCursor === 0 && !backtrackDeltaOccurred;
      }

      const probedNonDisplayable: GalleryListItem[] = [];
      for (const { item } of probedEntries.values()) {
        if (!isDisplayableGallery(item)) {
          probedNonDisplayable.push(item);
        }
      }
      if (probedNonDisplayable.length > 0) {
        await markNonDisplayableExisting(db, probedNonDisplayable);
      }

      shouldScanHead =
        effectiveMode === "incremental" &&
        startOffset > 0 &&
        (headStopId === null ||
          (initialHeadId !== null && initialHeadId > headStopId));

      if (!shouldScanHead) {
        const probedPreTailDisplayable: GalleryListItem[] = [];
        for (const { offset: probedOffset, item } of probedEntries.values()) {
          if (isDisplayableGallery(item) && probedOffset < startOffset) {
            probedPreTailDisplayable.push(item);
          }
        }
        if (probedPreTailDisplayable.length > 0) {
          await upsertGalleryBatch(db, probedPreTailDisplayable);
          upsertedCount += probedPreTailDisplayable.length;
          for (const item of probedPreTailDisplayable) {
            seenIds.add(item.id);
            if (maxSyncedId === null || item.id > maxSyncedId) {
              maxSyncedId = item.id;
            }
          }
        }
      }

      if (effectiveMode === "full" && startOffset > 0 && !backtrackCoveredFullPrefix) {
        prefixOffset = 0;
        prefixEndOffset = startOffset;
      }

      cursorOffset = Math.min(startOffset, total);
    } catch (error) {
      const reason = classifyUpstreamStopReason(error);
      if (reason) {
        console.warn(
          `[sync:galleries] Stopping early during dense-tail locate (${reason}).`
        );
        return {
          mode: effectiveMode,
          total,
          startOffset: existingCursor?.startOffset ?? 0,
          pagesFetched,
          upsertedCount: 0,
          skippedCount: 0,
          maxSyncedId: existingCursor?.maxSyncedId ?? null,
          nextOffset: existingCursor?.startOffset ?? 0,
          stoppedEarly: true,
          stoppedReason: reason,
        };
      }
      throw error;
    }
  }

  // 3. Scan new head items from offset 0 down to prior headMaxId (when needed)
  if (shouldScanHead) {
    headScanCompleted = false;
    let headOffset = 0;
    let headPrevTotal = total;
    let headRewinds = 0;
    const resolveHeadStopOffset = () =>
      headStopId !== null ? total : startOffset > 0 ? startOffset : total;

    while (headOffset < resolveHeadStopOffset()) {
      if (hasTimeBudgetElapsed()) {
        await persistCheckpoint("time_budget", "head");
        console.warn(
          `[sync:galleries] Pausing during head scan at offset ${headOffset} (time budget ${maxDurationMs}ms reached).`
        );
        return buildResult(headOffset, "time_budget");
      }

      const headStopOffset = resolveHeadStopOffset();
      let headPage: GalleryPageWindow;
      try {
        headPage = await fetchWindow(
          headOffset,
          Math.min(batchSize, headStopOffset - headOffset)
        );
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await persistCheckpoint(reason, "head");
          console.warn(
            `[sync:galleries] Stopping early during head scan at offset ${headOffset} (${reason}).`
          );
          return buildResult(headOffset, reason);
        }
        throw error;
      }

      const headDelta = headPage.total - headPrevTotal;
      headPrevTotal = headPage.total;
      total = headPage.total;
      if (headDelta !== 0) {
        startOffset = shiftOffset(startOffset, headDelta, total, true);
        cursorOffset = shiftOffset(cursorOffset, headDelta, total, true);
        if (prefixOffset !== null) {
          prefixOffset = shiftOffset(prefixOffset, headDelta, total, true);
        }
        if (prefixEndOffset !== null) {
          prefixEndOffset = shiftOffset(prefixEndOffset, headDelta, total);
        }
      }

      if (headDelta < 0 && headOffset > 0) {
        if (headRewinds < MAX_REWINDS_PER_PHASE) {
          headRewinds += 1;
          headOffset = Math.max(0, headOffset + headDelta);
          continue;
        }
        await persistCheckpoint("incomplete", "head");
        return buildResult(headOffset, "incomplete");
      }

      if (headPage.items.length === 0) {
        if (headOffset < total && headOffset < resolveHeadStopOffset()) {
          await persistCheckpoint("incomplete", "head");
          console.warn(
            `[sync:galleries] Stopping early during head scan at offset ${headOffset} (incomplete empty page; expected ${total}).`
          );
          return buildResult(headOffset, "incomplete");
        }
        break;
      }

      const { minId } = await processPageItems(headPage.items, false);
      headOffset += headPage.items.length;

      if (headStopId !== null && minId !== null && minId <= headStopId) {
        break;
      }
    }

    headScanCompleted = true;
    checkpointHeadMaxId = observedHeadMaxId ?? checkpointHeadMaxId;
  }

  // 4. Main forward dense-tail scan
  let scanPages = 0;
  let prevTotal = total;
  let rewinds = 0;

  while (cursorOffset < total) {
    if (hasTimeBudgetElapsed()) {
      await persistCheckpoint("time_budget", "main");
      console.warn(
        `[sync:galleries] Pausing at offset ${cursorOffset} (time budget ${maxDurationMs}ms reached).`
      );
      return buildResult(cursorOffset, "time_budget");
    }

    let page: GalleryPageWindow;
    try {
      page = await fetchWindow(cursorOffset, batchSize);
    } catch (error) {
      const reason = classifyUpstreamStopReason(error);
      if (reason) {
        if (upsertedCount > 0 || skippedCount > 0 || activeCheckpoint) {
          await persistCheckpoint(reason, "main");
        }
        console.warn(
          `[sync:galleries] Stopping early at offset ${cursorOffset} (${reason}) after upserting ${upsertedCount} galleries.`
        );
        return buildResult(cursorOffset, reason);
      }
      throw error;
    }

    const totalDelta = page.total - prevTotal;
    prevTotal = page.total;
    total = page.total;
    if (totalDelta > 0) {
      startOffset = shiftOffset(startOffset, totalDelta, total, true);
      if (effectiveMode === "full" && cursorOffset > 0) {
        prefixOffset = 0;
        prefixEndOffset =
          prefixEndOffset === null
            ? Math.min(total, totalDelta)
            : Math.min(total, prefixEndOffset + totalDelta);
      }
    }

    if (page.items.length === 0) {
      if (
        cursorOffset > 0 &&
        rewinds < MAX_REWINDS_PER_PHASE &&
        (totalDelta < 0 || !resumeOverlapVerified)
      ) {
        rewinds += 1;
        cursorOffset = Math.max(
          0,
          cursorOffset - Math.max(batchSize, Math.abs(totalDelta))
        );
        continue;
      }
      if (cursorOffset < total) {
        if (upsertedCount > 0 || skippedCount > 0 || activeCheckpoint) {
          await persistCheckpoint("incomplete", "main");
        }
        console.warn(
          `[sync:galleries] Stopping early at offset ${cursorOffset} (incomplete empty page; expected ${total}) after upserting ${upsertedCount} galleries.`
        );
        return buildResult(cursorOffset, "incomplete");
      }
      break;
    }

    let maxIdInPage: number | null = null;
    for (const item of page.items) {
      if (maxIdInPage === null || item.id > maxIdInPage) maxIdInPage = item.id;
    }

    // Rewind once if upstream deletions/resume shifted items left past lastMinId
    if (
      (!resumeOverlapVerified || totalDelta < 0) &&
      lastMinId !== null &&
      maxIdInPage !== null &&
      maxIdInPage < lastMinId - 1 &&
      cursorOffset > 0 &&
      rewinds < MAX_REWINDS_PER_PHASE
    ) {
      rewinds += 1;
      cursorOffset = Math.max(
        0,
        cursorOffset - Math.max(batchSize, Math.abs(totalDelta))
      );
      continue;
    }
    resumeOverlapVerified = true;

    const { minId: minIdInPage } = await processPageItems(
      page.items,
      true,
      cursorOffset
    );
    lastMinId = minIdInPage ?? lastMinId;

    options.onProgress?.({
      offset: cursorOffset,
      total,
      upsertedCount,
      pagesFetched,
    });

    cursorOffset += page.items.length;
    scanPages += 1;

    if (cursorOffset < total && scanPages % checkpointEveryPages === 0) {
      await persistCheckpoint(null, "main");
    }

    if (
      effectiveMode === "incremental" &&
      previousMaxSyncedId != null &&
      minIdInPage !== null &&
      minIdInPage <= previousMaxSyncedId
    ) {
      break;
    }
  }

  // 5. Simple linear prefix verification pass (for skipped pre-tail holes or prepends during full scan)
  if (prefixOffset !== null && prefixEndOffset !== null && prefixOffset < prefixEndOffset) {
    if (upsertedCount > 0 || skippedCount > 0 || activeCheckpoint) {
      await persistCheckpoint(null, "prefix");
    }
    let prefixPages = 0;
    let prefixPrevTotal = total;
    let prefixRewinds = 0;

    while (prefixOffset < prefixEndOffset) {
      if (hasTimeBudgetElapsed()) {
        await persistCheckpoint("time_budget", "prefix");
        console.warn(
          `[sync:galleries] Pausing during prefix pass at offset ${prefixOffset} (time budget ${maxDurationMs}ms reached).`
        );
        return buildResult(cursorOffset, "time_budget");
      }

      const chunkLimit = Math.min(batchSize, prefixEndOffset - prefixOffset);
      let prefixPage: GalleryPageWindow;
      try {
        prefixPage = await fetchWindow(prefixOffset, chunkLimit);
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await persistCheckpoint(reason, "prefix");
          console.warn(
            `[sync:galleries] Stopping early during prefix pass at offset ${prefixOffset} (${reason}).`
          );
          return buildResult(cursorOffset, reason);
        }
        throw error;
      }

      const prefixDelta = prefixPage.total - prefixPrevTotal;
      prefixPrevTotal = prefixPage.total;
      total = prefixPage.total;
      if (prefixDelta > 0) {
        startOffset = shiftOffset(startOffset, prefixDelta, total, true);
        prefixEndOffset = Math.min(total, prefixEndOffset + prefixDelta);
      }

      if (prefixDelta < 0 && prefixOffset > 0) {
        if (prefixRewinds < MAX_REWINDS_PER_PHASE) {
          prefixRewinds += 1;
          prefixOffset = Math.max(0, prefixOffset + prefixDelta);
          continue;
        }
        await persistCheckpoint("incomplete", "prefix");
        return buildResult(cursorOffset, "incomplete");
      }

      if (prefixPage.items.length === 0) {
        if (prefixOffset < total) {
          await persistCheckpoint("incomplete", "prefix");
          console.warn(
            `[sync:galleries] Incomplete empty prefix page at offset ${prefixOffset} (expected ${total}).`
          );
          return buildResult(cursorOffset, "incomplete");
        }
        break;
      }

      await processPageItems(prefixPage.items, false);
      prefixOffset =
        prefixDelta > 0 && prefixOffset > 0
          ? 0
          : prefixOffset + prefixPage.items.length;
      prefixPages += 1;

      if (prefixOffset < prefixEndOffset && prefixPages % checkpointEveryPages === 0) {
        await persistCheckpoint(null, "prefix");
      }
    }

    prefixOffset = null;
    prefixEndOffset = null;
  }

  // 6. Persist final cursor
  const resolvedDenseStart = denseStartOffset ?? startOffset;
  const resolvedDenseBoundaryId =
    denseBoundaryId ?? existingCursor?.denseBoundaryId ?? maxSyncedId;
  const candidateHeadMaxId =
    observedHeadMaxId !== null && existingCursor?.headMaxId != null
      ? Math.max(observedHeadMaxId, existingCursor.headMaxId)
      : (observedHeadMaxId ?? existingCursor?.headMaxId ?? null);
  const resolvedHeadMaxId = headScanCompleted
    ? candidateHeadMaxId
    : (existingCursor?.headMaxId ?? null);
  const nowIso = new Date().toISOString();

  await upsertSyncState(db, CURSOR_KEY, {
    total,
    denseCount: Math.max(0, total - resolvedDenseStart),
    startOffset: resolvedDenseStart,
    maxSyncedId,
    denseBoundaryId: resolvedDenseBoundaryId,
    headMaxId: resolvedHeadMaxId,
    lastFullSyncAt:
      effectiveMode === "full" ? nowIso : existingCursor?.lastFullSyncAt,
    lastIncrementalSyncAt: nowIso,
    checkpoint: null,
  } satisfies GalleriesSyncCursor);

  return buildResult(cursorOffset, null);
}
