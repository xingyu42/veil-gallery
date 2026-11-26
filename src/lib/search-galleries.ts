import type { DbClient, DbRow } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { withSearchCache } from "./search-cache";
import { readSyncState } from "./search-sync-helpers";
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
  includeMatchedCategories?: boolean;
  skipBrowseCount?: boolean;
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

interface ResolvedModelAlias {
  alias: string;
  remainingTokens: string[];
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
  return ` AND (category = $${params.length} OR BTRIM(category) = $${params.length})`;
}

/**
 * Determine whether the Neon gallery index has been populated (either returning
 * rows directly or having a completed baseline/incremental sync cursor).
 */
export async function isGalleryIndexReady(db: DbClient): Promise<boolean> {
  const cursor = await readSyncState<{
    lastFullSyncAt?: string;
    lastIncrementalSyncAt?: string;
    denseCount?: number;
    maxSyncedId?: number | null;
  }>(db, "galleries_cursor");
  if (!cursor) return false;
  return Boolean(
    cursor.lastFullSyncAt ||
      cursor.lastIncrementalSyncAt ||
      (typeof cursor.denseCount === "number" &&
        cursor.denseCount > 0 &&
        typeof cursor.maxSyncedId === "number" &&
        cursor.maxSyncedId > 0)
  );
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
    const normKey = tag.trim().normalize("NFKC").toLowerCase();
    params.push(normKey);
    const keyParam = `$${params.length}`;
    const explicitTagMatch = `(tags @> ARRAY[${rawParam}]::text[] OR EXISTS (SELECT 1 FROM unnest(tags) AS _t WHERE LOWER(NORMALIZE(BTRIM(_t), NFKC)) = ${keyParam}))`;
    const normTag = normalizeSearchText(tag);
    if (!normTag) {
      return explicitTagMatch;
    }
    if (usePgSearch) {
      params.push(normTag);
      const normParam = `$${params.length}`;
      return `(${explicitTagMatch} OR search_title ### ${normParam} OR category ### ${normParam})`;
    }
    const escapedNorm = escapeLikePattern(normTag);
    const titlePattern = NON_ASCII_RE.test(normTag)
      ? `%${escapedNorm}%`
      : `% ${escapedNorm} %`;
    params.push(titlePattern);
    const titleLikeParam = `$${params.length}`;
    const titleExpr = NON_ASCII_RE.test(normTag)
      ? "search_title"
      : "(' ' || search_title || ' ')";
    const categoryExpr = NON_ASCII_RE.test(normTag)
      ? NORMALIZED_CATEGORY_SQL
      : `(' ' || ${NORMALIZED_CATEGORY_SQL} || ' ')`;
    return `(${explicitTagMatch} OR ${titleExpr} ILIKE ${titleLikeParam} ESCAPE '\\' OR ${categoryExpr} ILIKE ${titleLikeParam} ESCAPE '\\')`;
  });
  return ` AND ${clauses.join(" AND ")}`;
}

