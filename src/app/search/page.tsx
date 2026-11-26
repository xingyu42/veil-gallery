import type { Metadata } from "next";
import SearchClient from "@/components/SearchClient";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { withSearchCache } from "@/lib/search-cache";
import {
  filterMatchedCategories,
  getSearchCategories,
  MAX_MATCHED_CATEGORIES,
} from "@/lib/search-categories";
import {
  loadCachedGallerySearch,
  SEARCH_UNAVAILABLE_MESSAGE,
  type SearchGalleriesResult,
  type SearchSort,
} from "@/lib/search-galleries";
import { dedupeTags } from "@/lib/search-normalize";
import { firstQueryParam } from "@/lib/search-sql";
import { searchMatchedTags } from "@/lib/search-tags";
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
  let initialError: string | null = null;

  try {
    const db = getDb();
    if (!db) {
      initialError = SEARCH_UNAVAILABLE_MESSAGE;
    } else {
      const trimmedQ = q.trim();
      const [galleriesResult, matchedTags, categoryItems] = await Promise.all([
        loadCachedGallerySearch(db, "search-ssr", {
          q,
          category: category || undefined,
          tags,
          sort,
          limit: 12,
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
      ]);
      const matchedCategories = trimmedQ
        ? filterMatchedCategories(categoryItems, trimmedQ, MAX_MATCHED_CATEGORIES)
        : [];
      initialData = {
        ...galleriesResult,
        matched_tags: matchedTags,
        matched_categories: matchedCategories,
      };
      categories = categoryItems;
    }
  } catch (error) {
      console.error(
        "[search/page] Initial query failed:",
        sanitizeDbErrorMessage(error)
      );
      initialError = SEARCH_UNAVAILABLE_MESSAGE;
    }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
      <div className="mb-8">
        <h1 className="font-serif text-3xl tracking-wide text-foreground">
          搜索图集
        </h1>
        <p className="mt-2 text-sm text-subtle">
          支持中英日混排词、简繁互搜、全部分类与多标签筛选、期号（如 Vol.447）与模糊容错检索
        </p>
      </div>
      <SearchClient
        initialQuery={q}
        initialCategory={category}
        initialTags={tags}
        initialSort={sort}
        initialData={initialData}
        categories={categories}
        initialError={initialError}
      />
    </div>
  );
}
