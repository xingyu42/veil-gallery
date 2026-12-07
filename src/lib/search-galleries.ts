import { parsePositiveIntId } from "./account-types";
import type { DbClient, DbRow } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { checkGalleryVisibility, filterHiddenGalleryItems } from "./gallery-hidden";
import { withSearchCache } from "./search-cache";
import {
  MAX_MATCHED_CATEGORIES,
  matchSearchCategories,
} from "./search-categories";
import {
  dedupeTags,
  normalizeSearchQuery,
  normalizeSearchText,
  normalizeSqlIdentityText,
} from "./search-normalize";
import { getSearchCapabilities } from "./search-schema";
import {
  DISPLAYABLE_GALLERY_SQL,
  escapeLikePattern,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_TAGS,
  MAX_SEARCH_TOKENS,
} from "./search-sql";
import { readSyncState } from "./search-sync-helpers";
import { searchMatchedTags } from "./search-tags";
import type { CategoryItem, GalleryListItem, Paginated } from "./types";

export const SEARCH_UNAVAILABLE = "SEARCH_UNAVAILABLE";
export const SEARCH_UNAVAILABLE_MESSAGE = "搜索服务暂不可用，请稍后再试";

export function normalizeSearchInput(query = "", tags: readonly string[] = []) {
  const trimmed = query.trim();
  const bounded = trimmed.slice(0, MAX_SEARCH_QUERY_LENGTH).trimEnd();
  const normalized = normalizeSearchQuery(bounded);
  const normalizedQuery = normalized
    .slice(0, MAX_SEARCH_QUERY_LENGTH)
    .trimEnd()
    .split(" ")
    .slice(0, MAX_SEARCH_TOKENS)
    .join(" ");
  const uniqueTags = dedupeTags(tags);
  return {
    q: normalizedQuery === normalized ? bounded : normalizedQuery,
    normalizedQuery,
    tags: uniqueTags.slice(0, MAX_SEARCH_TAGS),
    queryTooLong: trimmed.length > MAX_SEARCH_QUERY_LENGTH,
    tooManyTags: uniqueTags.length > MAX_SEARCH_TAGS,
  };
}

const LOW_HIT_THRESHOLD = 5;
const MAX_MODEL_ALIASES = 5;
const NON_LATIN_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const NON_ASCII_RE = /[^\x00-\x7F]/;
const LATIN_LETTER_RE = /[a-z]/i;

export const SELECT_GALLERY_COLUMNS = `
  id, title, series_number, category,
  image_count, uploaded_images, status, updated_at,
  cover_image_id, cover_width, cover_height, cover_orientation, cover_file_name
`;

const PG_CJK_RANGE =
  "\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff66-\\uff9f\\uac00-\\ud7af";

function normalizedSqlText(colExpr: string): string {
  return `BTRIM(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(NORMALIZE(LOWER(COALESCE(${colExpr}, '')), NFKC), '([${PG_CJK_RANGE}])([a-z0-9])', '\\1 \\2', 'g'), '([a-z0-9])([${PG_CJK_RANGE}])', '\\1 \\2', 'g'), '([a-z])([0-9])', '\\1 \\2', 'g'), '([0-9])([a-z])', '\\1 \\2', 'g'), '[^[:alnum:]]+', ' ', 'g'))`;
}

const NORMALIZED_CATEGORY_SQL = normalizedSqlText("category");
export const NORMALIZED_MODEL_NAME_SQL = normalizedSqlText("model_name");
export const NORMALIZED_MODEL_NAME_CN_SQL = normalizedSqlText("model_name_cn");
const NORMALIZED_SERIES_NUMBER_SQL = normalizedSqlText("series_number");

export type SearchSort = "relevance" | "latest" | "images";

export interface SearchGalleriesParams {
  q?: string;
  category?: string;
  tags?: string[];
  sort?: SearchSort;
  limit?: number;
  offset?: number;
  maxOffset?: number;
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
  exact_gallery?: GalleryListItem;
}

export interface ResolvedModelAlias {
  alias: string;
  remainingTokens: string[];
}

