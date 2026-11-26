import type { DbClient, DbRow } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { withSearchCache } from "./search-cache";
import { normalizeSearchQuery, normalizeSearchText } from "./search-normalize";
import { getSearchCapabilities } from "./search-schema";
import { escapeLikePattern, isPgSearchUnavailableError } from "./search-sql";
import {
  type UpstreamStopReason,
  classifyUpstreamStopReason,
  createUpstreamPacer,
  fetchUpstreamJson,
  readSyncState,
  upsertSyncState,
} from "./search-sync-helpers";
import type { Paginated, TagItem } from "./types";

export const TAGS_UNAVAILABLE = "TAGS_UNAVAILABLE";
export const TAGS_UNAVAILABLE_MESSAGE = "标签索引暂不可用，请稍后再试";

export const DEFAULT_TAG_SYNC_DELAY_MS = 3500;
export const DEFAULT_TAG_SYNC_BATCH_SIZE = 20_000;
const DEFAULT_UPSERT_CHUNK_SIZE = 5_000;
const TAGS_CURSOR_KEY = "tags_cursor";

export const DEFAULT_TAGS_LIMIT = 100;
export const MAX_TAGS_LIMIT = 200;

export type TagSort = "popular" | "name";

export interface TagsSyncCheckpoint {
  nextOffset: number;
  total: number;
  pagesFetched: number;
  upsertedCount: number;
  boundaryTagId?: number | null;
  stoppedReason: UpstreamStopReason;
  stoppedAt: string;
}

export interface TagsSyncCursor {
  total: number;
  pagesFetched: number;
  upsertedCount: number;
  lastFullSyncAt?: string;
  staleCandidateIds?: number[];
  checkpoint?: TagsSyncCheckpoint | null;
}

