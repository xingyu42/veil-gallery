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
import {
  DISPLAYABLE_GALLERY_SQL,
  escapeLikePattern,
  isPgSearchUnavailableError,
} from "./search-sql";
import type { CategoryItem, GalleryListItem, Paginated } from "./types";

export const SEARCH_UNAVAILABLE = "SEARCH_UNAVAILABLE";
export const SEARCH_UNAVAILABLE_MESSAGE = "搜索索引暂不可用，请稍后再试";

const LOW_HIT_THRESHOLD = 5;
const MAX_MODEL_ALIASES = 5;
const NON_LATIN_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const NON_ASCII_RE = /[^\x00-\x7F]/;
const LATIN_LETTER_RE = /[a-z]/i;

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
    const hasNonAscii = NON_ASCII_RE.test(normTag);
    const escapedNorm = escapeLikePattern(normTag);
    params.push(hasNonAscii ? `%${escapedNorm}%` : `% ${escapedNorm} %`);
    const titleLikeParam = `$${params.length}`;
    const titleMatchExpr = hasNonAscii
      ? `search_title ILIKE ${titleLikeParam} ESCAPE '\\'`
      : `(' ' || search_title || ' ') ILIKE ${titleLikeParam} ESCAPE '\\'`;
    params.push(`%${escapeLikePattern(tag)}%`);
    const catLikeParam = `$${params.length}`;
    return `(tags @> ARRAY[${rawParam}]::text[] OR ${titleMatchExpr} OR category ILIKE ${catLikeParam} ESCAPE '\\')`;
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

async function queryRemainingTier(
  db: DbClient,
  whereClause: string,
  orderBy: string,
  params: unknown[],
  needed: number,
  offset: number
): Promise<{ items: GalleryListItem[]; total: number }> {
  if (needed > 0) {
    return queryPagedRows(db, whereClause, orderBy, params, needed, offset);
  }
  const countRows = await db.query(
    `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${whereClause}`,
    params
  );
  return {
    items: [],
    total: Number(countRows[0]?.total_count ?? 0),
  };
}