async function queryPagedRows(
  db: DbClient,
  whereClause: string,
  whereParams: unknown[],
  orderBy: string,
  orderParams: unknown[],
  limit: number,
  offset: number
): Promise<{ items: GalleryListItem[]; total: number }> {
  const allParams = [...whereParams, ...orderParams, limit, offset];
  const limitParam = `$${whereParams.length + orderParams.length + 1}`;
  const offsetParam = `$${whereParams.length + orderParams.length + 2}`;
  const rows = await db.query(
    `SELECT ${SELECT_GALLERY_COLUMNS}, COUNT(*) OVER()::int AS total_count
     FROM galleries
     WHERE ${whereClause}
     ${orderBy}
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    allParams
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
      whereParams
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
  whereParams: unknown[],
  orderBy: string,
  orderParams: unknown[],
  needed: number,
  offset: number
): Promise<{ items: GalleryListItem[]; total: number }> {
  if (needed > 0) {
    return queryPagedRows(
      db,
      whereClause,
      whereParams,
      orderBy,
      orderParams,
      needed,
      offset
    );
  }
  const countRows = await db.query(
    `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${whereClause}`,
    whereParams
  );
  return {
    items: [],
    total: Number(countRows[0]?.total_count ?? 0),
  };
}

function computeRemainingTokens(
  queryTokens: readonly string[],
  matchedModelCn: string | null | undefined,
  matchedTokens: readonly string[] = []
): string[] {
  if (queryTokens.length <= 1) return [];
  if (matchedTokens.length > 0) {
    const matchedSet = new Set(
      matchedTokens.map((t) => normalizeSearchText(t)).filter(Boolean)
    );
    const unmatched = queryTokens.filter((token) => !matchedSet.has(token));
    if (unmatched.length < queryTokens.length) {
      return unmatched;
    }
  }
  const normCn = matchedModelCn ? normalizeSearchText(matchedModelCn) : "";
  if (normCn) {
    const unmatched = queryTokens.filter((token) => !normCn.includes(token));
    if (unmatched.length < queryTokens.length) {
      return unmatched;
    }
  }
  return [...queryTokens];
}

function collectNormalizedAliases(
  rows: DbRow[],
  normalizedQuery: string,
  queryTokens: readonly string[]
): ResolvedModelAlias[] {
  const seen = new Set<string>();
  const aliases: ResolvedModelAlias[] = [];

  for (const row of rows) {
    if (typeof row.model_name !== "string") continue;
    const normalized = normalizeSearchText(row.model_name);
    if (!normalized || normalized === normalizedQuery) continue;
    if (!LATIN_LETTER_RE.test(normalized)) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const sampleCn =
      typeof row.model_name_cn === "string"
        ? row.model_name_cn
        : typeof row.sample_cn === "string"
          ? row.sample_cn
          : null;
    const matchedTokens = Array.isArray(row.matched_tokens)
      ? row.matched_tokens.filter((t): t is string => typeof t === "string")
      : [];
    aliases.push({
      alias: normalized,
      remainingTokens: computeRemainingTokens(
        queryTokens,
        sampleCn,
        matchedTokens
      ),
    });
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
): Promise<ResolvedModelAlias[]> {
  if (!NON_LATIN_CHAR_RE.test(rawQuery) || !normalizedQuery) {
    return [];
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const cjkTokens = tokens.filter((t) => NON_LATIN_CHAR_RE.test(t));

  const baseFilter = `${DISPLAYABLE_GALLERY_SQL}
    AND model_name_cn IS NOT NULL AND BTRIM(model_name_cn) <> ''
    AND model_name IS NOT NULL AND BTRIM(model_name) <> ''`;

  if (usePgSearch) {
    const params: unknown[] = [normalizedQuery];
    const matchClauses = ["model_name_cn ### $1", "model_name_cn &&& $1"];
    let matchedTokensSelect = "ARRAY[]::text[] AS matched_tokens";
    if (tokens.length > 1 && cjkTokens.length > 0) {
      const matchedCases: string[] = [];
      for (const token of cjkTokens) {
        params.push(token);
        const ref = `$${params.length}`;
        matchClauses.push(`model_name_cn ### ${ref}`);
        matchedCases.push(
          `CASE WHEN BOOL_OR(model_name_cn ### ${ref}) THEN ${ref}::text ELSE NULL END`
        );
      }
      matchedTokensSelect = `ARRAY_REMOVE(ARRAY[${matchedCases.join(", ")}], NULL) AS matched_tokens`;
    }

    const rows = await db.query(
      `SELECT model_name,
              MIN(LOWER(BTRIM(model_name_cn))) AS sample_cn,
              ${matchedTokensSelect},
              COUNT(*)::int AS alias_count
       FROM galleries
       WHERE ${baseFilter}
         AND (${matchClauses.join(" OR ")})
       GROUP BY model_name
       ORDER BY alias_count DESC, model_name ASC
       LIMIT 20`,
      params
    );
    return collectNormalizedAliases(rows, normalizedQuery, tokens);
  }

  const trimmedRaw = rawQuery.trim();
  const params: unknown[] = [trimmedRaw, `%${escapeLikePattern(normalizedQuery)}%`];
  const matchClauses = [
    "LOWER(BTRIM(model_name_cn)) = LOWER($1)",
    "model_name_cn ILIKE $2 ESCAPE '\\'",
  ];
  let matchedTokensSelect = "ARRAY[]::text[] AS matched_tokens";
  let cjkArrayRef: string | null = null;
  if (tokens.length > 1 && cjkTokens.length > 0) {
    params.push(cjkTokens);
    cjkArrayRef = `$${params.length}`;
    const matchedCases: string[] = [];
    for (const token of cjkTokens) {
      params.push(token);
      const tokenRef = `$${params.length}`;
      params.push(`%${escapeLikePattern(token)}%`);
      const likeRef = `$${params.length}`;
      matchClauses.push(
        `LOWER(BTRIM(model_name_cn)) = LOWER(${tokenRef}::text)`,
        `model_name_cn ILIKE ${likeRef} ESCAPE '\\'`
      );
      matchedCases.push(
        `CASE WHEN BOOL_OR(LOWER(BTRIM(model_name_cn)) = LOWER(${tokenRef}::text) OR model_name_cn ILIKE ${likeRef} ESCAPE '\\') THEN ${tokenRef}::text ELSE NULL END`
      );
    }
    matchedTokensSelect = `ARRAY_REMOVE(ARRAY[${matchedCases.join(", ")}], NULL) AS matched_tokens`;
  }

  const orderRankExpr = cjkArrayRef
    ? `MAX(CASE WHEN LOWER(BTRIM(model_name_cn)) = LOWER($1) THEN 2 WHEN LOWER(BTRIM(model_name_cn)) = ANY(${cjkArrayRef}::text[]) THEN 1 ELSE 0 END) DESC`
    : "MAX(CASE WHEN LOWER(BTRIM(model_name_cn)) = LOWER($1) THEN 1 ELSE 0 END) DESC";

  const rows = await db.query(
    `SELECT model_name,
            MIN(LOWER(BTRIM(model_name_cn))) AS sample_cn,
            ${matchedTokensSelect},
            COUNT(*)::int AS alias_count
     FROM galleries
     WHERE ${baseFilter}
       AND (${matchClauses.join(" OR ")})
     GROUP BY model_name
     ORDER BY ${orderRankExpr},
              alias_count DESC,
              model_name ASC
     LIMIT 20`,
    params
  );
  return collectNormalizedAliases(rows, normalizedQuery, tokens);
}

const PG_CJK_RANGE =
  "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f\\uac00-\\ud7af";

