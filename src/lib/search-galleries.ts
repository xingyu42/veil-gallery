import type { DbClient, DbRow } from "./db";
import {
  MAX_MATCHED_CATEGORIES,
  matchSearchCategories,
} from "./search-categories";
import {
  dedupeTags,
  normalizeSearchQuery,
  normalizeSearchText,
} from "./search-normalize";
import { getSearchCapabilities } from "./search-schema";
import type { CategoryItem, GalleryListItem, Paginated } from "./types";

export const SEARCH_UNAVAILABLE = "SEARCH_UNAVAILABLE";
export const SEARCH_UNAVAILABLE_MESSAGE = "搜索索引暂不可用，请稍后再试";

const LOW_HIT_THRESHOLD = 5;
const DISPLAYABLE_FILTER = "uploaded_images > 0 AND cover_image_id IS NOT NULL";

const SELECT_GALLERY_COLUMNS = `
  id, title, series_number, category,
  image_count, uploaded_images, status, updated_at,
  cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name
`;

export type SearchSort = "relevance" | "latest" | "images";

export interface SearchGalleriesParams {
  q?: string;
  category?: string;
  tags?: string[];
  sort?: SearchSort;
  limit?: number;
  offset?: number;
}

export interface SearchGalleriesResult extends Paginated<GalleryListItem> {
  has_next: boolean;
  next_offset: number;
  sort: SearchSort;
  q: string;
  category: string | null;
  tags: string[];
  matched_categories?: CategoryItem[];
}

function mapRowToGalleryListItem(row: DbRow): GalleryListItem {
  const coverId = row.cover_image_id != null ? Number(row.cover_image_id) : null;
  const updatedAt =
    row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : String(row.updated_at ?? "");

  return {
    id: Number(row.id),
    title: String(row.title ?? ""),
    series_number: row.series_number != null ? String(row.series_number) : null,
    category: row.category != null ? String(row.category) : null,
    image_count: Number(row.image_count ?? 0),
    uploaded_images: Number(row.uploaded_images ?? 0),
    status: String(row.status ?? "ready"),
    updated_at: updatedAt,
    cover:
      coverId !== null
        ? {
            image_id: coverId,
            width: row.cover_width != null ? Number(row.cover_width) : null,
            height: row.cover_height != null ? Number(row.cover_height) : null,
            orientation:
              row.cover_orientation != null
                ? String(row.cover_orientation)
                : null,
            ...(row.cover_file_name
              ? { file_name: String(row.cover_file_name) }
              : {}),
          }
        : null,
  };
}

function buildOrderBy(sort: SearchSort, relevanceExpr: string): string {
  if (sort === "latest") return "ORDER BY updated_at DESC, id DESC";
  if (sort === "images") return "ORDER BY uploaded_images DESC, id DESC";
  return relevanceExpr
    ? `ORDER BY ${relevanceExpr}, uploaded_images DESC, id DESC`
    : "ORDER BY updated_at DESC, id DESC";
}

function isPgSearchOperatorError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /pg_search|paradedb|pdb\.|operator does not exist|galleries_bm25_idx/i.test(
    error.message
  );
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function appendCategoryFilter(
  category: string | null,
  params: unknown[]
): string {
  if (!category) return "";
  params.push(category);
  return ` AND category = $${params.length}`;
}

/**
 * Build Hybrid Tag Filter SQL clauses (ANDed across multiple tags).
 * Each tag matches explicit Gallery Enrichment `tags` OR a phrase hit on
 * normalized `search_title` / `category`, keeping un-enriched galleries discoverable.
 */
function appendHybridTagFilters(
  tags: readonly string[],
  params: unknown[],
  usePgSearch: boolean
): string {
  if (tags.length === 0) return "";
  const clauses = tags.map((tag) => {
    params.push(tag);
    const rawParam = `$${params.length}`;
    const normTag = normalizeSearchText(tag);
    if (!normTag) {
      return `tags @> ARRAY[${rawParam}]::text[]`;
    }
    if (usePgSearch) {
      params.push(normTag);
      const normParam = `$${params.length}`;
      return `(tags @> ARRAY[${rawParam}]::text[] OR search_title ### ${normParam} OR category ### ${normParam})`;
    }
    params.push(`% ${escapeLikePattern(normTag)} %`);
    const titleLikeParam = `$${params.length}`;
    params.push(`%${escapeLikePattern(tag)}%`);
    const catLikeParam = `$${params.length}`;
    return `(tags @> ARRAY[${rawParam}]::text[] OR (' ' || search_title || ' ') ILIKE ${titleLikeParam} ESCAPE '\\' OR category ILIKE ${catLikeParam} ESCAPE '\\')`;
  });
  return ` AND ${clauses.join(" AND ")}`;
}