function collectNormalizedAliases(
  rows: DbRow[],
  normalizedQuery: string
): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];

  for (const row of rows) {
    if (typeof row.model_name !== "string") continue;
    const normalized = normalizeSearchText(row.model_name);
    if (!normalized || normalized === normalizedQuery) continue;
    if (!LATIN_LETTER_RE.test(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    aliases.push(normalized);
    if (aliases.length >= MAX_MODEL_ALIASES) break;
  }

  return aliases;
}

/**
 * Look up distinct normalized Latin/pinyin `model_name` aliases from already-enriched
 * Displayable Galleries when the search query contains non-Latin/CJK characters.
 */
async function resolveModelAliases(
  db: DbClient,
  rawQuery: string,
  normalizedQuery: string,
  usePgSearch: boolean
): Promise<string[]> {
  if (!NON_LATIN_CHAR_RE.test(rawQuery) || !normalizedQuery) {
    return [];
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const cjkTokens =
    tokens.length > 1 ? tokens.filter((t) => NON_LATIN_CHAR_RE.test(t)) : [];

  const baseFilter = `${DISPLAYABLE_GALLERY_SQL}
    AND model_name_cn IS NOT NULL AND BTRIM(model_name_cn) <> ''
    AND model_name IS NOT NULL AND BTRIM(model_name) <> ''`;

  if (usePgSearch) {
    const params: unknown[] = [normalizedQuery];
    const matchClauses = ["model_name_cn ### $1", "model_name_cn &&& $1"];
    for (const token of cjkTokens) {
      params.push(token);
      matchClauses.push(`model_name_cn ### $${params.length}`);
    }

    const rows = await db.query(
      `SELECT model_name, COUNT(*)::int AS alias_count
       FROM galleries
       WHERE ${baseFilter}
         AND (${matchClauses.join(" OR ")})
       GROUP BY model_name
       ORDER BY alias_count DESC, model_name ASC
       LIMIT 20`,
      params
    );
    return collectNormalizedAliases(rows, normalizedQuery);
  }

  const trimmedRaw = rawQuery.trim();
  const params: unknown[] = [trimmedRaw, `%${escapeLikePattern(normalizedQuery)}%`];
  const matchClauses = [
    "LOWER(BTRIM(model_name_cn)) = LOWER($1)",
    "model_name_cn ILIKE $2 ESCAPE '\\'",
  ];
  if (cjkTokens.length > 0) {
    params.push(cjkTokens);
    matchClauses.push(`LOWER(BTRIM(model_name_cn)) = ANY($${params.length}::text[])`);
  }

  const rows = await db.query(
    `SELECT model_name, COUNT(*)::int AS alias_count
     FROM galleries
     WHERE ${baseFilter}
       AND (${matchClauses.join(" OR ")})
     GROUP BY model_name
     ORDER BY (CASE WHEN LOWER(BTRIM(model_name_cn)) = LOWER($1) THEN 1 ELSE 0 END) DESC,
              alias_count DESC,
              model_name ASC
     LIMIT 20`,
    params
  );
  return collectNormalizedAliases(rows, normalizedQuery);
}

function buildPgSearchDirectMatch(paramRef: string): string {
  return `(
    model_name_cn ### ${paramRef}::pdb.boost(10)
    OR model_name_cn &&& ${paramRef}::pdb.boost(6)
    OR model_name ### ${paramRef}::pdb.boost(9)
    OR model_name &&& ${paramRef}::pdb.boost(5.5)
    OR search_title ### ${paramRef}::pdb.boost(4)
    OR search_title &&& ${paramRef}::pdb.boost(2)
    OR search_tags ### ${paramRef}::pdb.boost(1.5)
    OR search_tags &&& ${paramRef}::pdb.boost(1)
    OR category ### ${paramRef}::pdb.boost(0.8)
    OR category &&& ${paramRef}::pdb.boost(0.4)
  )`;
}

function buildPgSearchAliasMatch(aliasRefs: readonly string[]): string {
  const perAlias = aliasRefs.map(
    (ref) => `(
      model_name ### ${ref}::pdb.boost(0.3)
      OR model_name &&& ${ref}::pdb.boost(0.2)
      OR search_title ### ${ref}::pdb.boost(0.15)
      OR search_title &&& ${ref}::pdb.boost(0.1)
      OR search_tags ### ${ref}::pdb.boost(0.08)
      OR category ### ${ref}::pdb.boost(0.05)
    )`
  );
  return `(${perAlias.join(" OR ")})`;
}

async function searchWithPgSearch(
  db: DbClient,
  normalizedQuery: string,
  aliases: string[],
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const directMatch = buildPgSearchDirectMatch("$1");

  // Non-relevance sorts (latest / images) can merge direct + alias recall into one query.
  if (sort !== "relevance" && aliases.length > 0) {
    const primaryParams: unknown[] = [normalizedQuery, ...aliases];
    const aliasRefs = aliases.map((_, i) => `$${i + 2}`);
    const aliasMatch = buildPgSearchAliasMatch(aliasRefs);
    const primaryCategoryClause = appendCategoryFilter(category, primaryParams);
    const primaryTagClause = appendHybridTagFilters(tags, primaryParams, true);

    const combinedMatch = `(${directMatch} OR ${aliasMatch})`;
    const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${primaryCategoryClause}${primaryTagClause} AND ${combinedMatch}`;
    const primaryOrder = buildOrderBy(sort, "");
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
    const fallbackAliasStart = fallbackParams.length + 1;
    fallbackParams.push(...aliases);
    const fallbackAliasMatch = buildPgSearchAliasMatch(
      aliases.map((_, i) => `$${fallbackAliasStart + i}`)
    );
    const fallbackCategoryClause = appendCategoryFilter(category, fallbackParams);
    const fallbackTagClause = appendHybridTagFilters(tags, fallbackParams, true);
    const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${fallbackCategoryClause}${fallbackTagClause} AND NOT (${directMatch} OR ${fallbackAliasMatch}) AND ${fuzzyClause}`;
    const fallbackOrder = buildOrderBy(sort, "");

    const fallback = await queryRemainingTier(
      db,
      fallbackWhere,
      fallbackOrder,
      fallbackParams,
      Math.max(0, limit - primary.items.length),
      Math.max(0, offset - primary.total)
    );
    const combined = [...primary.items, ...fallback.items];
    const total = primary.total + fallback.total;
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

  // Relevance sort (or no aliases): Tier 1 = direct query match
  const primaryParams: unknown[] = [normalizedQuery];
  const primaryCategoryClause = appendCategoryFilter(category, primaryParams);
  const primaryTagClause = appendHybridTagFilters(tags, primaryParams, true);

  const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${primaryCategoryClause}${primaryTagClause} AND ${directMatch}`;
  const primaryOrder = buildOrderBy(sort, "pdb.score(id) DESC");
  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryOrder,
    primaryParams,
    limit,
    offset
  );

  let combined = [...primary.items];
  let nonFuzzyTotal = primary.total;

  // Tier 2 (relevance): low-weight alias-only supplemental recall strictly after Tier 1
  if (aliases.length > 0) {
    const aliasParams: unknown[] = [normalizedQuery, ...aliases];
    const aliasRefs = aliases.map((_, i) => `$${i + 2}`);
    const aliasMatch = buildPgSearchAliasMatch(aliasRefs);
    const aliasCategoryClause = appendCategoryFilter(category, aliasParams);
    const aliasTagClause = appendHybridTagFilters(tags, aliasParams, true);
    const aliasWhere = `${DISPLAYABLE_GALLERY_SQL}${aliasCategoryClause}${aliasTagClause} AND NOT (${directMatch}) AND ${aliasMatch}`;
    const aliasOrder = buildOrderBy(sort, "pdb.score(id) DESC");

    const aliasTier = await queryRemainingTier(
      db,
      aliasWhere,
      aliasOrder,
      aliasParams,
      Math.max(0, limit - combined.length),
      Math.max(0, offset - nonFuzzyTotal)
    );
    combined = [...combined, ...aliasTier.items];
    nonFuzzyTotal += aliasTier.total;
  }

  if (nonFuzzyTotal >= LOW_HIT_THRESHOLD) {
    const nextOffset = offset + combined.length;
    return {
      items: combined,
      total: nonFuzzyTotal,
      limit,
      offset,
      has_next: nextOffset < nonFuzzyTotal,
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
  let excludeClause = `NOT (${directMatch})`;
  if (aliases.length > 0) {
    const aliasStart = fallbackParams.length + 1;
    fallbackParams.push(...aliases);
    const aliasMatch = buildPgSearchAliasMatch(
      aliases.map((_, i) => `$${aliasStart + i}`)
    );
    excludeClause = `NOT (${directMatch} OR ${aliasMatch})`;
  }
  const fallbackCategoryClause = appendCategoryFilter(category, fallbackParams);
  const fallbackTagClause = appendHybridTagFilters(tags, fallbackParams, true);
  const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${fallbackCategoryClause}${fallbackTagClause} AND ${excludeClause} AND ${fuzzyClause}`;
  const fallbackRelevance = hasPgTrgm
    ? `(CASE WHEN search_title ILIKE $2 THEN 1 ELSE 0 END) DESC, COALESCE(similarity(search_title, $1), 0) DESC, pdb.score(id) DESC`
    : "pdb.score(id) DESC";
  const fallbackOrder = buildOrderBy(sort, fallbackRelevance);

  const fallback = await queryRemainingTier(
    db,
    fallbackWhere,
    fallbackOrder,
    fallbackParams,
    Math.max(0, limit - combined.length),
    Math.max(0, offset - nonFuzzyTotal)
  );

  combined = [...combined, ...fallback.items];
  const total = nonFuzzyTotal + fallback.total;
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

function buildTrgmAliasClauses(
  aliases: readonly string[],
  searchCorpusExpr: string,
  params: unknown[]
): { aliasMatch: string; aliasRelevance: string } {
  const perAliasClauses: string[] = [];
  const aliasPhraseParams: string[] = [];

  for (const alias of aliases) {
    params.push(`%${escapeLikePattern(alias)}%`);
    aliasPhraseParams.push(`$${params.length}`);
    const aliasTokens = alias.split(/\s+/).filter(Boolean);
    const tokenClauses = aliasTokens.map((token) => {
      params.push(`%${escapeLikePattern(token)}%`);
      return `${searchCorpusExpr} ILIKE $${params.length} ESCAPE '\\'`;
    });
    perAliasClauses.push(`(${tokenClauses.join(" AND ")})`);
  }

  const anyPhrase = (expr: string) =>
    aliasPhraseParams.map((ref) => `${expr} ILIKE ${ref} ESCAPE '\\'`).join(" OR ");

  const aliasRelevance = `(CASE
    WHEN ${anyPhrase("COALESCE(model_name, '')")} THEN 0.3
    WHEN ${anyPhrase("search_title")} THEN 0.15
    WHEN ${anyPhrase("search_tags")} THEN 0.08
    WHEN ${anyPhrase("COALESCE(category, '')")} THEN 0.05
    ELSE 0.02
  END) DESC`;

  return {
    aliasMatch: `(${perAliasClauses.join(" OR ")})`,
    aliasRelevance,
  };
}

async function searchWithTrgmFallback(
  db: DbClient,
  normalizedQuery: string,
  aliases: string[],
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
  const directMatch = tokenClauses.join(" AND ");

  if (sort !== "relevance" && aliases.length > 0) {
    const aliasParams = [...params];
    const { aliasMatch } = buildTrgmAliasClauses(
      aliases,
      searchCorpusExpr,
      aliasParams
    );
    const categoryClause = appendCategoryFilter(category, aliasParams);
    const tagClause = appendHybridTagFilters(tags, aliasParams, false);

    const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause} AND ((${directMatch}) OR (${aliasMatch}))`;
    const primary = await queryPagedRows(
      db,
      primaryWhere,
      buildOrderBy(sort, ""),
      aliasParams,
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

    const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause} AND NOT ((${directMatch}) OR (${aliasMatch})) AND (search_title % $1 OR word_similarity($1, search_title) > 0.25)`;
    const fallback = await queryRemainingTier(
      db,
      fallbackWhere,
      buildOrderBy(sort, ""),
      aliasParams,
      Math.max(0, limit - primary.items.length),
      Math.max(0, offset - primary.total)
    );
    const combined = [...primary.items, ...fallback.items];
    const total = primary.total + fallback.total;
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

  const primaryParams = [...params];
  const categoryClause = appendCategoryFilter(category, primaryParams);
  const tagClause = appendHybridTagFilters(tags, primaryParams, false);

  const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause} AND (${directMatch})`;
  const primaryRelevance = buildTrgmPrimaryRelevance(tokens.length, hasPgTrgm);
  const primaryOrder = buildOrderBy(sort, primaryRelevance);

  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryOrder,
    primaryParams,
    limit,
    offset
  );

  let combined = [...primary.items];
  let nonFuzzyTotal = primary.total;
  let excludeClause = `NOT (${directMatch})`;
  let fallbackParams = primaryParams;
  let fallbackCategoryClause = categoryClause;
  let fallbackTagClause = tagClause;

  if (aliases.length > 0) {
    const aliasParams = [...params];
    const { aliasMatch, aliasRelevance } = buildTrgmAliasClauses(
      aliases,
      searchCorpusExpr,
      aliasParams
    );
    const aliasCategoryClause = appendCategoryFilter(category, aliasParams);
    const aliasTagClause = appendHybridTagFilters(tags, aliasParams, false);
    const aliasWhere = `${DISPLAYABLE_GALLERY_SQL}${aliasCategoryClause}${aliasTagClause} AND NOT (${directMatch}) AND ${aliasMatch}`;
    const aliasOrder = buildOrderBy(
      sort,
      hasPgTrgm
        ? `${aliasRelevance}, COALESCE(similarity(search_title, $1), 0) DESC`
        : aliasRelevance
    );

    const aliasTier = await queryRemainingTier(
      db,
      aliasWhere,
      aliasOrder,
      aliasParams,
      Math.max(0, limit - combined.length),
      Math.max(0, offset - nonFuzzyTotal)
    );
    combined = [...combined, ...aliasTier.items];
    nonFuzzyTotal += aliasTier.total;
    excludeClause = `NOT ((${directMatch}) OR ${aliasMatch})`;
    fallbackParams = aliasParams;
    fallbackCategoryClause = aliasCategoryClause;
    fallbackTagClause = aliasTagClause;
  }

  if (nonFuzzyTotal >= LOW_HIT_THRESHOLD || !hasPgTrgm) {
    const nextOffset = offset + combined.length;
    return {
      items: combined,
      total: nonFuzzyTotal,
      limit,
      offset,
      has_next: nextOffset < nonFuzzyTotal,
      next_offset: nextOffset,
      sort,
      q: normalizedQuery,
      category,
      tags,
    };
  }

  const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${fallbackCategoryClause}${fallbackTagClause} AND ${excludeClause} AND (search_title % $1 OR word_similarity($1, search_title) > 0.25)`;
  const fallbackOrder = buildOrderBy(
    sort,
    "GREATEST(similarity(search_title, $1), word_similarity($1, search_title)) DESC"
  );
  const fallback = await queryRemainingTier(
    db,
    fallbackWhere,
    fallbackOrder,
    fallbackParams,
    Math.max(0, limit - combined.length),
    Math.max(0, offset - nonFuzzyTotal)
  );

  combined = [...combined, ...fallback.items];
  const total = nonFuzzyTotal + fallback.total;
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
  const whereClause = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause}`;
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
          if (!isPgSearchUnavailableError(error)) throw error;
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
      const aliases = await resolveModelAliases(
        db,
        rawQuery,
        normalizedQuery,
        true
      );
      const result = await searchWithPgSearch(
        db,
        normalizedQuery,
        aliases,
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
      if (!isPgSearchUnavailableError(error)) throw error;
      console.warn(
        "[search-galleries] pg_search query failed, falling back to pg_trgm/ILIKE:",
        error
      );
    }
  }

  const fallbackAliases = await resolveModelAliases(
    db,
    rawQuery,
    normalizedQuery,
    false
  );
  const fallbackResult = await searchWithTrgmFallback(
    db,
    normalizedQuery,
    fallbackAliases,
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