export function mapRowToGalleryListItem(row: DbRow): GalleryListItem {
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

export async function findExactDisplayableGalleryById(
  db: DbClient,
  galleryId: number
): Promise<GalleryListItem | null> {
  const validId = parsePositiveIntId(galleryId);
  if (validId === null) return null;
  const rows = await db.query(
    `SELECT ${SELECT_GALLERY_COLUMNS}
     FROM galleries
     WHERE id = $1 AND ${DISPLAYABLE_GALLERY_SQL}
     LIMIT 1`,
    [validId]
  );
  const row = rows[0];
  return row ? mapRowToGalleryListItem(row) : null;
}

const EXACT_GALLERY_TIMEOUT_MS = 2500;

export async function loadCachedExactGalleryByQuery(
  db: DbClient,
  rawQuery: string
): Promise<GalleryListItem | null> {
  const exactGalleryId = parsePositiveIntId(rawQuery.trim());
  if (exactGalleryId === null) return null;

  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const lookupPromise = withSearchCache(
      ["exact-gallery", String(exactGalleryId)],
      300,
      () => findExactDisplayableGalleryById(db, exactGalleryId)
    );
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void lookupPromise.catch(() => {});
        reject(new Error("exact_gallery lookup timeout"));
      }, EXACT_GALLERY_TIMEOUT_MS);
    });
    return await Promise.race([lookupPromise, timeoutPromise]);
  } catch (error) {
    console.warn(
      "[search-galleries] Optional exact_gallery lookup degraded:",
      sanitizeDbErrorMessage(error)
    );
    return null;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export async function resolveExactGalleryWithVisibility(
  items: readonly GalleryListItem[],
  exactGallery: GalleryListItem | null,
  db: DbClient
): Promise<{
  ok: boolean;
  items: GalleryListItem[];
  exactGallery: GalleryListItem | undefined;
}> {
  const [visible, exactGalleryVisibility] = await Promise.all([
    filterHiddenGalleryItems(items, { db }),
    exactGallery
      ? checkGalleryVisibility(exactGallery.id, db).catch(() => "unknown")
      : Promise.resolve("unknown"),
  ]);
  return {
    ...visible,
    exactGallery:
      visible.ok && exactGalleryVisibility === "visible"
        ? exactGallery ?? undefined
        : undefined,
  };
}

export async function loadCachedMatchedTags(db: DbClient, query: string) {
  const { q } = normalizeSearchInput(query);
  if (!q) return [];
  return withSearchCache(["matched-tags", q], 300, () => searchMatchedTags(db, q));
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
  params: unknown[]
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
export async function resolveModelAliases(
  db: DbClient,
  rawQuery: string,
  { exactOnly = false }: { exactOnly?: boolean } = {}
): Promise<ResolvedModelAlias[]> {
  const { q, normalizedQuery } = normalizeSearchInput(rawQuery);
  if (!NON_LATIN_CHAR_RE.test(normalizedQuery)) {
    return [];
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const cjkTokens = tokens.filter((t) => NON_LATIN_CHAR_RE.test(t));

  const baseFilter = `${DISPLAYABLE_GALLERY_SQL}
    AND model_name_cn IS NOT NULL AND BTRIM(model_name_cn) <> ''
    AND model_name IS NOT NULL AND BTRIM(model_name) <> ''`;

  if (exactOnly) {
    const exactTerms = Array.from(
      new Set([normalizedQuery, normalizeSqlIdentityText(q)].filter(Boolean))
    );
    const rows = await db.query(
      `SELECT model_name, COUNT(*)::int AS alias_count
       FROM galleries
       WHERE ${baseFilter}
         AND (${NORMALIZED_MODEL_NAME_CN_SQL} = ANY($1::text[]) OR ${NORMALIZED_MODEL_NAME_SQL} = ANY($1::text[]))
       GROUP BY model_name
       ORDER BY alias_count DESC, model_name ASC
       LIMIT 20`,
      [exactTerms]
    );
    return collectNormalizedAliases(rows, normalizedQuery, []);
  }

  const params: unknown[] = [q, `%${escapeLikePattern(normalizedQuery)}%`];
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

async function searchWithTrgm(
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
  const tokens = Array.from(new Set(normalizedQuery.split(" ")));
  const { numericTokens, textTokens } = splitNumericTokens(tokens);

  if (sort !== "relevance") {
    const primaryParams: unknown[] = [];
    const directMatch = buildTrgmDirectWhere(tokens, primaryParams);
    const primaryCombined =
      aliases.length > 0
        ? `((${directMatch}) OR (${buildTrgmAliasClauses(aliases, primaryParams, false).aliasMatch}))`
        : `(${directMatch})`;
    const categoryClause = appendCategoryFilter(category, primaryParams);
    const tagClause = appendHybridTagFilters(tags, primaryParams);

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
    const unifiedTag = appendHybridTagFilters(tags, unifiedParams);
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

  const primaryParams: unknown[] = [];
  const primaryDirect = buildTrgmDirectWhere(tokens, primaryParams);
  const categoryClause = appendCategoryFilter(category, primaryParams);
  const tagClause = appendHybridTagFilters(tags, primaryParams);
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

  if (aliases.length > 0) {
    const aliasParams: unknown[] = [];
    const aliasDirect = buildTrgmDirectWhere(tokens, aliasParams);
    const aliasResult = buildTrgmAliasClauses(
      aliases,
      aliasParams,
      true,
      0
    );
    const aliasCategory = appendCategoryFilter(category, aliasParams);
    const aliasTag = appendHybridTagFilters(tags, aliasParams);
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
  const fallbackTag = appendHybridTagFilters(tags, fallbackParams);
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
  const { q, tags } = normalizeSearchInput(params.q, params.tags);
  const category = params.category?.trim() || null;
  const sort: SearchSort = params.sort ?? "relevance";
  const limit = Math.min(48, Math.max(1, Math.floor(params.limit ?? 12)));
  const offset = searchOffset(params);
  const extra = params.cacheExtra ?? [];

  if (!q && tags.length === 0) {
    const pagePromise = withSearchCache(
      [
        cacheScope,
        "browse-v3",
        "",
        category ?? "",
        "",
        sort,
        String(limit),
        String(offset),
        String(params.maxOffset ?? ""),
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
    const total = resolveBrowseDisplayTotal(
      page.total,
      cachedTotal,
      offset,
      page.items.length,
      page.has_next
    );
    return { ...page, total };
  }

  return withSearchCache(
    [
      cacheScope,
      "search-v2",
      q,
      category ?? "",
      tags.join("\u0000"),
      sort,
      String(limit),
      String(offset),
      String(params.maxOffset ?? ""),
      ...extra,
    ],
    300,
    () => searchGalleries(db, { ...params, q, tags })
  );
}

function searchOffset(params: SearchGalleriesParams): number {
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  return Math.min(params.maxOffset ?? Infinity, offset);
}

async function browseWithoutQuery(
  db: DbClient,
  category: string | null,
  tags: string[],
  sort: SearchSort,
  limit: number,
  offset: number,
  skipBrowseCount = false
): Promise<{ items: GalleryListItem[]; total: number; hasNext?: boolean }> {
  const queryParams: unknown[] = [];
  const categoryClause = appendCategoryFilter(category, queryParams);
  const tagClause = appendHybridTagFilters(tags, queryParams);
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
 * Search Displayable Galleries in Neon Postgres using `pg_trgm` trigram similarity
 * and tiered `ILIKE` token/phrase ranking, with optional `category` filtering,
 * multi-value Hybrid Tag Filter (`tags`), Model Alias Expansion, and
 * `matched_categories` (max 6) when `q` is non-empty.
 */
export async function searchGalleries(
  db: DbClient,
  params: SearchGalleriesParams = {}
): Promise<SearchGalleriesResult> {
  const { q: rawQuery, normalizedQuery, tags } = normalizeSearchInput(params.q, params.tags);
  const category = params.category?.trim() || null;
  const sort: SearchSort = params.sort ?? "relevance";
  const limit = Math.min(48, Math.max(1, Math.floor(params.limit ?? 12)));
  const offset = searchOffset(params);
  const maxOffset = params.maxOffset ?? Infinity;

  if (!rawQuery) {
    const page = await browseWithoutQuery(
      db,
      category,
      tags,
      sort,
      limit,
      offset,
      Boolean(params.skipBrowseCount)
    );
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
      has_next: hasNext && nextOffset <= maxOffset,
      next_offset: nextOffset,
      sort,
      q: rawQuery,
      category,
      tags,
    };
  }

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
  const [caps, matchedCategories, aliases] = await Promise.all([
    getSearchCapabilities(db),
    includeMatchedCategories
      ? matchSearchCategories(db, rawQuery, MAX_MATCHED_CATEGORIES)
      : Promise.resolve([]),
    resolveModelAliases(db, rawQuery),
  ]);

  const result = await searchWithTrgm(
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
    has_next: result.has_next && result.next_offset <= maxOffset,
    q: rawQuery,
    category,
    tags,
    matched_categories: matchedCategories,
  };
}
