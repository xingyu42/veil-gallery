import type { DbClient, DbRow } from "./db";
import {
  MAX_MATCHED_CATEGORIES,
  matchSearchCategories,
} from "./search-categories";
import { normalizeSearchQuery } from "./search-normalize";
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
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const primaryMatch = `(
    (search_title ### $1)::pdb.boost(4)
    OR (search_title &&& $1)::pdb.boost(2)
    OR (model_name_cn ### $1)::pdb.boost(5)
    OR (model_name_cn &&& $1)::pdb.boost(3)
    OR (model_name ### $1)::pdb.boost(5)
    OR (model_name &&& $1)::pdb.boost(3)
    OR (search_tags ### $1)::pdb.boost(1.5)
    OR (search_tags &&& $1)::pdb.boost(1)
    OR (category ### $1)::pdb.boost(0.8)
  )`;

  const primaryParams: unknown[] = [normalizedQuery];
  const primaryCategoryClause = category
    ? (() => {
        primaryParams.push(category);
        return ` AND category = $${primaryParams.length}`;
      })()
    : "";

  const primaryWhere = `${DISPLAYABLE_FILTER}${primaryCategoryClause} AND ${primaryMatch}`;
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
  const fallbackCategoryClause = category
    ? (() => {
        fallbackParams.push(category);
        return ` AND category = $${fallbackParams.length}`;
      })()
    : "";
  const fallbackWhere = `${DISPLAYABLE_FILTER}${fallbackCategoryClause} AND NOT (${primaryMatch}) AND ${fuzzyClause}`;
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
  };
}

async function searchWithTrgmFallback(
  db: DbClient,
  normalizedQuery: string,
  category: string | null,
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
  const categoryClause = category
    ? (() => {
        params.push(category);
        return ` AND category = $${params.length}`;
      })()
    : "";

  const primaryMatch = tokenClauses.join(" AND ");
  const primaryWhere = `${DISPLAYABLE_FILTER}${categoryClause} AND (${primaryMatch})`;
  const primaryRelevance = hasPgTrgm
    ? "(CASE WHEN search_title ILIKE $2 THEN 1 ELSE 0 END) DESC, COALESCE(similarity(search_title, $1), 0) DESC"
    : "(CASE WHEN search_title ILIKE $2 THEN 1 ELSE 0 END) DESC";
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
    };
  }

  const fallbackWhere = `${DISPLAYABLE_FILTER}${categoryClause} AND NOT (${primaryMatch}) AND (search_title % $1 OR word_similarity($1, search_title) > 0.25)`;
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
  };
}

/**
 * Search Displayable Galleries in Neon Postgres using ParadeDB `pg_search`
 * (phrase + AND primary recall with fuzzy/pg_trgm low-hit fallback) and
 * automatic `pg_trgm`/ILIKE fallback when `pg_search` is unavailable.
 * Supports optional `category` filtering and `matched_categories` (max 6) when `q` is non-empty.
 */
export async function searchGalleries(
  db: DbClient,
  params: SearchGalleriesParams = {}
): Promise<SearchGalleriesResult> {
  const rawQuery = params.q?.trim() ?? "";
  const category = params.category?.trim() || null;
  const sort: SearchSort = params.sort ?? "relevance";
  const limit = Math.min(48, Math.max(1, Math.floor(params.limit ?? 12)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));

  if (!rawQuery) {
    const orderBy = buildOrderBy(sort, "");
    const whereClause = category
      ? `${DISPLAYABLE_FILTER} AND category = $1`
      : DISPLAYABLE_FILTER;
    const queryParams = category ? [category] : [];
    const page = await queryPagedRows(
      db,
      whereClause,
      orderBy,
      queryParams,
      limit,
      offset
    );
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
        sort,
        limit,
        offset,
        caps.pg_trgm
      );
      return {
        ...result,
        q: rawQuery,
        category,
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
    sort,
    limit,
    offset,
    caps.pg_trgm
  );
  return {
    ...fallbackResult,
    q: rawQuery,
    category,
    matched_categories: matchedCategories,
  };
}
