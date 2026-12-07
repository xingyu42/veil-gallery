import type { DbClient, DbRow } from "./db";
import { extractTitleModelCandidate } from "./gallery-title";
import { cleanGalleryTags } from "./search-enrichment";
import {
  mapRowToGalleryListItem,
  NORMALIZED_MODEL_NAME_CN_SQL,
  NORMALIZED_MODEL_NAME_SQL,
  resolveModelAliases,
  SELECT_GALLERY_COLUMNS,
} from "./search-galleries";
import { normalizeSearchText, normalizeSqlIdentityText } from "./search-normalize";
import { DISPLAYABLE_GALLERY_SQL, escapeLikePattern } from "./search-sql";
import type { GalleryListItem } from "./types";

export const DEFAULT_RELATED_LIMIT = 12;
export const MAX_RELATED_LIMIT = 16;
const RELATED_OVERFETCH_BUFFER = 4;
const MAX_MODEL_TERMS_PER_SCRIPT = 6;
const MAX_BACKFILL_TAGS = 10;

const NON_LATIN_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LATIN_LETTER_RE = /[a-z]/i;
const CJK_SEGMENT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const LATIN_SEGMENT_RE = /[a-z0-9]+(?:[\s._-]+[a-z0-9]+)*/gi;

export interface RelatedGalleriesQueryResult {
  status: "ok" | "hidden" | "not_indexed";
  items: GalleryListItem[];
  sameModelIds: number[];
  matchedModel: string | null;
}