export interface SyncTagsOptions {
  batchSize?: number;
  upsertChunkSize?: number;
  minDelayMs?: number;
  resume?: boolean;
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

export interface SyncTagsResult {
  total: number;
  pagesFetched: number;
  upsertedCount: number;
  nextOffset: number;
  stoppedEarly: boolean;
  stoppedReason: UpstreamStopReason | null;
}

export interface SearchTagsParams {
  q?: string;
  sort?: TagSort;
  limit?: number;
  offset?: number;
  skipUnfilteredCount?: boolean;
}

export interface SearchTagsResult extends Paginated<TagItem> {
  has_next: boolean;
  has_prev: boolean;
  next_offset: number;
  sort: TagSort;
  q: string;
}

interface TagPageWindow {
  items: TagItem[];
  total: number;
  offset: number;
}

function parseTagPage(payload: unknown, expectedOffset: number): TagPageWindow {
  const page = payload as Partial<Paginated<TagItem>>;
  if (
    !page ||
    !Array.isArray(page.items) ||
    !Number.isInteger(page.total) ||
    Number(page.total) < 0 ||
    !Number.isInteger(page.offset)
  ) {
    throw new Error("INVALID_UPSTREAM_TAG_PAGE");
  }
  if (Number(page.offset) !== expectedOffset) {
    throw new Error(
      `UPSTREAM_TAG_OFFSET_MISMATCH: expected ${expectedOffset}, got ${page.offset}`
    );
  }
  return {
    items: page.items,
    total: Number(page.total),
    offset: Number(page.offset),
  };
}

async function upsertTagBatch(db: DbClient, tags: TagItem[]): Promise<void> {
  if (tags.length === 0) return;

  const ids: number[] = [];
  const names: string[] = [];
  const normalizedNames: string[] = [];
  const searchNames: string[] = [];
  const galleryCounts: number[] = [];

  for (const tag of tags) {
    ids.push(tag.id);
    names.push(tag.name);
    normalizedNames.push(
      tag.normalized_name ?? tag.name.normalize("NFKC").toLowerCase()
    );
    searchNames.push(normalizeSearchText(tag.name));
    galleryCounts.push(tag.gallery_count ?? 0);
  }

  await db.query(
    `INSERT INTO tags (
       id, name, normalized_name, search_name, gallery_count, synced_at
     )
     SELECT * FROM UNNEST(
       $1::int[], $2::text[], $3::text[], $4::text[], $5::int[]
     ) AS t(
       id, name, normalized_name, search_name, gallery_count
     ), LATERAL (SELECT NOW() AS synced_at) AS ts
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       normalized_name = EXCLUDED.normalized_name,
       search_name = EXCLUDED.search_name,
       gallery_count = EXCLUDED.gallery_count,
       synced_at = NOW()
     WHERE tags.name IS DISTINCT FROM EXCLUDED.name
        OR tags.normalized_name IS DISTINCT FROM EXCLUDED.normalized_name
        OR tags.search_name IS DISTINCT FROM EXCLUDED.search_name
        OR tags.gallery_count IS DISTINCT FROM EXCLUDED.gallery_count`,
    [ids, names, normalizedNames, searchNames, galleryCounts]
  );
}

/**
 * Synchronize the full upstream tag directory (`/v1/tags?limit=20000&offset=X`)
 * into Neon Postgres using idempotent UPSERTs, >= 3.5s pacing, and resumable
 * checkpoints on transient/quota failures.
 */
export async function syncTags(
  db: DbClient,
  options: SyncTagsOptions = {}
): Promise<SyncTagsResult> {
  const batchSize = Math.max(
    1,
    Math.min(
      DEFAULT_TAG_SYNC_BATCH_SIZE,
      Math.floor(options.batchSize ?? DEFAULT_TAG_SYNC_BATCH_SIZE)
    )
  );
  const upsertChunkSize = Math.max(
    1,
    Math.min(
      10_000,
      Math.floor(options.upsertChunkSize ?? DEFAULT_UPSERT_CHUNK_SIZE)
    )
  );
  const minDelayMs = Math.max(
    0,
    options.minDelayMs ?? DEFAULT_TAG_SYNC_DELAY_MS
  );
  const fetchJson =
    options.fetchJson ??
    ((path: string) => fetchUpstreamJson(path, { timeoutMs: 30_000 }));
  const waitTurn = createUpstreamPacer({
    minDelayMs,
    sleep: options.sleep,
    now: options.now,
  });

  const existingCursor = await readSyncState<Partial<TagsSyncCursor>>(
    db,
    TAGS_CURSOR_KEY
  );
  const activeCheckpoint =
    options.resume === false ? null : (existingCursor?.checkpoint ?? null);

  let pagesFetched = 0;
  let upsertedCount = 0;
  let offset = activeCheckpoint ? activeCheckpoint.nextOffset : 0;
  let total = activeCheckpoint ? activeCheckpoint.total : 0;
  let restartedFromZero = false;
  let startedFromZero = offset === 0;
  let lastBoundaryTagId: number | null = activeCheckpoint?.boundaryTagId ?? null;
  const prevStaleCandidates = Array.isArray(existingCursor?.staleCandidateIds)
    ? existingCursor.staleCandidateIds.filter(
        (id) => Number.isInteger(id) && id > 0
      )
    : [];
  const seenIdSet = new Set<number>();
  let initialTotal: number | null = null;
  let totalChangedDuringRun = false;

  async function saveTagCheckpoint(reason: UpstreamStopReason): Promise<void> {
    if (pagesFetched > 0 || activeCheckpoint) {
      await upsertSyncState(db, TAGS_CURSOR_KEY, {
        total: existingCursor?.total ?? total,
        pagesFetched: existingCursor?.pagesFetched ?? 0,
        upsertedCount: existingCursor?.upsertedCount ?? 0,
        lastFullSyncAt: existingCursor?.lastFullSyncAt,
        staleCandidateIds: prevStaleCandidates.filter(
          (id) => !seenIdSet.has(id)
        ),
        checkpoint: {
          nextOffset: offset,
          total,
          pagesFetched:
            restartedFromZero
              ? pagesFetched
              : (activeCheckpoint?.pagesFetched ?? 0) + pagesFetched,
          upsertedCount:
            restartedFromZero
              ? upsertedCount
              : (activeCheckpoint?.upsertedCount ?? 0) + upsertedCount,
          boundaryTagId: lastBoundaryTagId,
          stoppedReason: reason,
          stoppedAt: new Date().toISOString(),
        },
      } satisfies TagsSyncCursor);
    }
  }

  // Verify paused pagination boundary before trusting a non-zero checkpoint offset
  if (activeCheckpoint && offset > 0) {
    if (activeCheckpoint.boundaryTagId == null) {
      console.warn(
        `[sync:tags] Missing pagination boundary in checkpoint at offset ${offset}; restarting from offset 0.`
      );
      offset = 0;
      total = 0;
      restartedFromZero = true;
      startedFromZero = true;
      lastBoundaryTagId = null;
    } else {
      await waitTurn();
      let probePayload: unknown;
      try {
        probePayload = await fetchJson(`/v1/tags?limit=1&offset=${offset - 1}`);
      } catch (error) {
        const reason = classifyUpstreamStopReason(error);
        if (reason) {
          await saveTagCheckpoint(reason);
          console.warn(
            `[sync:tags] Stopping early before resume boundary probe at offset ${offset} (${reason}).`
          );
          return {
            total,
            pagesFetched,
            upsertedCount,
            nextOffset: offset,
            stoppedEarly: true,
            stoppedReason: reason,
          };
        }
        throw error;
      }
      pagesFetched += 1;
      const probePage = parseTagPage(probePayload, offset - 1);
      const probeBoundaryId = probePage.items[0]?.id ?? null;
      if (
        probePage.total !== activeCheckpoint.total ||
        probeBoundaryId !== activeCheckpoint.boundaryTagId
      ) {
        console.warn(
          `[sync:tags] Pagination boundary shifted during pause (expected total=${activeCheckpoint.total}, boundary=${activeCheckpoint.boundaryTagId}; got total=${probePage.total}, boundary=${probeBoundaryId}); restarting from offset 0.`
        );
        offset = 0;
        total = probePage.total;
        restartedFromZero = true;
        startedFromZero = true;
        lastBoundaryTagId = null;
        initialTotal = null;
        totalChangedDuringRun = false;
        seenIdSet.clear();
      } else {
        initialTotal = probePage.total;
        total = probePage.total;
      }
    }
  }

  while (true) {
    await waitTurn();

    let payload: unknown;
    try {
      payload = await fetchJson(`/v1/tags?limit=${batchSize}&offset=${offset}`);
    } catch (error) {
      const reason = classifyUpstreamStopReason(error);
      if (reason) {
        await saveTagCheckpoint(reason);
        console.warn(
          `[sync:tags] Stopping early at offset ${offset} (${reason}) after upserting ${upsertedCount} tags.`
        );
        return {
          total,
          pagesFetched,
          upsertedCount,
          nextOffset: offset,
          stoppedEarly: true,
          stoppedReason: reason,
        };
      }
      throw error;
    }

    pagesFetched += 1;
    const page = parseTagPage(payload, offset);
    if (initialTotal === null) {
      initialTotal = page.total;
    } else if (page.total !== initialTotal) {
      totalChangedDuringRun = true;
    }
    total = page.total;

    if (page.items.length === 0) {
      if (offset < total) {
        await saveTagCheckpoint("incomplete");
        console.warn(
          `[sync:tags] Stopping early at offset ${offset} (incomplete empty page; expected ${total}) after upserting ${upsertedCount} tags.`
        );
        return {
          total,
          pagesFetched,
          upsertedCount,
          nextOffset: offset,
          stoppedEarly: true,
          stoppedReason: "incomplete",
        };
      }
      break;
    }

    for (const item of page.items) {
      seenIdSet.add(item.id);
    }
    lastBoundaryTagId = page.items[page.items.length - 1]!.id;

    for (let i = 0; i < page.items.length; i += upsertChunkSize) {
      const chunk = page.items.slice(i, i + upsertChunkSize);
      await upsertTagBatch(db, chunk);
      upsertedCount += chunk.length;
    }

    offset += page.items.length;

    options.onProgress?.({
      offset,
      total,
      upsertedCount,
      pagesFetched,
    });

    if (offset >= total) break;
  }

  let nextStaleCandidateIds = prevStaleCandidates.filter(
    (id) => !seenIdSet.has(id)
  );

  if (total > 0 && (totalChangedDuringRun || (startedFromZero && seenIdSet.size !== total))) {
    // Clear stale checkpoint so next run restarts cleanly from offset 0
    // rather than recording lastFullSyncAt or deleting valid shifted tags.
    if (existingCursor || activeCheckpoint) {
      await upsertSyncState(db, TAGS_CURSOR_KEY, {
        total: existingCursor?.total ?? 0,
        pagesFetched: existingCursor?.pagesFetched ?? 0,
        upsertedCount: existingCursor?.upsertedCount ?? 0,
        lastFullSyncAt: existingCursor?.lastFullSyncAt,
        staleCandidateIds: nextStaleCandidateIds,
        checkpoint: null,
      } satisfies TagsSyncCursor);
    }
    console.warn(
      `[sync:tags] Skipping stale tag cleanup and full-sync completion: collected ${seenIdSet.size} unique tags, initialTotal=${initialTotal}, finalTotal=${total}.`
    );
    return {
      total,
      pagesFetched,
      upsertedCount,
      nextOffset: 0,
      stoppedEarly: true,
      stoppedReason: "incomplete",
    };
  }

  if (startedFromZero && total > 0) {
    const seenIdsArray = Array.from(seenIdSet);
    if (pagesFetched === 1) {
      // Single-page snapshot has no inter-page offset drift, so unseen DB tags can be removed directly.
      await db.query(
        `DELETE FROM tags AS t
         WHERE NOT EXISTS (
           SELECT 1 FROM UNNEST($1::int[]) AS s(id) WHERE s.id = t.id
         )`,
        [seenIdsArray]
      );
      nextStaleCandidateIds = [];
    } else {
      // Multi-page offset pagination can skip a live tag while keeping total unchanged;
      // require two consecutive completed scans to confirm before deleting.
      const missingRows = await db.query(
        `SELECT t.id
         FROM tags AS t
         WHERE NOT EXISTS (
           SELECT 1 FROM UNNEST($1::int[]) AS s(id) WHERE s.id = t.id
         )`,
        [seenIdsArray]
      );
      const missingIds = missingRows
        .map((row) => Number(row.id))
        .filter((id) => Number.isInteger(id) && id > 0);
      const prevCandidateSet = new Set(prevStaleCandidates);
      const confirmedDeleteIds = missingIds.filter((id) =>
        prevCandidateSet.has(id)
      );
      nextStaleCandidateIds = missingIds.filter(
        (id) => !prevCandidateSet.has(id)
      );

      if (confirmedDeleteIds.length > 0) {
        await db.query(
          `DELETE FROM tags WHERE id = ANY($1::int[])`,
          [confirmedDeleteIds]
        );
      }
    }
  }

  const useResumedTotals = activeCheckpoint && !restartedFromZero;
  await upsertSyncState(db, TAGS_CURSOR_KEY, {
    total,
    pagesFetched: (useResumedTotals ? activeCheckpoint.pagesFetched : 0) + pagesFetched,
    upsertedCount: (useResumedTotals ? activeCheckpoint.upsertedCount : 0) + upsertedCount,
    lastFullSyncAt: new Date().toISOString(),
    staleCandidateIds: nextStaleCandidateIds,
    checkpoint: null,
  } satisfies TagsSyncCursor);

  return {
    total,
    pagesFetched,
    upsertedCount,
    nextOffset: offset,
    stoppedEarly: false,
    stoppedReason: null,
  };
}

function mapRowToTagItem(row: DbRow): TagItem {
  return {
    id: Number(row.id),
    name: String(row.name ?? ""),
    normalized_name: String(row.normalized_name ?? ""),
    gallery_count: Number(row.gallery_count ?? 0),
  };
}

async function queryPagedTagRows(
  db: DbClient,
  whereClause: string,
  orderBy: string,
  params: unknown[],
  limit: number,
  offset: number
): Promise<{ items: TagItem[]; total: number }> {
  const limitParam = `$${params.length + 1}`;
  const offsetParam = `$${params.length + 2}`;
  const rows = await db.query(
    `SELECT id, name, normalized_name, gallery_count, COUNT(*) OVER()::int AS total_count
     FROM tags
     WHERE ${whereClause}
     ${orderBy}
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    [...params, limit, offset]
  );

  if (rows.length > 0) {
    return {
      items: rows.map(mapRowToTagItem),
      total: Number(rows[0]?.total_count ?? rows.length),
    };
  }

  if (offset > 0) {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total_count FROM tags WHERE ${whereClause}`,
      params
    );
    return {
      items: [],
      total: Number(countRows[0]?.total_count ?? 0),
    };
  }