function normalizedSqlText(colExpr: string): string {
  return `BTRIM(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(NORMALIZE(LOWER(COALESCE(${colExpr}, '')), NFKC), '([${PG_CJK_RANGE}])([a-z0-9])', '\\1 \\2', 'g'), '([a-z0-9])([${PG_CJK_RANGE}])', '\\1 \\2', 'g'), '([a-z])([0-9])', '\\1 \\2', 'g'), '([0-9])([a-z])', '\\1 \\2', 'g'), '[^[:alnum:]]+', ' ', 'g'))`;
}

const NORMALIZED_CATEGORY_SQL = normalizedSqlText("category");
const NORMALIZED_MODEL_NAME_SQL = normalizedSqlText("model_name");
const NORMALIZED_MODEL_NAME_CN_SQL = normalizedSqlText("model_name_cn");
const NORMALIZED_SERIES_NUMBER_SQL = normalizedSqlText("series_number");

function splitNumericTokens(tokens: readonly string[]): {
  numericTokens: string[];
  textTokens: string[];
} {
  const numericTokens: string[] = [];
  const textTokens: string[] = [];
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      numericTokens.push(token);
    } else {
      textTokens.push(token);
    }
  }
  return { numericTokens, textTokens };
}

function appendPgSearchFuzzyNumericGuards(
  numericTokens: readonly string[],
  params: unknown[]
): string {
  if (numericTokens.length === 0) return "";
  return numericTokens
    .map((num) => {
      params.push(num);
      const ref = `$${params.length}`;
      return ` AND (search_title &&& ${ref} OR search_tags &&& ${ref} OR series_number &&& ${ref})`;
    })
    .join("");
}

function appendTrgmFuzzyNumericGuards(
  numericTokens: readonly string[],
  params: unknown[]
): string {
  if (numericTokens.length === 0) return "";
  return numericTokens
    .map((num) => {
      params.push(`% ${escapeLikePattern(num)} %`);
      const ref = `$${params.length}`;
      return ` AND ((' ' || search_title || ' ') ILIKE ${ref} ESCAPE '\\' OR (' ' || search_tags || ' ') ILIKE ${ref} ESCAPE '\\' OR (series_number IS NOT NULL AND (' ' || ${NORMALIZED_SERIES_NUMBER_SQL} || ' ') ILIKE ${ref} ESCAPE '\\'))`;
    })
    .join("");
}

function buildPgSearchDirectMatch(
  tokens: readonly string[],
  params: unknown[],
  queryParamRef = "$1"
): string {
  const singleField = `(
    model_name_cn ### ${queryParamRef}::pdb.boost(10)
    OR model_name_cn &&& ${queryParamRef}::pdb.boost(6)
    OR model_name ### ${queryParamRef}::pdb.boost(9)
    OR model_name &&& ${queryParamRef}::pdb.boost(5.5)
    OR series_number ### ${queryParamRef}::pdb.boost(4.5)
    OR series_number &&& ${queryParamRef}::pdb.boost(2.5)
    OR search_title ### ${queryParamRef}::pdb.boost(4)
    OR search_title &&& ${queryParamRef}::pdb.boost(2)
    OR search_tags ### ${queryParamRef}::pdb.boost(1.5)
    OR search_tags &&& ${queryParamRef}::pdb.boost(1)
    OR category ### ${queryParamRef}::pdb.boost(0.8)
    OR category &&& ${queryParamRef}::pdb.boost(0.4)
  )`;

  if (tokens.length <= 1) {
    return singleField;
  }

  const crossFieldAnd = tokens
    .map((token) => {
      params.push(token);
      const tRef = `$${params.length}`;
      return `(search_title &&& ${tRef}::pdb.boost(0.8) OR series_number &&& ${tRef}::pdb.boost(1) OR search_tags &&& ${tRef}::pdb.boost(0.6) OR model_name &&& ${tRef}::pdb.boost(1) OR model_name_cn &&& ${tRef}::pdb.boost(1) OR category &&& ${tRef}::pdb.boost(0.4))`;
    })
    .join(" AND ");

  return `(${singleField} OR (${crossFieldAnd}))`;
}

function buildPgSearchAliasMatch(
  aliases: readonly ResolvedModelAlias[],
  params: unknown[]
): string {
  const perAlias = aliases.map(({ alias, remainingTokens }) => {
    params.push(alias);
    const ref = `$${params.length}`;
    const aliasCore = `(
      model_name ### ${ref}::pdb.boost(0.3)
      OR model_name &&& ${ref}::pdb.boost(0.2)
      OR search_title ### ${ref}::pdb.boost(0.15)
      OR search_title &&& ${ref}::pdb.boost(0.1)
      OR search_tags ### ${ref}::pdb.boost(0.08)
      OR category ### ${ref}::pdb.boost(0.05)
    )`;

    if (remainingTokens.length === 0) return aliasCore;

    const remClauses = remainingTokens.map((token) => {
      params.push(token);
      const remRef = `$${params.length}`;
      return `(
        search_title &&& ${remRef}::pdb.boost(0.1)
        OR series_number &&& ${remRef}::pdb.boost(0.1)
        OR search_tags &&& ${remRef}::pdb.boost(0.08)
        OR model_name &&& ${remRef}::pdb.boost(0.05)
        OR model_name_cn &&& ${remRef}::pdb.boost(0.05)
        OR category &&& ${remRef}::pdb.boost(0.05)
      )`;
    });

    return `(${aliasCore} AND ${remClauses.join(" AND ")})`;
  });

  return `(${perAlias.join(" OR ")})`;
}

