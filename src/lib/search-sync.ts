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
const CURSOR_KEY = "galleries_cursor";

export interface HeadScanSegment {
  offset: number;
  stopId: number | null;
  topId: number | null;
  catchup?: boolean;
  minCrossId?: number | null;
  lastMinId?: number | null;
}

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
  pendingPrefixRanges?: Array<[number, number]>;
  lastProcessedId?: number | null;
  prefixLastProcessedId?: number | null;
  prefixLastEndOffset?: number | null;
  denseTailFirstMaxId?: number | null;
  prefixTailBoundaryMinId?: number | null;
  headScanOffset?: number;
  headScanPreviousHeadId?: number | null;
  headScanCatchup?: boolean;
  headScanTopId?: number | null;
  headScanMinCrossId?: number | null;
  headScanLastProcessedId?: number | null;
  headScanPendingSegments?: HeadScanSegment[];
  headMaxId?: number | null;
  prefixReachedDenseTailBoundary?: boolean;
  streamShifted?: boolean;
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

function mergeRanges(
  ranges: ReadonlyArray<readonly [number, number]>
): Array<[number, number]> {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [[sorted[0]![0], sorted[0]![1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function widenPendingRanges(
  ranges: ReadonlyArray<readonly [number, number]>,
  delta: number,
  total: number,
  includeNewHead = false
): Array<[number, number]> {
  const expanded: Array<[number, number]> = [];
  if (includeNewHead && delta > 0) {
    expanded.push([0, Math.min(total, delta)]);
  }
  for (const [s, e] of ranges) {
    const nextStart =
      delta < 0 ? Math.max(0, Math.min(total, s + delta)) : Math.max(0, Math.min(total, s));
    const nextEnd =
      delta > 0 ? Math.max(0, Math.min(total, e + delta)) : Math.max(0, Math.min(total, e));
    if (nextEnd > nextStart) {
      expanded.push([nextStart, nextEnd]);
    }
  }
  return mergeRanges(expanded);
}

async function reconcileDeletedInRange(
  db: DbClient,
  minId: number,
  maxId: number,
  seenIds: ReadonlySet<number>
): Promise<void> {
  if (minId > maxId || seenIds.size === 0) return;
  await db.query(
    `UPDATE galleries AS g
     SET uploaded_images = 0,
         status = 'deleted',
         cover_image_id = NULL,
         enriched_at = NULL,
         synced_at = NOW()
     WHERE g.id BETWEEN $1 AND $2
       AND (g.uploaded_images > 0 OR g.cover_image_id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM UNNEST($3::int[]) AS s(id) WHERE s.id = g.id
       )`,
    [minId, maxId, Array.from(seenIds)]
  );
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
    options.fetchJson ?? ((path: string) => fetchUpstreamJson(path, { timeoutMs: 20_000 }));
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
      ? existingCursor?.checkpoint ?? null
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

  // 1. Read total from head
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
        nextOffset: activeCheckpoint?.nextOffset ?? existingCursor?.startOffset ?? 0,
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

  // 2. Locate dense-tail startOffset (or resume directly from checkpoint)
  const windowSize = Math.min(batchSize, total);
  let startOffset: number;
  let cursorOffset: number;
  let resumeDelta = 0;
  let pendingPrefixRanges: Array<[number, number]> = [];
  let backtrackReconciledMinId: number | null = null;
  let upsertedCount = 0;
  let skippedCount = 0;
  const seenIds = new Set<number>();
  let maxSyncedId =
    activeCheckpoint?.maxSyncedId ?? existingCursor?.maxSyncedId ?? null;
  let denseTailFirstMaxId: number | null =
    activeCheckpoint?.denseTailFirstMaxId ?? null;
  let prefixTailBoundaryMinId: number | null =
    activeCheckpoint?.prefixTailBoundaryMinId ?? null;
  let observedHeadMaxId: number | null = initialHeadId;
  let headScanCompleted = true;
  let resumeHeadScan = false;
  let headSinglePrependHandled = false;
  const headScanQueue: HeadScanSegment[] = [];
  let incrementalHeadTargetId: number | null =
    existingCursor?.headMaxId ?? null;
  let checkpointHeadMaxId: number | null =
    activeCheckpoint?.headMaxId ?? existingCursor?.headMaxId ?? initialHeadId;
  let prefixReachedDenseTailBoundary =
    activeCheckpoint?.prefixReachedDenseTailBoundary ?? false;
  let streamShifted = activeCheckpoint?.streamShifted ?? false;

  if (activeCheckpoint) {
    resumeDelta = total - activeCheckpoint.total;
    startOffset = Math.max(
      0,
      Math.min(
        total,
        activeCheckpoint.startOffset +
          (activeCheckpoint.startOffset > 0 ? resumeDelta : 0)
      )
    );
    cursorOffset = Math.max(
      0,
      Math.min(total, activeCheckpoint.nextOffset + resumeDelta)
    );
    const resumePriorHead =
      activeCheckpoint.phase === "head"
        ? null
        : (activeCheckpoint.headMaxId ?? existingCursor?.headMaxId ?? null);
    const hasSingleNewHeadOnly =
      activeCheckpoint.phase !== "head" &&
      initialHeadId !== null &&
      resumePriorHead !== null &&
      initialHeadId === resumePriorHead + 1;
    if (activeCheckpoint.phase === "head") {
      resumeHeadScan = true;
      incrementalHeadTargetId =
        activeCheckpoint.headScanPreviousHeadId ?? null;
      const rawHeadOffset = activeCheckpoint.headScanOffset ?? 0;
      const savedOffset = Math.max(
        0,
        Math.min(total, rawHeadOffset + resumeDelta)
      );
      const trailingSegments: HeadScanSegment[] = Array.isArray(
        activeCheckpoint.headScanPendingSegments
      )
        ? activeCheckpoint.headScanPendingSegments.map((seg) => ({
            ...seg,
            offset: Math.max(0, Math.min(total, seg.offset + resumeDelta)),
          }))
        : [];
      const prevTopId = activeCheckpoint.headScanTopId ?? null;
      const persistedMinCrossId = activeCheckpoint.headScanMinCrossId ?? null;
      if (rawHeadOffset === 0 || savedOffset === 0) {
        // Paused before advancing past offset 0 (or shifted back to 0): scan straight from 0 down to previousHeadId,
        // ensuring we cross at least prevTopId if an older segment was coalesced into offset 0.
        const coalesceMinCrossId =
          persistedMinCrossId ??
          (rawHeadOffset > 0 && prevTopId !== null ? prevTopId : null);
        headScanQueue.push(
          {
            offset: 0,
            stopId: activeCheckpoint.headScanPreviousHeadId ?? null,
            topId: initialHeadId,
            catchup: Boolean(activeCheckpoint.headScanCatchup),
            minCrossId: coalesceMinCrossId,
          },
          ...trailingSegments
        );
      } else if (prevTopId == null) {
        // Legacy checkpoint saved without headScanTopId: re-verify from 0 down to previousHeadId.
        headScanQueue.push(
          {
            offset: 0,
            stopId: activeCheckpoint.headScanPreviousHeadId ?? null,
            topId: initialHeadId,
            catchup: Boolean(activeCheckpoint.headScanCatchup),
            minCrossId: persistedMinCrossId,
          },
          ...trailingSegments
        );
      } else if (
        initialHeadId !== null &&
        initialHeadId > prevTopId + 1
      ) {
        // Prepend catchup [0..prevTopId] before preserved progress so prior progress is never starved.
        headScanQueue.push(
          {
            offset: 0,
            stopId: prevTopId,
            topId: initialHeadId,
            catchup: true,
          },
          {
            offset: savedOffset,
            stopId: activeCheckpoint.headScanPreviousHeadId ?? null,
            topId: prevTopId,
            catchup: Boolean(activeCheckpoint.headScanCatchup),
            minCrossId: persistedMinCrossId,
            lastMinId: activeCheckpoint.headScanLastProcessedId ?? null,
          },
          ...trailingSegments
        );
      } else {
        if (
          initialHeadId !== null &&
          initialHeadId === prevTopId + 1
        ) {
          headSinglePrependHandled = true;
        }
        headScanQueue.push(
          {
            offset: savedOffset,
            stopId: activeCheckpoint.headScanPreviousHeadId ?? null,
            topId: headSinglePrependHandled
              ? (initialHeadId ?? prevTopId)
              : (prevTopId ?? initialHeadId),
            catchup: Boolean(activeCheckpoint.headScanCatchup),
            minCrossId: persistedMinCrossId,
            lastMinId: activeCheckpoint.headScanLastProcessedId ?? null,
          },
          ...trailingSegments
        );
      }
    } else if (
      initialHeadId !== null &&
      resumePriorHead !== null &&
      initialHeadId > resumePriorHead + 1
    ) {
      resumeHeadScan = true;
      incrementalHeadTargetId = resumePriorHead;
      checkpointHeadMaxId = resumePriorHead;
      headScanQueue.push({
        offset: 0,
        stopId: resumePriorHead,
        topId: initialHeadId,
        catchup: true,
      });
    }
    const headScanStartsAtZero =
      headScanQueue.length > 0 && headScanQueue[0]!.offset === 0;
    if (head.items.length > 0) {
      const headItem = head.items[0]!;
      if (!isDisplayableGallery(headItem)) {
        await markNonDisplayableExisting(db, [headItem]);
      } else if (
        !headScanStartsAtZero &&
        (effectiveMode === "incremental" ||
          startOffset > 0 ||
          hasSingleNewHeadOnly ||
          headSinglePrependHandled)
      ) {
        await upsertGalleryBatch(db, [headItem]);
        upsertedCount += 1;
        seenIds.add(headItem.id);
        if (maxSyncedId === null || headItem.id > maxSyncedId) {
          maxSyncedId = headItem.id;
        }
      }
    }
    if (Array.isArray(activeCheckpoint.pendingPrefixRanges)) {
      const headAlreadyCheckedHole =
        head.items.length > 0 && !isDisplayableGallery(head.items[0]!);
      const singleHeadDeltaCovered =
        headAlreadyCheckedHole || headSinglePrependHandled;
      pendingPrefixRanges = widenPendingRanges(
        activeCheckpoint.pendingPrefixRanges,
        resumeDelta,
        total,
        !headScanStartsAtZero && resumeDelta > (singleHeadDeltaCovered ? 1 : 0)
      );
      if (
        headAlreadyCheckedHole &&
        pendingPrefixRanges.length > 0 &&
        pendingPrefixRanges[0]![0] === 0
      ) {
        const [, firstEnd] = pendingPrefixRanges[0]!;
        if (firstEnd <= 1) {
          pendingPrefixRanges.shift();
        } else {
          pendingPrefixRanges[0] = [1, firstEnd];
        }
      }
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

      // Local probe around cached denseCount when doing incremental sync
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
            const candidate = probeStart + idx;
            bestStartOffset = candidate;
            // Mixed/dense window may still have earlier displayable items before a hole;
            // keep high at probeStart so [low, probeStart) is verified rather than skipped.
            high = Math.min(high, probeStart);
          } else {
            low = Math.min(high, probeStart + probe.items.length);
          }
        }
      }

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
            if (pageDelta > 0) {
              bestStartOffset = Math.min(total, bestStartOffset + pageDelta);
            } else if (bestStartOffset > total) {
              bestStartOffset = null;
            }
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

      // Binary search assumes a single contiguous dense suffix; in full baseline mode,
      // walk backwards across bounded all-hole windows. If the backtrack cleanly reaches
      // offset 0 without stream drift, mark holes + reconcile deleted IDs across [0, startOffset)
      // so zero-hole prefixes require no extra pass; otherwise queue [0, startOffset) for full verification.
      let backtrackCoveredFullPrefix = false;
      const backtrackSeenIds = new Set<number>();
      let backtrackMinId: number | null = null;
      let backtrackMaxId: number | null = null;
      if (effectiveMode === "full" && startOffset > 0) {
        let probeCursor = startOffset;
        let consecutiveEmpty = 0;
        let backtrackDeltaOccurred = false;
        while (
          probeCursor > 0 &&
          consecutiveEmpty < FULL_BACKTRACK_EMPTY_WINDOWS
        ) {
          const prevOffset = Math.max(0, probeCursor - windowSize);
          const prevLimit = probeCursor - prevOffset;
          const backPage = await fetchWindow(prevOffset, prevLimit);
          if (backPage.total !== total) {
            backtrackDeltaOccurred = true;
            const backDelta = backPage.total - total;
            total = backPage.total;
            shiftProbedOffsets(backDelta);
            if (backDelta > 0) {
              startOffset = Math.min(total, startOffset + backDelta);
            } else {
              startOffset = Math.min(total, startOffset);
            }
          }
          recordProbedWindow(prevOffset, backPage.items);
          for (const item of backPage.items) {
            backtrackSeenIds.add(item.id);
            if (backtrackMinId === null || item.id < backtrackMinId) {
              backtrackMinId = item.id;
            }
            if (backtrackMaxId === null || item.id > backtrackMaxId) {
              backtrackMaxId = item.id;
            }
          }
          const idx = firstDisplayableIndex(backPage);
          if (idx >= 0) {
            startOffset = Math.min(startOffset, prevOffset + idx);
            consecutiveEmpty = 0;
          } else {
            consecutiveEmpty += 1;
          }
          probeCursor = prevOffset;
        }
        backtrackCoveredFullPrefix =
          probeCursor === 0 && !backtrackDeltaOccurred;
      }

      const probedNonDisplayableList: GalleryListItem[] = [];
      for (const { item } of probedEntries.values()) {
        if (!isDisplayableGallery(item)) {
          probedNonDisplayableList.push(item);
        }
      }
      if (probedNonDisplayableList.length > 0) {
        await markNonDisplayableExisting(db, probedNonDisplayableList);
      }
      const willScanIncrementalHead =
        effectiveMode === "incremental" &&
        startOffset > 0 &&
        (incrementalHeadTargetId === null ||
          (initialHeadId !== null && initialHeadId > incrementalHeadTargetId));
      if (!willScanIncrementalHead) {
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

      if (effectiveMode === "full" && startOffset > 0) {
        if (backtrackCoveredFullPrefix) {
          if (
            backtrackMinId !== null &&
            backtrackMaxId !== null &&
            backtrackSeenIds.size > 0
          ) {
            await reconcileDeletedInRange(
              db,
              backtrackMinId,
              backtrackMaxId,
              backtrackSeenIds
            );
            backtrackReconciledMinId = backtrackMinId;
          }
          pendingPrefixRanges = [];
        } else {
          pendingPrefixRanges = [[0, startOffset]];
        }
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

  // 3. Scan forward from cursorOffset
  let scanPages = 0;
  let prevTotal = total;
  let lastMinId: number | null = activeCheckpoint?.lastProcessedId ?? null;
  let resumeOverlapVerified = activeCheckpoint?.lastProcessedId == null;
  let rewinds = 0;
  const holeResetThreshold = Math.max(3, Math.ceil(batchSize / 4));
  let holeStreak = activeCheckpoint?.holeStreak ?? 0;
  let denseBoundaryId: number | null = activeCheckpoint?.denseBoundaryId ?? null;
  let denseStartOffset: number | null =
    activeCheckpoint?.denseStartOffset != null
      ? Math.max(
          0,
          Math.min(
            total,
            activeCheckpoint.denseStartOffset +
              (activeCheckpoint.denseStartOffset > 0 ? resumeDelta : 0)
          )
        )
      : null;
  const segmentSeenIds = new Set<number>();
  let segmentMinId: number | null = null;
  let segmentMaxId: number | null = null;
  let lastReconciledMinId: number | null =
    activeCheckpoint?.lastProcessedId ?? backtrackReconciledMinId;
  let prefixLastMinId: number | null =
    activeCheckpoint?.prefixLastProcessedId ?? null;
  let prefixLastEndOffset: number | null =
    activeCheckpoint?.prefixLastEndOffset != null
      ? Math.max(0, Math.min(total, activeCheckpoint.prefixLastEndOffset + resumeDelta))
      : null;

  async function reconcileCurrentSegment(): Promise<void> {
    if (
      segmentMinId !== null &&
      segmentMaxId !== null &&
      segmentSeenIds.size > 0
    ) {
      const upper =
        lastReconciledMinId !== null && lastReconciledMinId - 1 > segmentMaxId
          ? lastReconciledMinId - 1
          : segmentMaxId;
      await reconcileDeletedInRange(db, segmentMinId, upper, segmentSeenIds);
      lastReconciledMinId = segmentMinId;
      segmentMinId = null;
      segmentMaxId = null;
      segmentSeenIds.clear();
    }
  }

  async function persistCheckpoint(
    reason: UpstreamStopReason | null,
    headCheckpoint?: {
      offset: number;
      previousHeadId: number | null;
      catchup?: boolean;
      topId?: number | null;
      minCrossId?: number | null;
      lastProcessedId?: number | null;
      pendingSegments?: HeadScanSegment[];
    }
  ): Promise<void> {
    await reconcileCurrentSegment();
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
        phase: headCheckpoint
          ? "head"
          : (pendingPrefixRanges.length > 0 || prefixReachedDenseTailBoundary) &&
              cursorOffset >= total
            ? "prefix"
            : "main",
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
        pendingPrefixRanges,
        lastProcessedId:
          lastReconciledMinId ?? lastMinId ?? activeCheckpoint?.lastProcessedId ?? null,
        prefixLastProcessedId: prefixLastMinId,
        prefixLastEndOffset,
        denseTailFirstMaxId,
        prefixTailBoundaryMinId,
        headScanOffset: headCheckpoint?.offset,
        headScanPreviousHeadId: headCheckpoint?.previousHeadId,
        headScanCatchup: headCheckpoint?.catchup,
        headScanTopId: headCheckpoint?.topId,
        headScanMinCrossId: headCheckpoint?.minCrossId ?? undefined,
        headScanLastProcessedId: headCheckpoint?.lastProcessedId ?? undefined,
        headScanPendingSegments:
          headCheckpoint?.pendingSegments &&
          headCheckpoint.pendingSegments.length > 0
            ? headCheckpoint.pendingSegments
            : undefined,
        headMaxId: headScanCompleted
          ? (observedHeadMaxId ?? checkpointHeadMaxId)
          : checkpointHeadMaxId,
        prefixReachedDenseTailBoundary,
        streamShifted,
        previousMaxSyncedId,
        stoppedReason: reason,
        stoppedAt: new Date().toISOString(),
      },
    } satisfies GalleriesSyncCursor);
  }

  // Contiguously scan any new incremental head prefix down to the previously recorded
  // head ID (resumable across checkpoints), keeping denseBoundaryId anchored at the dense tail.
  const previousHeadId = incrementalHeadTargetId;
  const shouldScanIncrementalHead =
    resumeHeadScan ||
    (!activeCheckpoint &&
      effectiveMode === "incremental" &&
      startOffset > 0 &&
      (previousHeadId === null ||
        (initialHeadId !== null && initialHeadId > previousHeadId)));

  if (!resumeHeadScan && shouldScanIncrementalHead) {
    headScanQueue.push({
      offset: 0,
      stopId: previousHeadId,
      topId: initialHeadId,
      catchup: false,
    });
  }

  if (headScanQueue.length > 0) {
    headScanCompleted = false;
    let headPrevTotal = total;

    while (headScanQueue.length > 0) {
      const seg = headScanQueue[0]!;
      let headScanOffset = seg.offset;
      let headScanRewinds = 0;
      const segStopId = seg.stopId;
      const segCatchup = Boolean(seg.catchup);
      const segMinCrossId: number | null = seg.minCrossId ?? null;
      let segCrossedMinId = segMinCrossId === null;
      let segLastVerifiedMinId: number | null = seg.lastMinId ?? null;
      let segResumeOverlapVerified =
        segLastVerifiedMinId === null || headScanOffset === 0;
      const segSeenIds = new Set<number>();
      let segMinId: number | null = null;
      let segMaxId: number | null = null;
      const flushHeadSegReconcile = async () => {
        if (segMinId !== null && segMaxId !== null && segSeenIds.size > 0) {
          await reconcileDeletedInRange(db, segMinId, segMaxId, segSeenIds);
          if (segLastVerifiedMinId === null || segMinId < segLastVerifiedMinId) {
            segLastVerifiedMinId = segMinId;
          }
          segMinId = null;
          segMaxId = null;
          segSeenIds.clear();
        }
      };
      const buildHeadCheckpointData = (offsetVal: number) => ({
        offset: offsetVal,
        previousHeadId: segStopId,
        catchup: segCatchup,
        topId: observedHeadMaxId ?? seg.topId,
        minCrossId: segCrossedMinId ? null : segMinCrossId,
        lastProcessedId: segLastVerifiedMinId,
        pendingSegments: headScanQueue.slice(1),
      });
      const resolveSegStopOffset = () =>
        segCatchup || !segCrossedMinId || startOffset === 0 ? total : startOffset;

      while (headScanOffset < resolveSegStopOffset()) {
        const headStopOffset = resolveSegStopOffset();
        if (hasTimeBudgetElapsed()) {
          await flushHeadSegReconcile();
          await persistCheckpoint(
            "time_budget",
            buildHeadCheckpointData(headScanOffset)
          );
          console.warn(
            `[sync:galleries] Pausing during incremental head scan at offset ${headScanOffset} (time budget ${maxDurationMs}ms reached).`
          );
          return {
            mode: effectiveMode,
            total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: headScanOffset,
            stoppedEarly: true,
            stoppedReason: "time_budget",
          };
        }
        const chunkLimit = Math.min(batchSize, headStopOffset - headScanOffset);
        let headPage: GalleryPageWindow;
        try {
          headPage = await fetchWindow(headScanOffset, chunkLimit);
        } catch (error) {
          const reason = classifyUpstreamStopReason(error);
          if (reason) {
            await flushHeadSegReconcile();
            await persistCheckpoint(
              reason,
              buildHeadCheckpointData(headScanOffset)
            );
            console.warn(
              `[sync:galleries] Stopping early during incremental head scan at offset ${headScanOffset} (${reason}).`
            );
            return {
              mode: effectiveMode,
              total,
              startOffset,
              pagesFetched,
              upsertedCount,
              skippedCount,
              maxSyncedId,
              nextOffset: headScanOffset,
              stoppedEarly: true,
              stoppedReason: reason,
            };
          }
          throw error;
        }
        const headDelta = headPage.total - headPrevTotal;
        headPrevTotal = headPage.total;
        total = headPage.total;
        if (headDelta !== 0) {
          for (const trailing of headScanQueue.slice(1)) {
            trailing.offset = Math.max(
              0,
              Math.min(total, trailing.offset + headDelta)
            );
          }
          if (startOffset > 0) {
            startOffset = Math.max(0, Math.min(total, startOffset + headDelta));
          }
          if (cursorOffset > 0) {
            cursorOffset = Math.max(0, Math.min(total, cursorOffset + headDelta));
          }
          if (
            pendingPrefixRanges.length > 0 ||
            (headDelta > 0 && headScanOffset > 0)
          ) {
            pendingPrefixRanges = widenPendingRanges(
              pendingPrefixRanges,
              headDelta,
              total,
              headDelta > 0 && headScanOffset > 0
            );
          }
        }
        if (headDelta < 0 && headScanOffset > 0) {
          const safeOffset = Math.max(0, headScanOffset + headDelta);
          await flushHeadSegReconcile();
          if (headScanRewinds < 10) {
            headScanRewinds += 1;
            headScanOffset = safeOffset;
            seg.offset = headScanOffset;
            continue;
          }
          await persistCheckpoint(
            "incomplete",
            buildHeadCheckpointData(safeOffset)
          );
          console.warn(
            `[sync:galleries] Stopping early during incremental head scan at offset ${safeOffset} (rewind limit reached).`
          );
          return {
            mode: effectiveMode,
            total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: safeOffset,
            stoppedEarly: true,
            stoppedReason: "incomplete",
          };
        }
        if (headPage.items.length === 0) {
          if (
            headScanOffset < headPage.total &&
            headScanOffset < resolveSegStopOffset()
          ) {
            await flushHeadSegReconcile();
            await persistCheckpoint(
              "incomplete",
              buildHeadCheckpointData(headScanOffset)
            );
            console.warn(
              `[sync:galleries] Stopping early during incremental head scan at offset ${headScanOffset} (incomplete empty page; expected ${headPage.total}).`
            );
            return {
              mode: effectiveMode,
              total,
              startOffset,
              pagesFetched,
              upsertedCount,
              skippedCount,
              maxSyncedId,
              nextOffset: headScanOffset,
              stoppedEarly: true,
              stoppedReason: "incomplete",
            };
          }
          break;
        }
        let minInHeadPage: number | null = null;
        let maxInHeadPage: number | null = null;
        for (const item of headPage.items) {
          if (minInHeadPage === null || item.id < minInHeadPage) {
            minInHeadPage = item.id;
          }
          if (maxInHeadPage === null || item.id > maxInHeadPage) {
            maxInHeadPage = item.id;
          }
        }
        if (
          !segResumeOverlapVerified &&
          segLastVerifiedMinId !== null &&
          maxInHeadPage !== null &&
          maxInHeadPage < segLastVerifiedMinId - 1 &&
          headScanOffset > 0 &&
          headScanRewinds < 10
        ) {
          headScanRewinds += 1;
          headScanOffset = Math.max(0, headScanOffset - batchSize);
          seg.offset = headScanOffset;
          continue;
        }
        segResumeOverlapVerified = true;
        // Flush any previously verified contiguous range before accepting a disjoint backward page.
        if (
          segMaxId !== null &&
          maxInHeadPage !== null &&
          maxInHeadPage > segMaxId
        ) {
          await flushHeadSegReconcile();
        }
        if (
          segMinCrossId !== null &&
          minInHeadPage !== null &&
          minInHeadPage <= segMinCrossId
        ) {
          segCrossedMinId = true;
        }
        const headDisplayable: GalleryListItem[] = [];
        const headNonDisplayable: GalleryListItem[] = [];
        for (const item of headPage.items) {
          segSeenIds.add(item.id);
          if (segMinId === null || item.id < segMinId) {
            segMinId = item.id;
          }
          if (segMaxId === null || item.id > segMaxId) {
            segMaxId = item.id;
          }
          if (observedHeadMaxId === null || item.id > observedHeadMaxId) {
            observedHeadMaxId = item.id;
          }
          if (seenIds.has(item.id)) continue;
          seenIds.add(item.id);
          if (isDisplayableGallery(item)) {
            headDisplayable.push(item);
            if (maxSyncedId === null || item.id > maxSyncedId) {
              maxSyncedId = item.id;
            }
          } else {
            headNonDisplayable.push(item);
          }
        }
        if (headDisplayable.length > 0) {
          await upsertGalleryBatch(db, headDisplayable);
          upsertedCount += headDisplayable.length;
        }
        if (headNonDisplayable.length > 0) {
          await markNonDisplayableExisting(db, headNonDisplayable);
        }
        headScanOffset += headPage.items.length;
        seg.offset = headScanOffset;
        if (
          (segCrossedMinId && headScanOffset >= resolveSegStopOffset()) ||
          (segStopId !== null &&
            minInHeadPage !== null &&
            minInHeadPage <= segStopId)
        ) {
          break;
        }
      }

      await flushHeadSegReconcile();
      headScanQueue.shift();
    }

    headScanCompleted = true;
    checkpointHeadMaxId = observedHeadMaxId ?? checkpointHeadMaxId;
  }

  while (cursorOffset < total) {
    if (hasTimeBudgetElapsed()) {
      await persistCheckpoint("time_budget");
      console.warn(
        `[sync:galleries] Pausing at offset ${cursorOffset} (time budget ${maxDurationMs}ms reached).`
      );
      return {
        mode: effectiveMode,
        total,
        startOffset,
        pagesFetched,
        upsertedCount,
        skippedCount,
        maxSyncedId,
        nextOffset: cursorOffset,
        stoppedEarly: true,
        stoppedReason: "time_budget",
      };
    }

    let page: GalleryPageWindow;
    try {
      page = await fetchWindow(cursorOffset, batchSize);
    } catch (error) {
      const reason = classifyUpstreamStopReason(error);
      if (reason) {
        if (upsertedCount > 0 || skippedCount > 0 || activeCheckpoint) {
          await persistCheckpoint(reason);
        }
        console.warn(
          `[sync:galleries] Stopping early at offset ${cursorOffset} (${reason}) after upserting ${upsertedCount} galleries.`
        );
        return {
          mode: effectiveMode,
          total,
          startOffset,
          pagesFetched,
          upsertedCount,
          skippedCount,
          maxSyncedId,
          nextOffset: cursorOffset,
          stoppedEarly: true,
          stoppedReason: reason,
        };
      }
      throw error;
    }

    const totalDelta = page.total - prevTotal;
    prevTotal = page.total;
    total = page.total;
    if (totalDelta !== 0 && denseTailFirstMaxId !== null) {
      streamShifted = true;
    }
    if (totalDelta > 0 && startOffset > 0) {
      startOffset = Math.min(total, startOffset + totalDelta);
    }
    if (totalDelta !== 0) {
      if (
        pendingPrefixRanges.length > 0 ||
        (totalDelta > 0 && cursorOffset > 0)
      ) {
        pendingPrefixRanges = widenPendingRanges(
          pendingPrefixRanges,
          totalDelta,
          total,
          totalDelta > 0 && cursorOffset > 0
        );
      }
      if (prefixLastEndOffset !== null) {
        prefixLastEndOffset = Math.max(
          0,
          Math.min(total, prefixLastEndOffset + totalDelta)
        );
      }
    }

    if (page.items.length === 0) {
      if (
        cursorOffset > 0 &&
        rewinds < 10 &&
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
          await persistCheckpoint("incomplete");
        }
        console.warn(
          `[sync:galleries] Stopping early at offset ${cursorOffset} (incomplete empty page; expected ${total}) after upserting ${upsertedCount} galleries.`
        );
        return {
          mode: effectiveMode,
          total,
          startOffset,
          pagesFetched,
          upsertedCount,
          skippedCount,
          maxSyncedId,
          nextOffset: cursorOffset,
          stoppedEarly: true,
          stoppedReason: "incomplete",
        };
      }
      break;
    }

    let maxIdInPage: number | null = null;
    let minIdInPage: number | null = null;
    for (const item of page.items) {
      if (maxIdInPage === null || item.id > maxIdInPage) maxIdInPage = item.id;
      if (minIdInPage === null || item.id < minIdInPage) minIdInPage = item.id;
    }

    // Verify checkpoint overlap once on resume when upstream deletions shifted IDs left
    if (
      !resumeOverlapVerified &&
      lastMinId !== null &&
      maxIdInPage !== null &&
      maxIdInPage < lastMinId - 1 &&
      cursorOffset > 0 &&
      rewinds < 10
    ) {
      rewinds += 1;
      cursorOffset = Math.max(0, cursorOffset - batchSize);
      continue;
    }
    resumeOverlapVerified = true;

    // Detect upstream deletions shifting IDs left past lastMinId
    if (
      lastMinId !== null &&
      maxIdInPage !== null &&
      maxIdInPage < lastMinId - 1 &&
      totalDelta < 0 &&
      rewinds < 10
    ) {
      rewinds += 1;
      cursorOffset = Math.max(
        0,
        cursorOffset - Math.max(batchSize, -totalDelta)
      );
      continue;
    }

    const displayable: GalleryListItem[] = [];
    const nonDisplayable: GalleryListItem[] = [];

    for (let idx = 0; idx < page.items.length; idx += 1) {
      const item = page.items[idx]!;
      segmentSeenIds.add(item.id);
      if (denseTailFirstMaxId === null || item.id > denseTailFirstMaxId) {
        denseTailFirstMaxId = item.id;
      }
      if (segmentMinId === null || item.id < segmentMinId) {
        segmentMinId = item.id;
      }
      if (segmentMaxId === null || item.id > segmentMaxId) {
        segmentMaxId = item.id;
      }
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);

      if (isDisplayableGallery(item)) {
        holeStreak = 0;
        if (denseBoundaryId === null) {
          denseBoundaryId = item.id;
          denseStartOffset = cursorOffset + idx;
        }
        displayable.push(item);
        if (maxSyncedId === null || item.id > maxSyncedId) {
          maxSyncedId = item.id;
        }
      } else {
        holeStreak += 1;
        if (holeStreak >= holeResetThreshold) {
          denseBoundaryId = null;
          denseStartOffset = null;
        }
        nonDisplayable.push(item);
        skippedCount += 1;
      }
    }

    if (displayable.length > 0) {
      await upsertGalleryBatch(db, displayable);
      upsertedCount += displayable.length;
    }
    if (nonDisplayable.length > 0) {
      await markNonDisplayableExisting(db, nonDisplayable);
    }

    lastMinId = minIdInPage ?? lastMinId;

    options.onProgress?.({
      offset: cursorOffset,
      total,
      upsertedCount,
      pagesFetched,
    });

    cursorOffset += page.items.length;
    scanPages += 1;

    if (
      cursorOffset < total &&
      scanPages % checkpointEveryPages === 0
    ) {
      await persistCheckpoint(null);
    }

    // In incremental mode, once the id DESC scan reaches or crosses the previous
    // maxSyncedId, newly completed galleries at the dense-tail boundary are covered.
    if (
      effectiveMode === "incremental" &&
      previousMaxSyncedId != null &&
      minIdInPage !== null &&
      minIdInPage <= previousMaxSyncedId
    ) {
      break;
    }
  }

  // Verify any pending prefix ranges (from full binary-search skips or head prepends during scan/resume)
  if (pendingPrefixRanges.length > 0) {
    if (upsertedCount > 0 || skippedCount > 0 || activeCheckpoint) {
      await persistCheckpoint(null);
    }
    let prefixPages = 0;
    let prefixPrevTotal = total;
    let prefixRewinds = 0;
    while (pendingPrefixRanges.length > 0) {
      if (hasTimeBudgetElapsed()) {
        await persistCheckpoint("time_budget");
        console.warn(
          `[sync:galleries] Pausing during full prefix verification (time budget ${maxDurationMs}ms reached).`
        );
        return {
          mode: effectiveMode,
          total,
          startOffset,
          pagesFetched,
          upsertedCount,
          skippedCount,
          maxSyncedId,
          nextOffset: cursorOffset,
          stoppedEarly: true,
          stoppedReason: "time_budget",
        };
      }
      const [rStart, rEnd] = pendingPrefixRanges[0]!;
      if (rEnd <= rStart) {
        pendingPrefixRanges.shift();
        prefixLastMinId = null;
        prefixLastEndOffset = null;
        continue;
      }
      const chunkLimit = Math.min(batchSize, rEnd - rStart);
      let prefixPage: GalleryPageWindow;
      try {
        prefixPage = await fetchWindow(rStart, chunkLimit);
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await persistCheckpoint(reason);
          console.warn(
            `[sync:galleries] Stopping early during full prefix verification at offset ${rStart} (${reason}).`
          );
          return {
            mode: effectiveMode,
            total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: cursorOffset,
            stoppedEarly: true,
            stoppedReason: reason,
          };
        }
        throw error;
      }

      const prefixTotalDelta = prefixPage.total - prefixPrevTotal;
      prefixPrevTotal = prefixPage.total;
      total = prefixPage.total;
      if (prefixTotalDelta !== 0) {
        if (denseTailFirstMaxId !== null) {
          streamShifted = true;
        }
        if (prefixTotalDelta > 0 && startOffset > 0) {
          startOffset = Math.min(total, startOffset + prefixTotalDelta);
        }
      }
      if (prefixTotalDelta !== 0 && pendingPrefixRanges.length > 1) {
        const shiftedTail = widenPendingRanges(
          pendingPrefixRanges.slice(1),
          prefixTotalDelta,
          total,
          false
        );
        pendingPrefixRanges.splice(1, pendingPrefixRanges.length - 1, ...shiftedTail);
      }
      const newlyPrependedHead: [number, number] | null =
        prefixTotalDelta > 0 && rStart > 0
          ? [0, Math.min(total, prefixTotalDelta)]
          : null;
      const shiftedEnd =
        prefixTotalDelta > 0
          ? Math.min(total, rEnd + prefixTotalDelta)
          : Math.min(total, rEnd);

      if (prefixPage.items.length === 0) {
        if (rStart < prefixPage.total) {
          await persistCheckpoint("incomplete");
          console.warn(
            `[sync:galleries] Incomplete empty prefix page at offset ${rStart} (expected ${prefixPage.total}).`
          );
          return {
            mode: effectiveMode,
            total: prefixPage.total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: cursorOffset,
            stoppedEarly: true,
            stoppedReason: "incomplete",
          };
        }
        pendingPrefixRanges.shift();
        prefixLastMinId = null;
        prefixLastEndOffset = null;
        continue;
      }

      const prefixDisplayable: GalleryListItem[] = [];
      const prefixNonDisplayable: GalleryListItem[] = [];
      const prefixSeenIds = new Set<number>();
      let prefixMinId: number | null = null;
      let prefixMaxId: number | null = null;
      for (const item of prefixPage.items) {
        if (prefixMinId === null || item.id < prefixMinId) prefixMinId = item.id;
        if (prefixMaxId === null || item.id > prefixMaxId) prefixMaxId = item.id;
        // Record every ID returned on this page before deduping write batches so overlapping
        // rows after head prepends are never flagged missing inside [prefixMinId, prefixMaxId].
        prefixSeenIds.add(item.id);
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        if (isDisplayableGallery(item)) {
          prefixDisplayable.push(item);
          if (maxSyncedId === null || item.id > maxSyncedId) {
            maxSyncedId = item.id;
          }
        } else {
          prefixNonDisplayable.push(item);
        }
      }
      if (prefixDisplayable.length > 0) {
        await upsertGalleryBatch(db, prefixDisplayable);
        upsertedCount += prefixDisplayable.length;
      }
      if (prefixNonDisplayable.length > 0) {
        await markNonDisplayableExisting(db, prefixNonDisplayable);
      }

      if (prefixTotalDelta < 0 && rStart > 0 && prefixRewinds < 20) {
        prefixRewinds += 1;
        const rewindStart = Math.max(0, rStart + prefixTotalDelta);
        prefixLastMinId = null;
        prefixLastEndOffset = null;
        if (rewindStart >= shiftedEnd) {
          pendingPrefixRanges.shift();
        } else {
          pendingPrefixRanges[0] = [rewindStart, shiftedEnd];
        }
        continue;
      }

      const pageEndOffset = rStart + prefixPage.items.length;
      if (prefixMinId !== null && prefixMaxId !== null && prefixSeenIds.size > 0) {
        if (
          startOffset > 0 &&
          rStart < startOffset &&
          pageEndOffset >= startOffset &&
          prefixTotalDelta >= 0 &&
          (prefixTailBoundaryMinId === null || prefixMinId < prefixTailBoundaryMinId)
        ) {
          prefixTailBoundaryMinId = prefixMinId;
          prefixReachedDenseTailBoundary = true;
        }
        // When continuing contiguously across prefix pages without stream deletion shrinkage,
        // include any missing IDs sitting strictly between the prior page's minId and this page's maxId.
        const gapUpper =
          prefixLastEndOffset === rStart &&
          prefixTotalDelta <= 0 &&
          prefixLastMinId !== null &&
          prefixLastMinId - 1 > prefixMaxId
            ? prefixLastMinId - 1
            : prefixMaxId;
        await reconcileDeletedInRange(db, prefixMinId, gapUpper, prefixSeenIds);
      }

      prefixLastMinId = prefixMinId;
      prefixLastEndOffset = pageEndOffset;
      const nextStart = prefixLastEndOffset;
      if (nextStart >= shiftedEnd) {
        pendingPrefixRanges.shift();
        prefixLastMinId = null;
        prefixLastEndOffset = null;
      } else {
        pendingPrefixRanges[0] = [nextStart, shiftedEnd];
      }
      if (newlyPrependedHead && newlyPrependedHead[1] > newlyPrependedHead[0]) {
        const mergedTail = mergeRanges([
          ...pendingPrefixRanges,
          newlyPrependedHead,
        ]);
        // Keep active contiguous range first when it is already in progress.
        if (
          nextStart < shiftedEnd &&
          mergedTail.some(([s, e]) => s === nextStart && e === shiftedEnd)
        ) {
          pendingPrefixRanges.splice(
            0,
            pendingPrefixRanges.length,
            [nextStart, shiftedEnd],
            ...mergedTail.filter(([s, e]) => !(s === nextStart && e === shiftedEnd))
          );
        } else {
          pendingPrefixRanges.splice(0, pendingPrefixRanges.length, ...mergedTail);
        }
      }
      prefixPages += 1;
      if (
        pendingPrefixRanges.length > 0 &&
        prefixPages % checkpointEveryPages === 0
      ) {
        await persistCheckpoint(null);
      }
    }
  }

  // Reconcile any deleted ID sitting strictly between the end of the prefix scan
  // and the start of the dense tail ONLY when the two scanned windows are confirmed adjacent
  // (placed outside the prefix-range loop so an interrupted adjacency check still retries on resume).
  if (
    prefixReachedDenseTailBoundary &&
    pendingPrefixRanges.length === 0 &&
    prefixTailBoundaryMinId !== null &&
    denseTailFirstMaxId !== null &&
    prefixTailBoundaryMinId - 1 > denseTailFirstMaxId
  ) {
    const bridgeSeen = new Set<number>([
      denseTailFirstMaxId,
      prefixTailBoundaryMinId,
    ]);
    for (const id of seenIds) {
      if (id >= denseTailFirstMaxId && id <= prefixTailBoundaryMinId) {
        bridgeSeen.add(id);
      }
    }
    let adjacencyConfirmed = !streamShifted;
    if (streamShifted) {
      const checkStart = Math.max(0, startOffset - 1);
      const checkLimit = Math.min(Math.max(2, total - checkStart), 3);
      let boundaryCheck: GalleryPageWindow;
      try {
        boundaryCheck = await fetchWindow(checkStart, checkLimit);
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await persistCheckpoint(reason);
          console.warn(
            `[sync:galleries] Stopping early during prefix-dense adjacency check at offset ${checkStart} (${reason}).`
          );
          return {
            mode: effectiveMode,
            total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: cursorOffset,
            stoppedEarly: true,
            stoppedReason: reason,
          };
        }
        throw error;
      }
      let checkMin: number | null = null;
      let checkMax: number | null = null;
      for (const item of boundaryCheck.items) {
        bridgeSeen.add(item.id);
        if (checkMin === null || item.id < checkMin) checkMin = item.id;
        if (checkMax === null || item.id > checkMax) checkMax = item.id;
      }
      adjacencyConfirmed =
        boundaryCheck.items.length >= 2 &&
        checkMax !== null &&
        checkMin !== null &&
        checkMax >= prefixTailBoundaryMinId &&
        checkMin <= denseTailFirstMaxId;
    }
    if (adjacencyConfirmed) {
      await reconcileDeletedInRange(
        db,
        denseTailFirstMaxId,
        prefixTailBoundaryMinId,
        bridgeSeen
      );
    }
    prefixReachedDenseTailBoundary = false;
  }

  // Reconcile galleries deleted upstream within the scanned ID segment
  // (in both full baseline and incremental modes) without touching orphan rows outside it.
  await reconcileCurrentSegment();

  // In incremental mode, if the previous denseBoundaryId (or items just above denseTailFirstMaxId)
  // was deleted upstream, probe backwards across the old boundary to confirm and reconcile missing IDs.
  if (
    effectiveMode === "incremental" &&
    previousMaxSyncedId !== null &&
    (denseTailFirstMaxId === null || denseTailFirstMaxId < previousMaxSyncedId)
  ) {
    const bridgeSeen = new Set<number>();
    if (denseTailFirstMaxId !== null) {
      bridgeSeen.add(denseTailFirstMaxId);
    }
    let bridgeUpperId: number | null = denseTailFirstMaxId;
    let bridgeCursor = Math.max(0, startOffset);
    let bridgeSteps = 0;
    while (
      bridgeCursor > 0 &&
      bridgeSteps < 4 &&
      (bridgeUpperId === null || bridgeUpperId < previousMaxSyncedId)
    ) {
      bridgeSteps += 1;
      const prevOff = Math.max(0, bridgeCursor - batchSize);
      const bridgeLimit = bridgeCursor - prevOff;
      let bridgePage: GalleryPageWindow;
      try {
        bridgePage = await fetchWindow(prevOff, bridgeLimit);
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await persistCheckpoint(reason);
          console.warn(
            `[sync:galleries] Stopping early during incremental boundary reconciliation at offset ${prevOff} (${reason}).`
          );
          return {
            mode: effectiveMode,
            total,
            startOffset,
            pagesFetched,
            upsertedCount,
            skippedCount,
            maxSyncedId,
            nextOffset: cursorOffset,
            stoppedEarly: true,
            stoppedReason: reason,
          };
        }
        throw error;
      }
      for (const item of bridgePage.items) {
        bridgeSeen.add(item.id);
        if (bridgeUpperId === null || item.id > bridgeUpperId) {
          bridgeUpperId = item.id;
        }
      }
      if (bridgePage.items.length === 0) break;
      bridgeCursor = prevOff;
    }
    const reconcileLower = denseTailFirstMaxId ?? previousMaxSyncedId;
    const reconcileUpper = Math.max(
      previousMaxSyncedId,
      bridgeUpperId ?? previousMaxSyncedId
    );
    if (
      (bridgeCursor === 0 ||
        (bridgeUpperId !== null && bridgeUpperId >= previousMaxSyncedId)) &&
      reconcileLower <= reconcileUpper
    ) {
      await reconcileDeletedInRange(
        db,
        reconcileLower,
        reconcileUpper,
        bridgeSeen
      );
    }
  }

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

  return {
    mode: effectiveMode,
    total,
    startOffset,
    pagesFetched,
    upsertedCount,
    skippedCount,
    maxSyncedId,
    nextOffset: cursorOffset,
    stoppedEarly: false,
    stoppedReason: null,
  };
}