async function queryPagedRows(
  db: DbClient,
  whereClause: string,
  orderBy: string,
  params: unknown[],
  limit: number,
  offset: number
): Promise<{ items: GalleryListItem[]; total: number }> {
  const limitParam = `$${params.length + 1}`;
  const offsetParam = `$${params.length + 2}`;
  const rows = await db.query(
    `SELECT ${SELECT_GALLERY_COLUMNS}, COUNT(*) OVER()::int AS total_count
     FROM galleries
     WHERE ${whereClause}
     ${orderBy}
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    [...params, limit, offset]
  );

  if (rows.length > 0) {
    return {
      items: rows.map(mapRowToGalleryListItem),
      total: Number(rows[0]?.total_count ?? rows.length),
    };
  }

  if (offset > 0) {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${whereClause}`,
      params
    );
    return {
      items: [],
      total: Number(countRows[0]?.total_count ?? 0),
    };
  }

  return { items: [], total: 0 };
}

async function searchWithPgSearch(
  db: DbClient,
  normalizedQuery: string,
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const primaryMatch = `(
    (model_name_cn ### $1)::pdb.boost(10)
    OR (model_name_cn &&& $1)::pdb.boost(6)
    OR (model_name ### $1)::pdb.boost(9)
    OR (model_name &&& $1)::pdb.boost(5.5)
    OR (search_title ### $1)::pdb.boost(4)
    OR (search_title &&& $1)::pdb.boost(2)
    OR (search_tags ### $1)::pdb.boost(1.5)
    OR (search_tags &&& $1)::pdb.boost(1)
    OR (category ### $1)::pdb.boost(0.8)
    OR (category &&& $1)::pdb.boost(0.4)
  )`;

  const primaryParams: unknown[] = [normalizedQuery];
  const primaryCategoryClause = appendCategoryFilter(category, primaryParams);
  const primaryTagClause = appendHybridTagFilters(tags, primaryParams, true);

  const primaryWhere = `${DISPLAYABLE_FILTER}${primaryCategoryClause}${primaryTagClause} AND ${primaryMatch}`;
  const primaryOrder = buildOrderBy(sort, "pdb.score(id) DESC");
  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryOrder,
    primaryParams,
    limit,
    offset
  );

  if (primary.total >= LOW_HIT_THRESHOLD) {
    const nextOffset = offset + primary.items.length;
    return {
      items: primary.items,
      total: primary.total,
      limit,
      offset,
      has_next: nextOffset < primary.total,
      next_offset: nextOffset,
      sort,
      q: normalizedQuery,
      category,
      tags,
    };
  }

  const fuzzyClause = hasPgTrgm
    ? `(
        search_title ||| $1::pdb.fuzzy(1)
        OR model_name_cn ||| $1::pdb.fuzzy(1)
        OR model_name ||| $1::pdb.fuzzy(1)
        OR search_tags ||| $1::pdb.fuzzy(1)
        OR search_title % $1
        OR search_title ILIKE $2
      )`
    : `(
        search_title ||| $1::pdb.fuzzy(1)
        OR model_name_cn ||| $1::pdb.fuzzy(1)
        OR model_name ||| $1::pdb.fuzzy(1)
        OR search_tags ||| $1::pdb.fuzzy(1)
      )`;

  const fallbackParams: unknown[] = hasPgTrgm
    ? [normalizedQuery, `%${normalizedQuery}%`]
    : [normalizedQuery];
  const fallbackCategoryClause = appendCategoryFilter(category, fallbackParams);
  const fallbackTagClause = appendHybridTagFilters(tags, fallbackParams, true);
  const fallbackWhere = `${DISPLAYABLE_FILTER}${fallbackCategoryClause}${fallbackTagClause} AND NOT (${primaryMatch}) AND ${fuzzyClause}`;
  const fallbackRelevance = hasPgTrgm
    ? `(CASE WHEN search_title ILIKE $2 THEN 1 ELSE 0 END) DESC, COALESCE(similarity(search_title, $1), 0) DESC, pdb.score(id) DESC`
    : "pdb.score(id) DESC";
  const fallbackOrder = buildOrderBy(sort, fallbackRelevance);

  const fallbackNeeded = Math.max(0, limit - primary.items.length);
  const fallbackOffset = Math.max(0, offset - primary.total);

  let fallbackItems: GalleryListItem[] = [];
  let fallbackTotal = 0;

  if (fallbackNeeded > 0) {
    const fallback = await queryPagedRows(
      db,
      fallbackWhere,
      fallbackOrder,
      fallbackParams,
      fallbackNeeded,
      fallbackOffset
    );
    fallbackItems = fallback.items;
    fallbackTotal = fallback.total;
  } else {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${fallbackWhere}`,
      fallbackParams
    );
    fallbackTotal = Number(countRows[0]?.total_count ?? 0);
  }

  const combined = [...primary.items, ...fallbackItems];
  const total = primary.total + fallbackTotal;
  const nextOffset = offset + combined.length;

  return {
    items: combined,
    total,
    limit,
    offset,
    has_next: nextOffset < total,
    next_offset: nextOffset,
    sort,
    q: normalizedQuery,
    category,
    tags,
  };
}

function buildTrgmPrimaryRelevance(
  tokenCount: number,
  hasPgTrgm: boolean
): string {
  const tokenRefs = Array.from({ length: tokenCount }, (_, i) => `$${i + 3}`);
  const joinAnd = (expr: string) =>
    tokenRefs.map((ref) => `${expr} ILIKE ${ref}`).join(" AND ");

  const tierScore = `(CASE
    WHEN COALESCE(model_name_cn, '') ILIKE $2 OR COALESCE(model_name, '') ILIKE $2 THEN 10
    WHEN (${joinAnd("COALESCE(model_name_cn, '')")}) OR (${joinAnd("COALESCE(model_name, '')")}) THEN 6
    WHEN search_title ILIKE $2 THEN 4
    WHEN (${joinAnd("search_title")}) THEN 2
    WHEN search_tags ILIKE $2 OR (${joinAnd("search_tags")}) THEN 1.5
    WHEN COALESCE(category, '') ILIKE $2 THEN 0.8
    ELSE 0
  END) DESC`;

  return hasPgTrgm
    ? `${tierScore}, COALESCE(similarity(search_title, $1), 0) DESC`
    : tierScore;
}

async function searchWithTrgmFallback(
  db: DbClient,
  normalizedQuery: string,
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const searchCorpusExpr =
    "concat_ws(' ', search_title, search_tags, model_name, model_name_cn, category)";
  const params: unknown[] = [normalizedQuery, `%${normalizedQuery}%`];
  const tokenClauses = tokens.map((token) => {
    params.push(`%${token}%`);
    return `${searchCorpusExpr} ILIKE $${params.length}`;
  });
  const categoryClause = appendCategoryFilter(category, params);
  const tagClause = appendHybridTagFilters(tags, params, false);

  const primaryMatch = tokenClauses.join(" AND ");
  const primaryWhere = `${DISPLAYABLE_FILTER}${categoryClause}${tagClause} AND (${primaryMatch})`;
  const primaryRelevance = buildTrgmPrimaryRelevance(tokens.length, hasPgTrgm);
  const primaryOrder = buildOrderBy(sort, primaryRelevance);

  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryOrder,
    params,
    limit,
    offset
  );

  if (primary.total >= LOW_HIT_THRESHOLD || !hasPgTrgm) {
    const nextOffset = offset + primary.items.length;
    return {
      items: primary.items,
      total: primary.total,
      limit,
      offset,
      has_next: nextOffset < primary.total,
      next_offset: nextOffset,
      sort,
      q: normalizedQuery,
      category,
      tags,
    };
  }

  const fallbackWhere = `${DISPLAYABLE_FILTER}${categoryClause}${tagClause} AND NOT (${primaryMatch}) AND (search_title % $1 OR word_similarity($1, search_title) > 0.25)`;
  const fallbackOrder = buildOrderBy(
    sort,
    "GREATEST(similarity(search_title, $1), word_similarity($1, search_title)) DESC"
  );
  const fallbackNeeded = Math.max(0, limit - primary.items.length);
  const fallbackOffset = Math.max(0, offset - primary.total);

  let fallbackItems: GalleryListItem[] = [];
  let fallbackTotal = 0;

  if (fallbackNeeded > 0) {
    const fallback = await queryPagedRows(
      db,
      fallbackWhere,
      fallbackOrder,
      params,
      fallbackNeeded,
      fallbackOffset
    );
    fallbackItems = fallback.items;
    fallbackTotal = fallback.total;
  } else {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${fallbackWhere}`,
      params
    );
    fallbackTotal = Number(countRows[0]?.total_count ?? 0);
  }

  const combined = [...primary.items, ...fallbackItems];
  const total = primary.total + fallbackTotal;
  const nextOffset = offset + combined.length;

  return {
    items: combined,
    total,
    limit,
    offset,
    has_next: nextOffset < total,
    next_offset: nextOffset,
    sort,
    q: normalizedQuery,
    category,
    tags,
  };
}