  return { items: [], total: 0 };
}

function buildTagSortTieBreaker(sort: TagSort): string {
  return sort === "name"
    ? "LOWER(name) ASC, name ASC, id ASC"
    : "gallery_count DESC, id ASC";
}

async function executeRankedTagSearch(
  db: DbClient,
  rawQuery: string,
  normalizedQuery: string,
  sort: TagSort,
  limit: number,
  offset: number,
  usePgSearch: boolean,
  hasPgTrgm: boolean
): Promise<{ items: TagItem[]; total: number }> {
  const exactRaw = rawQuery;
  const prefixRaw = `${escapeLikePattern(rawQuery)}%`;
  const subRaw = `%${escapeLikePattern(rawQuery)}%`;

  const hasNormalized = normalizedQuery.length > 0;
  const exactNorm = normalizedQuery;
  const prefixNorm = `${escapeLikePattern(normalizedQuery)}%`;
  const subNorm = `%${escapeLikePattern(normalizedQuery)}%`;

  // Parameter slots:
  // $1: exactRaw, $2: prefixRaw, $3: subRaw
  // $4: exactNorm, $5: prefixNorm, $6: subNorm (when hasNormalized)
  const params: unknown[] = [exactRaw, prefixRaw, subRaw];
  if (hasNormalized) {
    params.push(exactNorm, prefixNorm, subNorm);
  }

  const exactExpr = hasNormalized
    ? "(LOWER(name) = LOWER($1) OR LOWER(normalized_name) = LOWER($1) OR search_name = $4)"
    : "(LOWER(name) = LOWER($1) OR LOWER(normalized_name) = LOWER($1))";

  const prefixExpr = hasNormalized
    ? "(name ILIKE $2 ESCAPE '\\' OR normalized_name ILIKE $2 ESCAPE '\\' OR search_name ILIKE $5 ESCAPE '\\')"
    : "(name ILIKE $2 ESCAPE '\\' OR normalized_name ILIKE $2 ESCAPE '\\')";

  const substrExpr = hasNormalized
    ? "(name ILIKE $3 ESCAPE '\\' OR normalized_name ILIKE $3 ESCAPE '\\' OR search_name ILIKE $6 ESCAPE '\\')"
    : "(name ILIKE $3 ESCAPE '\\' OR normalized_name ILIKE $3 ESCAPE '\\')";

  const ftsPrimaryExpr =
    usePgSearch && hasNormalized
      ? "(name ### $4 OR name &&& $4 OR normalized_name ### $4 OR normalized_name &&& $4 OR search_name ### $4 OR search_name &&& $4)"
      : null;

  const tier1Expr = ftsPrimaryExpr
    ? `(${substrExpr} OR ${ftsPrimaryExpr})`
    : substrExpr;

  const fuzzyExpr =
    usePgSearch && hasNormalized
      ? "(name ||| $4::pdb.fuzzy(1) OR normalized_name ||| $4::pdb.fuzzy(1) OR search_name ||| $4::pdb.fuzzy(1))"
      : hasPgTrgm
        ? "(name % $1 OR normalized_name % $1)"
        : null;

  const whereParts = [exactExpr, prefixExpr, tier1Expr];
  if (fuzzyExpr) whereParts.push(fuzzyExpr);
  const whereClause = whereParts.join(" OR ");

  const rankCase = `CASE
    WHEN ${exactExpr} THEN 3
    WHEN ${prefixExpr} THEN 2
    WHEN ${tier1Expr} THEN 1
    ELSE 0
  END`;

  const orderBy = `ORDER BY ${rankCase} DESC, ${buildTagSortTieBreaker(sort)}`;

  return queryPagedTagRows(db, whereClause, orderBy, params, limit, offset);
}

