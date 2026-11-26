import type { DbClient } from "./db";
import { normalizeSearchQuery, normalizeSearchText } from "./search-normalize";
import type { CategoryItem } from "./types";

export const CATEGORY_FILTER_UNAVAILABLE = "CATEGORY_FILTER_UNAVAILABLE";
export const CATEGORY_FILTER_UNAVAILABLE_MESSAGE =
  "分类筛选暂不可用，请稍后再试或浏览全部图集";

export const MAX_MATCHED_CATEGORIES = 6;

const DISPLAYABLE_FILTER = "uploaded_images > 0 AND cover_image_id IS NOT NULL";

/**
 * Aggregate all real categories and exact Displayable Gallery counts from the
 * self-hosted Neon index, ordered by count descending then name ascending.
 */
export async function getSearchCategories(
  db: DbClient
): Promise<CategoryItem[]> {
  const rows = await db.query(
    `SELECT category AS name, COUNT(*)::int AS gallery_count
     FROM galleries
     WHERE ${DISPLAYABLE_FILTER}
       AND category IS NOT NULL
       AND BTRIM(category) <> ''
     GROUP BY category
     ORDER BY gallery_count DESC, category ASC`
  );

  const items: CategoryItem[] = [];
  for (const row of rows) {
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    const count = Number(row.gallery_count ?? 0);
    if (!Number.isFinite(count) || count <= 0) continue;
    items.push({ name, gallery_count: count });
  }
  return items;
}

function scoreCategoryMatch(
  categoryName: string,
  rawLower: string,
  normalizedQuery: string,
  tokens: string[]
): number {
  const nameLower = categoryName.toLowerCase();
  const normalizedName = normalizeSearchText(categoryName);

  if (
    (normalizedQuery && normalizedName === normalizedQuery) ||
    nameLower === rawLower
  ) {
    return 4;
  }
  if (
    (normalizedQuery && normalizedName.startsWith(normalizedQuery)) ||
    nameLower.startsWith(rawLower)
  ) {
    return 3;
  }
  if (
    (normalizedQuery && normalizedName.includes(normalizedQuery)) ||
    nameLower.includes(rawLower)
  ) {
    return 2;
  }
  if (
    tokens.length > 1 &&
    tokens.every((token) => normalizedName.includes(token))
  ) {
    return 1.5;
  }
  if (
    tokens.some((token) => token.length >= 2 && normalizedName.includes(token))
  ) {
    return 1;
  }
  return 0;
}

/**
 * Filter and rank aggregated categories against a search query, returning at
 * most `limit` matches (default 6).
 */
export function filterMatchedCategories(
  categories: readonly CategoryItem[],
  query: string,
  limit = MAX_MATCHED_CATEGORIES
): CategoryItem[] {
  const trimmed = query.trim();
  if (!trimmed || limit <= 0) return [];

  const rawLower = trimmed.toLowerCase();
  const normalizedQuery = normalizeSearchQuery(trimmed);
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (!normalizedQuery && !rawLower) return [];

  const scored: Array<{ item: CategoryItem; score: number }> = [];
  for (const item of categories) {
    const score = scoreCategoryMatch(
      item.name,
      rawLower,
      normalizedQuery,
      tokens
    );
    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.item.gallery_count !== a.item.gallery_count) {
      return b.item.gallery_count - a.item.gallery_count;
    }
    return a.item.name.localeCompare(b.item.name);
  });

  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * Query aggregated Displayable Gallery categories from Neon and return the top
 * matching categories (max 6) for a non-empty search query.
 */
export async function matchSearchCategories(
  db: DbClient,
  query: string,
  limit = MAX_MATCHED_CATEGORIES
): Promise<CategoryItem[]> {
  if (!query.trim()) return [];
  const categories = await getSearchCategories(db);
  return filterMatchedCategories(categories, query, limit);
}
