import type { Metadata } from "next";
import SearchClient from "@/components/SearchClient";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { filterHiddenGalleryItems } from "@/lib/gallery-hidden";
import { withSearchCache } from "@/lib/search-cache";
import {
  filterMatchedCategories,
  getSearchCategories,
  MAX_MATCHED_CATEGORIES,
} from "@/lib/search-categories";
import {
  findExactDisplayableGalleryById,
  loadCachedGallerySearch,
  SEARCH_UNAVAILABLE_MESSAGE,
  type SearchGalleriesResult,
  type SearchSort,
} from "@/lib/search-galleries";
import { parsePurePositiveGalleryId } from "@/lib/search-jump";
import { dedupeTags } from "@/lib/search-normalize";
import { firstQueryParam } from "@/lib/search-sql";
import { searchMatchedTags, searchTags } from "@/lib/search-tags";
import type { CategoryItem, TagItem } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "搜索",
  description:
    "搜索 Veil Gallery 全站可展示图集，支持中英日关键词、简繁互搜、全部分类与多标签筛选、期号检索与多种排序。",
};

const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);

interface Props {
  searchParams: Promise<{
    q?: string | string[];
    category?: string | string[];
    tag?: string | string[];
    sort?: string | string[];
  }>;
}

export default async function SearchPage({ searchParams }: Props) {
  const params = await searchParams;
  const q = firstQueryParam(params.q);
  const category = firstQueryParam(params.category);
  const rawTags = Array.isArray(params.tag)
    ? params.tag
    : params.tag
      ? [params.tag]
      : [];
  const tags = dedupeTags(rawTags);
  const rawSort = firstQueryParam(params.sort);
  const sort: SearchSort =
    rawSort && VALID_SORTS.has(rawSort as SearchSort)
      ? (rawSort as SearchSort)
      : "relevance";

  let initialData: (SearchGalleriesResult & { matched_tags?: TagItem[] }) | null =
    null;
  let categories: CategoryItem[] = [];
  let popularTags: TagItem[] = [];
  let initialError: string | null = null;

  try {
    const db = getDb();
    if (!db) {
      initialError = SEARCH_UNAVAILABLE_MESSAGE;
    } else {
      const trimmedQ = q.trim();
      const exactGalleryId = parsePurePositiveGalleryId(trimmedQ);
      const [
        galleriesResult,
        matchedTags,
        categoryItems,
        popularTagItems,
        exactGallery,
      ] = await Promise.all([
        loadCachedGallerySearch(db, "search-ssr", {
          q,
          category: category || undefined,
          tags,
          sort,
          limit: 24,
          offset: 0,
          includeMatchedCategories: false,
        }),
        trimmedQ
          ? withSearchCache(["matched-tags", trimmedQ], 300, () =>
              searchMatchedTags(db, trimmedQ, 12)
            )
          : Promise.resolve([]),
        withSearchCache(["search-categories"], 300, () =>
          getSearchCategories(db)
        ),
        withSearchCache(["search-popular-tags"], 300, async () => {
          try {
            const res = await searchTags(db, {
              q: "",
              sort: "popular",
              limit: 12,
              offset: 0,
              skipUnfilteredCount: true,
            });
            return res.items;
          } catch {
            return [];
          }
        }),
        exactGalleryId !== null
          ? withSearchCache(["exact-gallery", String(exactGalleryId)], 300, () =>
              findExactDisplayableGalleryById(db, exactGalleryId)
            )
          : Promise.resolve(null),
      ]);
      const visibilityTargets = exactGallery
        ? [...galleriesResult.items, exactGallery]
        : galleriesResult.items;
      const cacheFiltered = await filterHiddenGalleryItems(visibilityTargets, {
        db: null,
      });
      const visibleIdSet = new Set(cacheFiltered.items.map((item) => item.id));
      const visibleItems = galleriesResult.items.filter((item) =>
        visibleIdSet.has(item.id)
      );
      const visibleExactGallery =
        exactGallery && visibleIdSet.has(exactGallery.id)
          ? exactGallery
          : undefined;
      const matchedCategories = trimmedQ
        ? filterMatchedCategories(categoryItems, trimmedQ, MAX_MATCHED_CATEGORIES)
        : [];
      initialData = {
        ...galleriesResult,
        items: visibleItems,
        matched_tags: matchedTags,
        matched_categories: matchedCategories,
        ...(visibleExactGallery ? { exact_gallery: visibleExactGallery } : {}),
      };
      categories = categoryItems;
      popularTags = popularTagItems;
    }
  } catch (error) {
      console.error(
        "[search/page] Initial query failed:",
        sanitizeDbErrorMessage(error)
      );
      initialError = SEARCH_UNAVAILABLE_MESSAGE;
    }

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-4 sm:px-6 sm:pt-5">
      <h1 className="sr-only">搜索图集</h1>
      <SearchClient
        initialQuery={q}
        initialCategory={category}
        initialTags={tags}
        initialSort={sort}
        initialData={initialData}
        categories={categories}
        popularTags={popularTags}
        initialError={initialError}
      />
    </div>
  );
}
