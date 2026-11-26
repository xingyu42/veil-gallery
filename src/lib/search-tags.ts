import type { DbClient, DbRow } from "./db";
import { normalizeSearchQuery, normalizeSearchText } from "./search-normalize";
import { getSearchCapabilities } from "./search-schema";
import type { Paginated, TagItem } from "./types";
import { USER_AGENT, upstreamUrl } from "./upstream";
import { getUpstreamError } from "./upstream-error";

export const TAGS_UNAVAILABLE = "TAGS_UNAVAILABLE";
export const TAGS_UNAVAILABLE_MESSAGE = "标签索引暂不可用，请稍后再试";

export const DEFAULT_TAG_SYNC_DELAY_MS = 3500;
export const DEFAULT_TAG_SYNC_BATCH_SIZE = 20_000;
const DEFAULT_UPSERT_CHUNK_SIZE = 5_000;
const TAGS_CURSOR_KEY = "tags_cursor";

export const DEFAULT_TAGS_LIMIT = 100;
export const MAX_TAGS_LIMIT = 200;

export type TagSort = "popular" | "name";

export interface TagsSyncCursor {
  total: number;
  pagesFetched: number;
  upsertedCount: number;
  lastFullSyncAt: string;
}

export interface SyncTagsOptions {
  batchSize?: number;
  upsertChunkSize?: number;
  minDelayMs?: number;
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
}

export interface SearchTagsParams {
  q?: string;
  sort?: TagSort;
  limit?: number;
  offset?: number;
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
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const upstreamError = getUpstreamError(res.status);
    if (upstreamError) throw upstreamError;
    throw new Error(`API ${res.status}: ${path}`);
  }
  return res.json();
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
       synced_at = NOW()`,
    [ids, names, normalizedNames, searchNames, galleryCounts]
  );
}

async function saveTagsCursor(
  db: DbClient,
  cursor: TagsSyncCursor
): Promise<void> {
  await db.query(
    `INSERT INTO sync_state (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = NOW()`,
    [TAGS_CURSOR_KEY, JSON.stringify(cursor)]
  );
}

/**
 * Synchronize the full upstream tag directory (`/v1/tags?limit=20000&offset=X`)
 * into Neon Postgres using idempotent UPSERTs and >= 3.5s pacing between requests.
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
  const fetchJson = options.fetchJson ?? defaultFetchJson;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  let lastRequestAt: number | null = null;
  let pagesFetched = 0;
  let upsertedCount = 0;
  let offset = 0;
  let total = 0;

  while (true) {
    if (lastRequestAt !== null && minDelayMs > 0) {
      const elapsed = now() - lastRequestAt;
      if (elapsed < minDelayMs) {
        await sleep(minDelayMs - elapsed);
      }
    }
    lastRequestAt = now();

    const payload = await fetchJson(
      `/v1/tags?limit=${batchSize}&offset=${offset}`
    );
    pagesFetched += 1;
    const page = parseTagPage(payload, offset);
    total = page.total;

    if (page.items.length === 0) break;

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

  await saveTagsCursor(db, {
    total,
    pagesFetched,
    upsertedCount,
    lastFullSyncAt: new Date().toISOString(),
  });

  return {
    total,
    pagesFetched,
    upsertedCount,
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

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isPgSearchOperatorError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /pg_search|paradedb|pdb\.|operator does not exist|tags_bm25_idx/i.test(
    error.message
  );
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
    const page = await queryPagedTagRows(db, "TRUE", orderBy, [], limit, offset);
    const nextOffset = offset + page.items.length;
    return {
      items: page.items,
      total: page.total,
      limit,
      offset,
      has_prev: offset > 0,
      has_next: nextOffset < page.total,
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
      if (!isPgSearchOperatorError(error)) throw error;
      console.warn(
        "[search-tags] pg_search query failed, falling back to pg_trgm/ILIKE:",
        error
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
    has_next: nextOffset < page.total,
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