async function searchWithPgSearch(
  db: DbClient,
  normalizedQuery: string,
  aliases: ResolvedModelAlias[],
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const { numericTokens, textTokens } = splitNumericTokens(tokens);

  // Non-relevance sorts (latest / images): combine direct + alias in primary,
  // and on low hits re-query unified (direct | alias | fuzzy) sorted globally.
  if (sort !== "relevance") {
    const primaryParams: unknown[] = [normalizedQuery];
    const directMatch = buildPgSearchDirectMatch(tokens, primaryParams, "$1");
    const primaryCombined =
      aliases.length > 0
        ? `(${directMatch} OR ${buildPgSearchAliasMatch(aliases, primaryParams)})`
        : directMatch;
    const primaryCategoryClause = appendCategoryFilter(category, primaryParams);
    const primaryTagClause = appendHybridTagFilters(tags, primaryParams, true);

    const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${primaryCategoryClause}${primaryTagClause} AND ${primaryCombined}`;
    const explicitOrder = buildOrderBy(sort, "");
    const primary = await queryPagedRows(
      db,
      primaryWhere,
      primaryParams,
      explicitOrder,
      [],
      limit,
      offset
    );

    if (primary.total >= LOW_HIT_THRESHOLD || textTokens.length === 0) {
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

    const fuzzyQuery = textTokens.join(" ");
    const unifiedParams: unknown[] = [normalizedQuery, fuzzyQuery];
    const fuzzyRef = "$2";
    let fuzzyLikeRef = "";
    if (hasPgTrgm) {
      unifiedParams.push(`%${escapeLikePattern(fuzzyQuery)}%`);
      fuzzyLikeRef = `$${unifiedParams.length}`;
    }
    const unifiedDirectMatch = buildPgSearchDirectMatch(tokens, unifiedParams, "$1");
    const numGuards = appendPgSearchFuzzyNumericGuards(numericTokens, unifiedParams);
    const fuzzyClause = hasPgTrgm
      ? `((
          search_title ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR model_name_cn ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR model_name ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR search_tags ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR search_title % ${fuzzyRef}
          OR search_title ILIKE ${fuzzyLikeRef} ESCAPE '\\'
        )${numGuards})`
      : `((
          search_title ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR model_name_cn ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR model_name ||| ${fuzzyRef}::pdb.fuzzy(1)
          OR search_tags ||| ${fuzzyRef}::pdb.fuzzy(1)
        )${numGuards})`;

    const unifiedCombined =
      aliases.length > 0
        ? `(${unifiedDirectMatch} OR ${buildPgSearchAliasMatch(aliases, unifiedParams)})`
        : unifiedDirectMatch;
    const unifiedCategoryClause = appendCategoryFilter(category, unifiedParams);
    const unifiedTagClause = appendHybridTagFilters(tags, unifiedParams, true);
    const unifiedWhere = `${DISPLAYABLE_GALLERY_SQL}${unifiedCategoryClause}${unifiedTagClause} AND (${unifiedCombined} OR ${fuzzyClause})`;

    const unified = await queryPagedRows(
      db,
      unifiedWhere,
      unifiedParams,
      explicitOrder,
      [],
      limit,
      offset
    );
    const nextOffset = offset + unified.items.length;
    return {
      items: unified.items,
      total: unified.total,
      limit,
      offset,
      has_next: nextOffset < unified.total,
      next_offset: nextOffset,
      sort,
      q: normalizedQuery,
      category,
      tags,
    };
  }

  // Relevance sort: Tier 1 = direct query match
  const primaryParams: unknown[] = [normalizedQuery];
  const primaryDirectMatch = buildPgSearchDirectMatch(tokens, primaryParams, "$1");
  const primaryCategoryClause = appendCategoryFilter(category, primaryParams);
  const primaryTagClause = appendHybridTagFilters(tags, primaryParams, true);

  const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${primaryCategoryClause}${primaryTagClause} AND ${primaryDirectMatch}`;
  const primaryOrder = buildOrderBy(sort, "pdb.score(id) DESC");
  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryParams,
    primaryOrder,
    [],
    limit,
    offset
  );

  let combined = [...primary.items];
  let nonFuzzyTotal = primary.total;

  // Tier 2 (relevance): low-weight alias-only supplemental recall strictly after Tier 1
  if (aliases.length > 0) {
    const aliasParams: unknown[] = [normalizedQuery];
    const aliasDirectMatch = buildPgSearchDirectMatch(tokens, aliasParams, "$1");
    const aliasMatch = buildPgSearchAliasMatch(aliases, aliasParams);
    const aliasCategoryClause = appendCategoryFilter(category, aliasParams);
    const aliasTagClause = appendHybridTagFilters(tags, aliasParams, true);
    const aliasWhere = `${DISPLAYABLE_GALLERY_SQL}${aliasCategoryClause}${aliasTagClause} AND NOT (${aliasDirectMatch}) AND ${aliasMatch}`;
    const aliasOrder = buildOrderBy(sort, "pdb.score(id) DESC");

    const aliasTier = await queryRemainingTier(
      db,
      aliasWhere,
      aliasParams,
      aliasOrder,
      [],
      Math.max(0, limit - combined.length),
      Math.max(0, offset - nonFuzzyTotal)
    );
    combined = [...combined, ...aliasTier.items];
    nonFuzzyTotal += aliasTier.total;
  }

  if (nonFuzzyTotal >= LOW_HIT_THRESHOLD || textTokens.length === 0) {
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

  const fuzzyQuery = textTokens.join(" ");
  const fallbackParams: unknown[] = [normalizedQuery, fuzzyQuery];
  const fuzzyRef = "$2";
  let fuzzyLikeRef = "";
  if (hasPgTrgm) {
    fallbackParams.push(`%${escapeLikePattern(fuzzyQuery)}%`);
    fuzzyLikeRef = `$${fallbackParams.length}`;
  }
  const fallbackDirectMatch = buildPgSearchDirectMatch(tokens, fallbackParams, "$1");
  let excludeClause = `NOT (${fallbackDirectMatch})`;
  if (aliases.length > 0) {
    const aliasMatch = buildPgSearchAliasMatch(aliases, fallbackParams);
    excludeClause = `NOT (${fallbackDirectMatch} OR ${aliasMatch})`;
  }
  const fallbackNumGuards = appendPgSearchFuzzyNumericGuards(
    numericTokens,
    fallbackParams
  );
  const fuzzyClause = hasPgTrgm
    ? `((
        search_title ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR model_name_cn ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR model_name ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR search_tags ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR search_title % ${fuzzyRef}
        OR search_title ILIKE ${fuzzyLikeRef} ESCAPE '\\'
      )${fallbackNumGuards})`
    : `((
        search_title ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR model_name_cn ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR model_name ||| ${fuzzyRef}::pdb.fuzzy(1)
        OR search_tags ||| ${fuzzyRef}::pdb.fuzzy(1)
      )${fallbackNumGuards})`;
  const fallbackCategoryClause = appendCategoryFilter(category, fallbackParams);
  const fallbackTagClause = appendHybridTagFilters(tags, fallbackParams, true);
  const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${fallbackCategoryClause}${fallbackTagClause} AND ${excludeClause} AND ${fuzzyClause}`;
  const fallbackRelevance = hasPgTrgm
    ? `(CASE WHEN search_title ILIKE ${fuzzyLikeRef} ESCAPE '\\' THEN 1 ELSE 0 END) DESC, COALESCE(similarity(search_title, ${fuzzyRef}), 0) DESC, pdb.score(id) DESC`
    : "pdb.score(id) DESC";
  const fallbackOrder = buildOrderBy(sort, fallbackRelevance);

  const fallback = await queryRemainingTier(
    db,
    fallbackWhere,
    fallbackParams,
    fallbackOrder,
    [],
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

function buildIndexedColumnTokenMatch(paramRef: string): string {
  return `(search_title ILIKE ${paramRef} ESCAPE '\\' OR search_tags ILIKE ${paramRef} ESCAPE '\\' OR (series_number IS NOT NULL AND series_number ILIKE ${paramRef} ESCAPE '\\') OR (model_name IS NOT NULL AND model_name ILIKE ${paramRef} ESCAPE '\\') OR (model_name_cn IS NOT NULL AND model_name_cn ILIKE ${paramRef} ESCAPE '\\') OR (category IS NOT NULL AND category ILIKE ${paramRef} ESCAPE '\\'))`;
}

function buildIndexedNumericWordMatch(paramRef: string): string {
  return `((' ' || search_title || ' ') ILIKE ${paramRef} ESCAPE '\\' OR (' ' || search_tags || ' ') ILIKE ${paramRef} ESCAPE '\\' OR (series_number IS NOT NULL AND (' ' || ${NORMALIZED_SERIES_NUMBER_SQL} || ' ') ILIKE ${paramRef} ESCAPE '\\') OR (model_name IS NOT NULL AND (' ' || ${NORMALIZED_MODEL_NAME_SQL} || ' ') ILIKE ${paramRef} ESCAPE '\\') OR (model_name_cn IS NOT NULL AND (' ' || ${NORMALIZED_MODEL_NAME_CN_SQL} || ' ') ILIKE ${paramRef} ESCAPE '\\') OR (category IS NOT NULL AND (' ' || ${NORMALIZED_CATEGORY_SQL} || ' ') ILIKE ${paramRef} ESCAPE '\\'))`;
}

function buildTrgmDirectWhere(
  tokens: readonly string[],
  params: unknown[]
): string {
  const tokenClauses = tokens.map((token) => {
    if (/^\d+$/.test(token)) {
      params.push(`% ${escapeLikePattern(token)} %`);
      return buildIndexedNumericWordMatch(`$${params.length}`);
    }
    params.push(`%${escapeLikePattern(token)}%`);
    return buildIndexedColumnTokenMatch(`$${params.length}`);
  });
  return tokenClauses.join(" AND ");
}

function buildTrgmPrimaryRelevance(
  normalizedQuery: string,
  tokens: readonly string[],
  hasPgTrgm: boolean,
  orderStartIndex: number
): { orderExpr: string; orderParams: unknown[] } {
  const orderParams: unknown[] = [`%${escapeLikePattern(normalizedQuery)}%`];
  const phraseRef = `$${orderStartIndex}`;

  const tokenRefs = tokens.map((token) => {
    orderParams.push(`%${escapeLikePattern(token)}%`);
    return `$${orderStartIndex + orderParams.length - 1}`;
  });
  const joinAnd = (expr: string) =>
    tokenRefs
      .map((ref) => `${expr} ILIKE ${ref} ESCAPE '\\'`)
      .join(" AND ");

  const tierScore = `(CASE
    WHEN COALESCE(model_name_cn, '') ILIKE ${phraseRef} ESCAPE '\\' OR COALESCE(model_name, '') ILIKE ${phraseRef} ESCAPE '\\' THEN 10
    WHEN (${joinAnd("COALESCE(model_name_cn, '')")}) OR (${joinAnd("COALESCE(model_name, '')")}) THEN 6
    WHEN search_title ILIKE ${phraseRef} ESCAPE '\\' THEN 4
    WHEN (${joinAnd("search_title")}) THEN 2
    WHEN search_tags ILIKE ${phraseRef} ESCAPE '\\' OR (${joinAnd("search_tags")}) THEN 1.5
    WHEN COALESCE(category, '') ILIKE ${phraseRef} ESCAPE '\\' THEN 0.8
    ELSE 0
  END) DESC`;

  if (!hasPgTrgm) {
    return { orderExpr: tierScore, orderParams };
  }

  orderParams.push(normalizedQuery);
  const simRef = `$${orderStartIndex + orderParams.length - 1}`;
  return {
    orderExpr: `${tierScore}, COALESCE(similarity(search_title, ${simRef}), 0) DESC`,
    orderParams,
  };
}

function buildTrgmAliasClauses(
  aliases: readonly ResolvedModelAlias[],
  whereParams: unknown[],
  buildOrderRelevance = false,
  orderStartIndex = 0
): { aliasMatch: string; aliasRelevance: string; orderParams: unknown[] } {
  const perAliasClauses: string[] = [];

  for (const { alias, remainingTokens } of aliases) {
    whereParams.push(`% ${escapeLikePattern(alias)} %`);
    const phraseRef = `$${whereParams.length}`;
    const phraseMatch = `((' ' || search_title || ' ') ILIKE ${phraseRef} ESCAPE '\\' OR (' ' || search_tags || ' ') ILIKE ${phraseRef} ESCAPE '\\' OR (model_name IS NOT NULL AND (' ' || ${NORMALIZED_MODEL_NAME_SQL} || ' ') ILIKE ${phraseRef} ESCAPE '\\') OR (category IS NOT NULL AND (' ' || ${NORMALIZED_CATEGORY_SQL} || ' ') ILIKE ${phraseRef} ESCAPE '\\'))`;
    if (remainingTokens.length === 0) {
      perAliasClauses.push(phraseMatch);
    } else {
      const remainingMatch = buildTrgmDirectWhere(remainingTokens, whereParams);
      perAliasClauses.push(`(${phraseMatch} AND (${remainingMatch}))`);
    }
  }

  const aliasMatch = `(${perAliasClauses.join(" OR ")})`;

  if (!buildOrderRelevance) {
    return { aliasMatch, aliasRelevance: "", orderParams: [] };
  }

  const orderParams: unknown[] = [];
  const aliasPhraseRefs = aliases.map(({ alias }) => {
    orderParams.push(`%${escapeLikePattern(alias)}%`);
    return `$${orderStartIndex + orderParams.length - 1}`;
  });
  const anyPhrase = (expr: string) =>
    aliasPhraseRefs
      .map((ref) => `${expr} ILIKE ${ref} ESCAPE '\\'`)
      .join(" OR ");

  const aliasRelevance = `(CASE
    WHEN ${anyPhrase("COALESCE(model_name, '')")} THEN 0.3
    WHEN ${anyPhrase("search_title")} THEN 0.15
    WHEN ${anyPhrase("search_tags")} THEN 0.08
    WHEN ${anyPhrase("COALESCE(category, '')")} THEN 0.05
    ELSE 0.02
  END) DESC`;

  return { aliasMatch, aliasRelevance, orderParams };
}

async function searchWithTrgmFallback(
  db: DbClient,
  normalizedQuery: string,
  aliases: ResolvedModelAlias[],
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  hasPgTrgm: boolean
): Promise<SearchGalleriesResult> {
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const { numericTokens, textTokens } = splitNumericTokens(tokens);

  if (sort !== "relevance") {
    const primaryParams: unknown[] = [];
    const directMatch = buildTrgmDirectWhere(tokens, primaryParams);
    const primaryCombined =
      aliases.length > 0
        ? `((${directMatch}) OR (${buildTrgmAliasClauses(aliases, primaryParams, false).aliasMatch}))`
        : `(${directMatch})`;
    const categoryClause = appendCategoryFilter(category, primaryParams);
    const tagClause = appendHybridTagFilters(tags, primaryParams, false);

    const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause} AND ${primaryCombined}`;
    const explicitOrder = buildOrderBy(sort, "");
    const primary = await queryPagedRows(
      db,
      primaryWhere,
      primaryParams,
      explicitOrder,
      [],
      limit,
      offset
    );

    if (
      primary.total >= LOW_HIT_THRESHOLD ||
      !hasPgTrgm ||
      textTokens.length === 0
    ) {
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

    const fuzzyQuery = textTokens.join(" ");
    const unifiedParams: unknown[] = [fuzzyQuery];
    const unifiedDirect = buildTrgmDirectWhere(tokens, unifiedParams);
    const unifiedCombined =
      aliases.length > 0
        ? `((${unifiedDirect}) OR (${buildTrgmAliasClauses(aliases, unifiedParams, false).aliasMatch}))`
        : `(${unifiedDirect})`;
    const unifiedCategory = appendCategoryFilter(category, unifiedParams);
    const unifiedTag = appendHybridTagFilters(tags, unifiedParams, false);
    const unifiedNumGuards = appendTrgmFuzzyNumericGuards(
      numericTokens,
      unifiedParams
    );
    const unifiedWhere = `${DISPLAYABLE_GALLERY_SQL}${unifiedCategory}${unifiedTag} AND (${unifiedCombined} OR ((search_title % $1 OR word_similarity($1, search_title) > 0.25)${unifiedNumGuards}))`;

    const unified = await queryPagedRows(
      db,
      unifiedWhere,
      unifiedParams,
      explicitOrder,
      [],
      limit,
      offset
    );
    const nextOffset = offset + unified.items.length;
    return {
      items: unified.items,
      total: unified.total,
      limit,
      offset,
      has_next: nextOffset < unified.total,
      next_offset: nextOffset,
      sort,
      q: normalizedQuery,
      category,
      tags,
    };
  }

  // Relevance sort: Tier 1 (direct match)
  const primaryParams: unknown[] = [];
  const primaryDirect = buildTrgmDirectWhere(tokens, primaryParams);
  const categoryClause = appendCategoryFilter(category, primaryParams);
  const tagClause = appendHybridTagFilters(tags, primaryParams, false);
  const primaryWhere = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause} AND (${primaryDirect})`;
  const primaryRel = buildTrgmPrimaryRelevance(
    normalizedQuery,
    tokens,
    hasPgTrgm,
    primaryParams.length + 1
  );
  const primaryOrder = buildOrderBy(sort, primaryRel.orderExpr);

  const primary = await queryPagedRows(
    db,
    primaryWhere,
    primaryParams,
    primaryOrder,
    primaryRel.orderParams,
    limit,
    offset
  );

  let combined = [...primary.items];
  let nonFuzzyTotal = primary.total;

  // Tier 2 (relevance): alias-only supplemental recall strictly after Tier 1
  if (aliases.length > 0) {
    const aliasParams: unknown[] = [];
    const aliasDirect = buildTrgmDirectWhere(tokens, aliasParams);
    const aliasResult = buildTrgmAliasClauses(
      aliases,
      aliasParams,
      true,
      0 // compute after category/tag params
    );
    const aliasCategory = appendCategoryFilter(category, aliasParams);
    const aliasTag = appendHybridTagFilters(tags, aliasParams, false);
    const aliasOrderInfo = buildTrgmAliasClauses(
      aliases,
      [],
      true,
      aliasParams.length + 1
    );
    const aliasOrderParams = [...aliasOrderInfo.orderParams];
    let aliasOrderExpr = aliasOrderInfo.aliasRelevance;
    if (hasPgTrgm) {
      aliasOrderParams.push(normalizedQuery);
      const simRef = `$${aliasParams.length + aliasOrderParams.length}`;
      aliasOrderExpr = `${aliasOrderExpr}, COALESCE(similarity(search_title, ${simRef}), 0) DESC`;
    }

    const aliasWhere = `${DISPLAYABLE_GALLERY_SQL}${aliasCategory}${aliasTag} AND NOT (${aliasDirect}) AND ${aliasResult.aliasMatch}`;
    const aliasTier = await queryRemainingTier(
      db,
      aliasWhere,
      aliasParams,
      buildOrderBy(sort, aliasOrderExpr),
      aliasOrderParams,
      Math.max(0, limit - combined.length),
      Math.max(0, offset - nonFuzzyTotal)
    );
    combined = [...combined, ...aliasTier.items];
    nonFuzzyTotal += aliasTier.total;
  }

  if (
    nonFuzzyTotal >= LOW_HIT_THRESHOLD ||
    !hasPgTrgm ||
    textTokens.length === 0
  ) {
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

  // Tier 3 (relevance): pg_trgm similarity fuzzy fallback
  const fuzzyQuery = textTokens.join(" ");
  const fallbackParams: unknown[] = [fuzzyQuery];
  const fallbackDirect = buildTrgmDirectWhere(tokens, fallbackParams);
  let excludeClause = `NOT (${fallbackDirect})`;
  if (aliases.length > 0) {
    const { aliasMatch } = buildTrgmAliasClauses(
      aliases,
      fallbackParams,
      false
    );
    excludeClause = `NOT ((${fallbackDirect}) OR ${aliasMatch})`;
  }
  const fallbackCategory = appendCategoryFilter(category, fallbackParams);
  const fallbackTag = appendHybridTagFilters(tags, fallbackParams, false);
  const fallbackNumGuards = appendTrgmFuzzyNumericGuards(
    numericTokens,
    fallbackParams
  );
  const fallbackWhere = `${DISPLAYABLE_GALLERY_SQL}${fallbackCategory}${fallbackTag} AND ${excludeClause} AND ((search_title % $1 OR word_similarity($1, search_title) > 0.25)${fallbackNumGuards})`;
  const fallbackOrder = buildOrderBy(
    sort,
    "GREATEST(similarity(search_title, $1), word_similarity($1, search_title)) DESC"
  );

  const fallback = await queryRemainingTier(
    db,
    fallbackWhere,
    fallbackParams,
    fallbackOrder,
    [],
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

export async function getCachedBrowseGalleriesTotal(
  db: DbClient,
  category: string | null
): Promise<number> {
  const normalizedCategory = category?.trim() || null;
  return withSearchCache(
    ["galleries", "browse-total", normalizedCategory ?? ""],
    300,
    async () => {
      const params: unknown[] = [];
      const categoryClause = appendCategoryFilter(normalizedCategory, params);
      const whereClause = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}`;
      const countRows = await db.query(
        `SELECT COUNT(*)::int AS total_count FROM galleries WHERE ${whereClause}`,
        params
      );
      return Number(countRows[0]?.total_count ?? 0);
    }
  );
}