export async function getCachedUnfilteredTagsTotal(
  db: DbClient
): Promise<number> {
  return withSearchCache(["tags", "unfiltered-total"], 300, async () => {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total_count FROM tags`,
      []
    );
    return Number(countRows[0]?.total_count ?? 0);
  });
}

/**
 * Load paginated tag results via Next.js Data Cache with unfiltered total count
 * fetched independently at the same cache level (no nested `unstable_cache`).
 */
export async function loadCachedTagPage(
  db: DbClient,
  cacheScope: string,
  params: { q: string; sort: TagSort; limit: number; offset: number }
): Promise<SearchTagsResult> {
  const trimmedQ = params.q.trim();
  if (!trimmedQ) {
    const pagePromise = withSearchCache(
      [cacheScope, "", params.sort, String(params.limit), String(params.offset)],
      300,
      () => searchTags(db, { ...params, q: "", skipUnfilteredCount: true })
    );
    const totalPromise = getCachedUnfilteredTagsTotal(db);
    const [page, cachedTotal] = await Promise.all([pagePromise, totalPromise]);
    const total = page.total >= 0 ? page.total : cachedTotal;
    const nextOffset = params.offset + page.items.length;
    return {
      ...page,
      total,
      has_next: page.items.length > 0 && nextOffset < total,
    };
  }

  return withSearchCache(
    [cacheScope, trimmedQ, params.sort, String(params.limit), String(params.offset)],
    300,
    () => searchTags(db, params)
  );
}

/**
 * Search and paginate the full synced `tags` directory in Neon Postgres.
 * Ranks matches by `exact > prefix > substring/FTS > gallery_count DESC`
 * when `q` is non-empty.
 */
export async function searchTags(
  db: DbClient,
  params: SearchTagsParams = {}
): Promise<SearchTagsResult> {
  const rawQuery = params.q?.trim() ?? "";
  const sort: TagSort = params.sort === "name" ? "name" : "popular";
  const limit = Math.min(
    MAX_TAGS_LIMIT,
    Math.max(1, Math.floor(params.limit ?? DEFAULT_TAGS_LIMIT))
  );
  const offset = Math.max(0, Math.floor(params.offset ?? 0));

  if (!rawQuery) {
    const orderBy = `ORDER BY ${buildTagSortTieBreaker(sort)}`;
    const rows = await db.query(
      `SELECT id, name, normalized_name, gallery_count
       FROM tags
       ${orderBy}
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    );
    const items = rows.map(mapRowToTagItem);
    const total =
      items.length === 0 && offset === 0
        ? 0
        : items.length > 0 && items.length < limit
          ? offset + items.length
          : params.skipUnfilteredCount
            ? -1
            : await getCachedUnfilteredTagsTotal(db);
    const nextOffset = offset + items.length;
    return {
      items,
      total,
      limit,
      offset,
      has_prev: offset > 0,
      has_next: items.length > 0 && total >= 0 && nextOffset < total,
      next_offset: nextOffset,
      sort,
      q: rawQuery,
    };
  }

  const normalizedQuery = normalizeSearchQuery(rawQuery);
  const caps = await getSearchCapabilities(db);

  let page: { items: TagItem[]; total: number };
  if (caps.pg_search && normalizedQuery) {
    try {
      page = await executeRankedTagSearch(
        db,
        rawQuery,
        normalizedQuery,
        sort,
        limit,
        offset,
        true,
        caps.pg_trgm
      );
    } catch (error) {
      if (!isPgSearchUnavailableError(error)) throw error;
      console.warn(
        "[search-tags] pg_search query failed, falling back to pg_trgm/ILIKE:",
        sanitizeDbErrorMessage(error)
      );
      page = await executeRankedTagSearch(
        db,
        rawQuery,
        normalizedQuery,
        sort,
        limit,
        offset,
        false,
        caps.pg_trgm
      );
    }
  } else {
    page = await executeRankedTagSearch(
      db,
      rawQuery,
      normalizedQuery,
      sort,
      limit,
      offset,
      false,
      caps.pg_trgm
    );
  }

  const nextOffset = offset + page.items.length;
  return {
    items: page.items,
    total: page.total,
    limit,
    offset,
    has_prev: offset > 0,
    has_next: page.items.length > 0 && nextOffset < page.total,
    next_offset: nextOffset,
    sort,
    q: rawQuery,
  };
}

/**
 * Find up to `maxLimit` (default 12) matching tags for the `/search` header strip.
 * Returns `[]` when `query` is blank or if the `tags` table has not been migrated yet.
 */
export async function searchMatchedTags(
  db: DbClient,
  query: string,
  maxLimit = 12
): Promise<TagItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const limit = Math.min(12, Math.max(1, Math.floor(maxLimit)));
  try {
    const result = await searchTags(db, {
      q: trimmed,
      sort: "popular",
      limit,
      offset: 0,
    });
    return result.items;
  } catch (error) {
    if (
      error instanceof Error &&
      /relation\s+"?tags"?\s+does\s+not\s+exist/i.test(error.message)
    ) {
      return [];
    }
    throw error;
  }
}