interface TargetGalleryRow {
  id: number;
  title: string;
  series_number: string | null;
  category: string | null;
  model_name: string | null;
  model_name_cn: string | null;
  tags: string[];
  hidden_at: unknown;
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseTagsColumn(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function pushUnique(target: string[], seen: Set<string>, value: string, max: number): void {
  if (target.length >= max) return;
  const trimmed = value.trim();
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  target.push(trimmed);
}

/**
 * Look up distinct Chinese/non-Latin `model_name_cn` aliases from already-enriched
 * Displayable Galleries when we know a Latin/pinyin `model_name`.
 */
async function resolveReverseChineseAliases(
  db: DbClient,
  latinRawTerms: readonly string[],
  latinNormalizedTerms: readonly string[]
): Promise<string[]> {
  if (latinRawTerms.length === 0 && latinNormalizedTerms.length === 0) {
    return [];
  }

  const rawLower = Array.from(
    new Set(latinRawTerms.map((t) => t.trim().toLowerCase()).filter(Boolean))
  );
  const normalized = Array.from(
    new Set(latinNormalizedTerms.map((t) => t.trim()).filter(Boolean))
  );

  const rows = await db.query(
    `SELECT model_name_cn, COUNT(*)::int AS alias_count
     FROM galleries
     WHERE ${DISPLAYABLE_GALLERY_SQL}
       AND model_name IS NOT NULL AND BTRIM(model_name) <> ''
       AND model_name_cn IS NOT NULL AND BTRIM(model_name_cn) <> ''
       AND (
         LOWER(BTRIM(model_name)) = ANY($1::text[])
         OR ${NORMALIZED_MODEL_NAME_SQL} = ANY($2::text[])
       )
     GROUP BY model_name_cn
     ORDER BY alias_count DESC, model_name_cn ASC
     LIMIT 5`,
    [rawLower, normalized]
  );

  const results: string[] = [];
  for (const row of rows) {
    const cn = cleanText(row.model_name_cn);
    if (cn && NON_LATIN_CHAR_RE.test(cn)) {
      results.push(cn);
    }
  }
  return results;
}

async function resolveExpandedModelTerms(
  db: DbClient,
  target: TargetGalleryRow
): Promise<{
  matchedModel: string | null;
  exactTerms: string[];
  cjkTerms: string[];
  latinTerms: string[];
}> {
  const explicitCn = cleanText(target.model_name_cn);
  const explicitLatin = cleanText(target.model_name);
  const titleCandidate =
    !explicitCn && !explicitLatin
      ? extractTitleModelCandidate(target.title, target.series_number)
      : null;

  const matchedModel = explicitCn ?? explicitLatin ?? titleCandidate ?? null;
  const seedRaw = [explicitCn, explicitLatin, titleCandidate].filter(
    (v): v is string => Boolean(v)
  );
  if (seedRaw.length === 0) {
    return { matchedModel: null, exactTerms: [], cjkTerms: [], latinTerms: [] };
  }

  const exactTerms: string[] = [];
  const exactSeen = new Set<string>();
  const cjkTerms: string[] = [];
  const cjkSeen = new Set<string>();
  const latinTerms: string[] = [];
  const latinSeen = new Set<string>();
  const rawCjkForAliasLookup: string[] = [];
  const rawLatinForReverseLookup: string[] = [];

  const pushExactVariants = (raw: string) => {
    for (const variant of [normalizeSearchText(raw), normalizeSqlIdentityText(raw)]) {
      if (variant && variant.length >= 2) {
        pushUnique(exactTerms, exactSeen, variant, MAX_MODEL_TERMS_PER_SCRIPT * 2);
      }
    }
  };

  for (const raw of seedRaw) {
    pushExactVariants(raw);
    const hasCjk = NON_LATIN_CHAR_RE.test(raw);
    const hasLatin = LATIN_LETTER_RE.test(raw);

    if (hasCjk && !hasLatin) {
      const norm = normalizeSearchText(raw);
      if (norm && norm.length >= 2) {
        pushUnique(cjkTerms, cjkSeen, norm, MAX_MODEL_TERMS_PER_SCRIPT);
        rawCjkForAliasLookup.push(raw);
      }
    } else if (hasLatin && !hasCjk) {
      const norm = normalizeSearchText(raw);
      if (norm && norm.length >= 2) {
        pushUnique(latinTerms, latinSeen, norm, MAX_MODEL_TERMS_PER_SCRIPT);
        rawLatinForReverseLookup.push(raw);
      }
    } else if (hasCjk && hasLatin) {
      rawCjkForAliasLookup.push(raw);
      const cjkParts = raw.match(CJK_SEGMENT_RE) ?? [];
      for (const part of cjkParts) {
        const norm = normalizeSearchText(part);
        if (norm && norm.length >= 2) {
          pushUnique(cjkTerms, cjkSeen, norm, MAX_MODEL_TERMS_PER_SCRIPT);
        }
      }
      const latinParts = raw.match(LATIN_SEGMENT_RE) ?? [];
      for (const part of latinParts) {
        if (!LATIN_LETTER_RE.test(part)) continue;
        const norm = normalizeSearchText(part);
        if (norm && norm.length >= 2) {
          pushUnique(latinTerms, latinSeen, norm, MAX_MODEL_TERMS_PER_SCRIPT);
          rawLatinForReverseLookup.push(part);
        }
      }
    }
  }

  // Related results need a verified exact alias, not search's broader recall.
  for (const rawCjk of rawCjkForAliasLookup) {
    const normCjk = normalizeSearchText(rawCjk);
    if (!normCjk || normCjk.length < 2) continue;
    const aliases = await resolveModelAliases(db, rawCjk, { exactOnly: true });
    for (const { alias } of aliases) {
      if (LATIN_LETTER_RE.test(alias)) {
        pushUnique(latinTerms, latinSeen, alias, MAX_MODEL_TERMS_PER_SCRIPT);
      }
    }
  }

  // Reverse Model Alias Expansion: Latin/pinyin -> Chinese model_name_cn
  if (rawLatinForReverseLookup.length > 0 && cjkTerms.length === 0) {
    const reverseCn = await resolveReverseChineseAliases(
      db,
      rawLatinForReverseLookup,
      latinTerms
    );
    for (const cn of reverseCn) {
      pushExactVariants(cn);
      const norm = normalizeSearchText(cn);
      if (norm && norm.length >= 2) {
        pushUnique(cjkTerms, cjkSeen, norm, MAX_MODEL_TERMS_PER_SCRIPT);
      }
    }
  }

  return { matchedModel, exactTerms, cjkTerms, latinTerms };
}

async function querySameModelGalleries(
  db: DbClient,
  galleryId: number,
  exactTerms: readonly string[],
  cjkTerms: readonly string[],
  latinTerms: readonly string[],
  limit: number
): Promise<{ item: GalleryListItem; sameModel: boolean }[]> {
  if (exactTerms.length === 0 && cjkTerms.length === 0 && latinTerms.length === 0) {
    return [];
  }

  const identityTerms = new Set([...exactTerms, ...cjkTerms, ...latinTerms]);
  const params: unknown[] = [galleryId, [...identityTerms]];
  const titleClauses: string[] = [];

  for (const term of cjkTerms) {
    params.push(`%${escapeLikePattern(term)}%`);
    titleClauses.push(`search_title ILIKE $${params.length} ESCAPE '\\'`);
  }

  for (const term of latinTerms) {
    params.push(`% ${escapeLikePattern(term)} %`);
    titleClauses.push(
      `(' ' || search_title || ' ') ILIKE $${params.length} ESCAPE '\\'`
    );
  }

  const explicitExpr = `(${NORMALIZED_MODEL_NAME_SQL} = ANY($2::text[]) OR ${NORMALIZED_MODEL_NAME_CN_SQL} = ANY($2::text[]))`;
  const unenrichedTitleExpr =
    titleClauses.length > 0
      ? `(model_name IS NULL AND model_name_cn IS NULL AND (${titleClauses.join(" OR ")}))`
      : null;
  const allMatchExpr = unenrichedTitleExpr
    ? `(${explicitExpr}) OR ${unenrichedTitleExpr}`
    : explicitExpr;
  params.push(limit);
  const limitRef = `$${params.length}`;

  const rows = await db.query(
    `SELECT ${SELECT_GALLERY_COLUMNS}, ${explicitExpr} AS same_model_match
     FROM galleries
     WHERE ${DISPLAYABLE_GALLERY_SQL}
       AND id <> $1
       AND (${allMatchExpr})
     ORDER BY same_model_match DESC,
              updated_at DESC,
              id DESC
     LIMIT ${limitRef}`,
    params
  );

  return rows.map((row) => {
    const item = mapRowToGalleryListItem(row);
    // Rows with `same_model_match !== true` are guaranteed un-enriched by `unenrichedTitleExpr`;
    // count them as same-model only when their parsed title model matches a full identity term.
    const titleModel = !row.same_model_match
      ? extractTitleModelCandidate(item.title, item.series_number)
      : null;
    return {
      item,
      sameModel:
        row.same_model_match === true ||
        (titleModel !== null &&
          (identityTerms.has(normalizeSearchText(titleModel)) ||
            identityTerms.has(normalizeSqlIdentityText(titleModel)))),
    };
  });
}

async function queryTagOrCategoryBackfill(
  db: DbClient,
  excludeIds: readonly number[],
  tags: readonly string[],
  category: string | null,
  needed: number
): Promise<GalleryListItem[]> {
  if (needed <= 0 || (tags.length === 0 && !category)) {
    return [];
  }

  const params: unknown[] = [excludeIds];
  const predicates: string[] = [];
  const scoreParts: string[] = [];

  if (tags.length > 0) {
    const normTags = Array.from(
      new Set(tags.map((t) => t.trim().normalize("NFKC").toLowerCase()).filter(Boolean))
    );
    params.push(tags);
    const rawTagsRef = `$${params.length}`;
    params.push(normTags);
    const normTagsRef = `$${params.length}`;
    predicates.push(
      `(tags && ${rawTagsRef}::text[] OR EXISTS (SELECT 1 FROM unnest(tags) AS _t WHERE LOWER(NORMALIZE(BTRIM(_t), NFKC)) = ANY(${normTagsRef}::text[])))`
    );
    scoreParts.push(
      `((SELECT COUNT(*)::int FROM unnest(tags) AS _t WHERE LOWER(NORMALIZE(BTRIM(_t), NFKC)) = ANY(${normTagsRef}::text[])) * 3)`
    );
  }

  if (category) {
    params.push(category);
    const catRef = `$${params.length}`;
    predicates.push(`(category = ${catRef} OR BTRIM(category) = ${catRef})`);
    scoreParts.push(
      `(CASE WHEN category = ${catRef} OR BTRIM(category) = ${catRef} THEN 1 ELSE 0 END)`
    );
  }

  params.push(needed);
  const limitRef = `$${params.length}`;
  const orderScore =
    scoreParts.length > 0 ? `(${scoreParts.join(" + ")}) DESC, ` : "";

  const rows = await db.query(
    `SELECT ${SELECT_GALLERY_COLUMNS}
     FROM galleries
     WHERE ${DISPLAYABLE_GALLERY_SQL}
       AND NOT (id = ANY($1::int[]))
       AND (${predicates.join(" OR ")})
     ORDER BY ${orderScore}updated_at DESC, id DESC
     LIMIT ${limitRef}`,
    params
  );

  return rows.map(mapRowToGalleryListItem);
}

/**
 * Pure local-index related gallery recall (ZERO upstream API calls):
 * 1. Same model first (Gallery Enrichment `model_name_cn` / `model_name` or title-parsed
 *    model candidate, expanded across Chinese/English via Model Alias Expansion).
 * 2. Backfill by shared tags and same category when same-model hits are fewer than target.
 * Excludes the current gallery and all Hidden Galleries (`hidden_at IS NULL`).
 */
export async function findRelatedGalleries(
  db: DbClient,
  galleryId: number,
  limit = DEFAULT_RELATED_LIMIT
): Promise<RelatedGalleriesQueryResult> {
  const safeLimit = Math.min(
    MAX_RELATED_LIMIT,
    Math.max(1, Math.floor(limit))
  );
  const fetchTarget = safeLimit + RELATED_OVERFETCH_BUFFER;

  const targetRows = await db.query(
    `SELECT id, title, series_number, category, model_name, model_name_cn, tags, hidden_at
     FROM galleries
     WHERE id = $1
     LIMIT 1`,
    [galleryId]
  );

  if (targetRows.length === 0) {
    return {
      status: "not_indexed",
      items: [],
      sameModelIds: [],
      matchedModel: null,
    };
  }

  const rawRow = targetRows[0] as DbRow;
  const target: TargetGalleryRow = {
    id: Number(rawRow.id),
    title: String(rawRow.title ?? ""),
    series_number: cleanText(rawRow.series_number),
    category: cleanText(rawRow.category),
    model_name: cleanText(rawRow.model_name),
    model_name_cn: cleanText(rawRow.model_name_cn),
    tags: parseTagsColumn(rawRow.tags),
    hidden_at: rawRow.hidden_at,
  };

  if (target.hidden_at != null) {
    return {
      status: "hidden",
      items: [],
      sameModelIds: [],
      matchedModel: null,
    };
  }

  const { matchedModel, exactTerms, cjkTerms, latinTerms } =
    await resolveExpandedModelTerms(db, target);

  const seenIds = new Set<number>([galleryId]);
  const items: GalleryListItem[] = [];
  const sameModelIds: number[] = [];

  const sameModelRows = await querySameModelGalleries(
    db,
    galleryId,
    exactTerms,
    cjkTerms,
    latinTerms,
    fetchTarget
  );
  for (const { item, sameModel } of sameModelRows) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    items.push(item);
    if (sameModel) sameModelIds.push(item.id);
  }

  if (items.length < fetchTarget) {
    const cleanedTags = cleanGalleryTags(target.tags, target.title).slice(
      0,
      MAX_BACKFILL_TAGS
    );
    const backfillRows = await queryTagOrCategoryBackfill(
      db,
      Array.from(seenIds),
      cleanedTags,
      target.category,
      fetchTarget - items.length
    );
    for (const item of backfillRows) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      items.push(item);
    }
  }

  return {
    status: "ok",
    items,
    sameModelIds,
    matchedModel,
  };
}