async function browseWithoutQuery(
  db: DbClient,
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  usePgSearch: boolean
): Promise<{ items: GalleryListItem[]; total: number }> {
  const queryParams: unknown[] = [];
  const categoryClause = appendCategoryFilter(category, queryParams);
  const tagClause = appendHybridTagFilters(tags, queryParams, usePgSearch);
  const whereClause = `${DISPLAYABLE_FILTER}${categoryClause}${tagClause}`;
  const orderBy = buildOrderBy(sort, "");
  return queryPagedRows(db, whereClause, orderBy, queryParams, limit, offset);
}

/**
 * Search Displayable Galleries in Neon Postgres using ParadeDB `pg_search`
 * (phrase + AND primary recall with fuzzy/pg_trgm low-hit fallback) and
 * automatic `pg_trgm`/ILIKE fallback when `pg_search` is unavailable.
 * Supports optional `category` filtering, multi-value Hybrid Tag Filter (`tags`),
 * and `matched_categories` (max 6) when `q` is non-empty.
 */
export async function searchGalleries(
  db: DbClient,
  params: SearchGalleriesParams = {}
): Promise<SearchGalleriesResult> {
  const rawQuery = params.q?.trim() ?? "";
  const category = params.category?.trim() || null;
  const tags = dedupeTags(params.tags ?? []);
  const sort: SearchSort = params.sort ?? "relevance";
  const limit = Math.min(48, Math.max(1, Math.floor(params.limit ?? 12)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));

  if (!rawQuery) {
    let page: { items: GalleryListItem[]; total: number };
    if (tags.length === 0) {
      page = await browseWithoutQuery(
        db,
        category,
        tags,
        sort,
        limit,
        offset,
        false
      );
    } else {
      const caps = await getSearchCapabilities(db);
      if (caps.pg_search) {
        try {
          page = await browseWithoutQuery(
            db,
            category,
            tags,
            sort,
            limit,
            offset,
            true
          );
        } catch (error) {
          if (!isPgSearchOperatorError(error)) throw error;
          console.warn(
            "[search-galleries] pg_search tag filter failed, falling back to ILIKE:",
            error
          );
          page = await browseWithoutQuery(
            db,
            category,
            tags,
            sort,
            limit,
            offset,
            false
          );
        }
      } else {
        page = await browseWithoutQuery(
          db,
          category,
          tags,
          sort,
          limit,
          offset,
          false
        );
      }
    }

    const nextOffset = offset + page.items.length;
    return {
      items: page.items,
      total: page.total,
      limit,
      offset,
      has_next: nextOffset < page.total,
      next_offset: nextOffset,
      sort,
      q: rawQuery,
      category,
      tags,
    };
  }

  const normalizedQuery = normalizeSearchQuery(rawQuery);
  if (!normalizedQuery) {
    return {
      items: [],
      total: 0,
      limit,
      offset,
      has_next: false,
      next_offset: offset,
      sort,
      q: rawQuery,
      category,
      tags,
      matched_categories: [],
    };
  }

  const [caps, matchedCategories] = await Promise.all([
    getSearchCapabilities(db),
    matchSearchCategories(db, rawQuery, MAX_MATCHED_CATEGORIES),
  ]);

  if (caps.pg_search) {
    try {
      const result = await searchWithPgSearch(
        db,
        normalizedQuery,
        category,
        tags,
        sort,
        limit,
        offset,
        caps.pg_trgm
      );
      return {
        ...result,
        q: rawQuery,
        category,
        tags,
        matched_categories: matchedCategories,
      };
    } catch (error) {
      if (!isPgSearchOperatorError(error)) throw error;
      console.warn(
        "[search-galleries] pg_search query failed, falling back to pg_trgm/ILIKE:",
        error
      );
    }
  }

  const fallbackResult = await searchWithTrgmFallback(
    db,
    normalizedQuery,
    category,
    tags,
    sort,
    limit,
    offset,
    caps.pg_trgm
  );
  return {
    ...fallbackResult,
    q: rawQuery,
    category,
    tags,
    matched_categories: matchedCategories,
  };
}
