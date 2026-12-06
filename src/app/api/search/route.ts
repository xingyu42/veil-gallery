import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { filterHiddenGalleryItems } from "@/lib/gallery-hidden";
import { withSearchCache } from "@/lib/search-cache";
import { getSearchCategories } from "@/lib/search-categories";
import {
  findExactDisplayableGalleryById,
  loadCachedGallerySearch,
  SEARCH_UNAVAILABLE,
  SEARCH_UNAVAILABLE_MESSAGE,
  type SearchSort,
} from "@/lib/search-galleries";
import { parsePurePositiveGalleryId } from "@/lib/search-jump";
import { dedupeTags } from "@/lib/search-normalize";
import { validatePagingParams } from "@/lib/search-sql";
import { searchMatchedTags } from "@/lib/search-tags";

export const dynamic = "force-dynamic";

const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);
const MAX_LIMIT = 48;
const DEFAULT_LIMIT = 12;

function badRequest(message: string) {
  return NextResponse.json(
    { error: "INVALID_SEARCH_PARAMS", message },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const q = searchParams.get("q") ?? "";
  const category = searchParams.get("category")?.trim() || undefined;
  const tags = dedupeTags(searchParams.getAll("tag"));
  const includeCategories = searchParams.get("include_categories") === "1";

  const rawSort = searchParams.get("sort")?.trim();
  let sort: SearchSort = "relevance";
  if (rawSort) {
    if (!VALID_SORTS.has(rawSort as SearchSort)) {
      return badRequest("Invalid sort parameter");
    }
    sort = rawSort as SearchSort;
  }

  const paging = validatePagingParams(searchParams, DEFAULT_LIMIT, MAX_LIMIT);
  if (!paging.ok) {
    return badRequest(paging.message);
  }
  const { limit, offset } = paging;

  try {
    const db = getDb();
    if (!db) {
      return NextResponse.json(
        { error: SEARCH_UNAVAILABLE, message: SEARCH_UNAVAILABLE_MESSAGE },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    const trimmedQ = q.trim();
    const includeMetaParam = searchParams.get("include_meta");
    const includeMeta =
      includeMetaParam === "0"
        ? false
        : includeMetaParam === "1"
          ? true
          : offset === 0;
    const exactGalleryId =
      offset === 0 && includeMeta ? parsePurePositiveGalleryId(trimmedQ) : null;
    const [data, matchedTags, categories, exactGallery] = await Promise.all([
      loadCachedGallerySearch(db, "search-api", {
        q,
        category,
        tags,
        sort,
        limit,
        offset,
        includeMatchedCategories: includeMeta,
        cacheExtra: [includeMeta ? "1" : "0"],
      }),
      includeMeta && trimmedQ
        ? withSearchCache(["matched-tags", trimmedQ], 300, () =>
            searchMatchedTags(db, trimmedQ, 12)
          )
        : Promise.resolve([]),
      includeCategories
        ? withSearchCache(["search-categories"], 300, () =>
            getSearchCategories(db)
          )
        : Promise.resolve(null),
      exactGalleryId !== null
        ? withSearchCache(["exact-gallery", String(exactGalleryId)], 300, () =>
            findExactDisplayableGalleryById(db, exactGalleryId)
          )
        : Promise.resolve(null),
    ]);
    const visibilityTargets = exactGallery
      ? [...data.items, exactGallery]
      : data.items;
    const cacheFiltered = await filterHiddenGalleryItems(visibilityTargets, {
      db: null,
    });
    const visibleIdSet = new Set(cacheFiltered.items.map((item) => item.id));
    const visibleItems = data.items.filter((item) => visibleIdSet.has(item.id));
    const visibleExactGallery =
      exactGallery && visibleIdSet.has(exactGallery.id) ? exactGallery : null;
    return NextResponse.json(
      {
        ...data,
        items: visibleItems,
        matched_tags: matchedTags,
        ...(categories ? { categories } : {}),
        ...(visibleExactGallery ? { exact_gallery: visibleExactGallery } : {}),
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=1800",
        },
      }
    );
  } catch (error) {
    console.error("[api/search] Query failed:", sanitizeDbErrorMessage(error));
    return NextResponse.json(
      { error: SEARCH_UNAVAILABLE, message: SEARCH_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