export function resolveBrowseDisplayTotal(
  pageTotal: number,
  cachedTotal: number,
  offset: number,
  itemCount: number,
  hasNext: boolean
): number {
  if (pageTotal >= 0) return pageTotal;
  if (itemCount === 0) return cachedTotal;
  return Math.max(cachedTotal, offset + itemCount + (hasNext ? 1 : 0));
}

/**
 * Load gallery search results via Next.js Data Cache, keeping queryless tagless
 * browse total counts in a parallel top-level cache entry (never nested `unstable_cache`).
 */
export async function loadCachedGallerySearch(
  db: DbClient,
  cacheScope: string,
  params: SearchGalleriesParams & { cacheExtra?: string[] }
): Promise<SearchGalleriesResult> {
  const trimmedQ = params.q?.trim() ?? "";
  const category = params.category?.trim() || null;
  const tags = dedupeTags(params.tags ?? []);
  const sort: SearchSort = params.sort ?? "relevance";
  const limit = Math.min(48, Math.max(1, Math.floor(params.limit ?? 12)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const extra = params.cacheExtra ?? [];

  if (!trimmedQ && tags.length === 0) {
    const pagePromise = withSearchCache(
      [
        cacheScope,
        "browse-v2",
        "",
        category ?? "",
        "",
        sort,
        String(limit),
        String(offset),
        ...extra,
      ],
      300,
      () =>
        searchGalleries(db, {
          ...params,
          q: "",
          category: category ?? undefined,
          tags: [],
          skipBrowseCount: true,
        })
    );
    const totalPromise = getCachedBrowseGalleriesTotal(db, category);
    const [page, cachedTotal] = await Promise.all([pagePromise, totalPromise]);
    const nextOffset = offset + page.items.length;
    const total = resolveBrowseDisplayTotal(
      page.total,
      cachedTotal,
      offset,
      page.items.length,
      page.has_next
    );
    return {
      ...page,
      total,
      has_next: page.has_next,
      next_offset: nextOffset,
    };
  }

  return withSearchCache(
    [
      cacheScope,
      trimmedQ,
      category ?? "",
      tags.join("\u0000"),
      sort,
      String(limit),
      String(offset),
      ...extra,
    ],
    300,
    () => searchGalleries(db, params)
  );
}

async function browseWithoutQuery(
  db: DbClient,
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  usePgSearch: boolean,
  skipBrowseCount = false
): Promise<{ items: GalleryListItem[]; total: number; hasNext?: boolean }> {
  const queryParams: unknown[] = [];
  const categoryClause = appendCategoryFilter(category, queryParams);
  const tagClause = appendHybridTagFilters(tags, queryParams, usePgSearch);
  const whereClause = `${DISPLAYABLE_GALLERY_SQL}${categoryClause}${tagClause}`;
  const orderBy = buildOrderBy(sort, "");

  if (tags.length === 0) {
    const allParams = [...queryParams, limit + 1, offset];
    const limitParam = `$${queryParams.length + 1}`;
    const offsetParam = `$${queryParams.length + 2}`;
    const rows = await db.query(
      `SELECT ${SELECT_GALLERY_COLUMNS}
       FROM galleries
       WHERE ${whereClause}
       ${orderBy}
       LIMIT ${limitParam} OFFSET ${offsetParam}`,
      allParams
    );
    const hasNext = rows.length > limit;
    const items = (hasNext ? rows.slice(0, limit) : rows).map(
      mapRowToGalleryListItem
    );
    const total =
      !hasNext && items.length === 0 && offset === 0
        ? 0
        : !hasNext && items.length > 0
          ? offset + items.length
          : skipBrowseCount
            ? -1
            : resolveBrowseDisplayTotal(
                -1,
                await getCachedBrowseGalleriesTotal(db, category),
                offset,
                items.length,
                hasNext
              );
    return { items, total, hasNext };
  }

  return queryPagedRows(db, whereClause, queryParams, orderBy, [], limit, offset);
}

/**
 * Search Displayable Galleries in Neon Postgres using ParadeDB `pg_search`
 * (phrase + AND primary recall with fuzzy/pg_trgm low-hit fallback) and
 * automatic `pg_trgm`/ILIKE fallback when `pg_search` is unavailable.
 * Supports optional `category` filtering, multi-value Hybrid Tag Filter (`tags`),
 * automatic Model Alias Expansion, and `matched_categories` (max 6) when `q` is non-empty.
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
    let page: { items: GalleryListItem[]; total: number; hasNext?: boolean };
    if (tags.length === 0) {
      page = await browseWithoutQuery(
        db,
        category,
        tags,
        sort,
        limit,
        offset,
        false,
        Boolean(params.skipBrowseCount)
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
            sanitizeDbErrorMessage(error)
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
    const hasNext =
      page.hasNext !== undefined
        ? page.hasNext
        : page.items.length > 0 && page.total >= 0 && nextOffset < page.total;
    return {
      items: page.items,
      total: page.total,
      limit,
      offset,
      has_next: hasNext,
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

  const includeMatchedCategories = params.includeMatchedCategories !== false;
  const [caps, matchedCategories] = await Promise.all([
    getSearchCapabilities(db),
    includeMatchedCategories
      ? matchSearchCategories(db, rawQuery, MAX_MATCHED_CATEGORIES)
      : Promise.resolve([]),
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
        sanitizeDbErrorMessage(error)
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
