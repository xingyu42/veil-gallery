import type { Metadata } from "next";
import SearchClient from "@/components/SearchClient";
import { getDb } from "@/lib/db";
import {
  SEARCH_UNAVAILABLE_MESSAGE,
  searchGalleries,
  type SearchGalleriesResult,
  type SearchSort,
} from "@/lib/search-galleries";
import { searchMatchedTags } from "@/lib/search-tags";
import type { TagItem } from "@/lib/types";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "搜索",
  description:
    "搜索 Veil Gallery 全站可展示图集，支持中英日关键词、简繁互搜、期号检索与多种排序。",
};

const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);

interface Props {
  searchParams: Promise<{ q?: string; sort?: string }>;
}

export default async function SearchPage({ searchParams }: Props) {
  const params = await searchParams;
  const q = params.q?.trim() ?? "";
  const rawSort = params.sort?.trim();
  const sort: SearchSort =
    rawSort && VALID_SORTS.has(rawSort as SearchSort)
      ? (rawSort as SearchSort)
      : "relevance";

  let initialData: (SearchGalleriesResult & { matched_tags?: TagItem[] }) | null =
    null;
  let initialError: string | null = null;

  const db = getDb();
  if (!db) {
    initialError = SEARCH_UNAVAILABLE_MESSAGE;
  } else {
    try {
      const [galleriesResult, matchedTags] = await Promise.all([
        searchGalleries(db, {
          q,
          sort,
          limit: 12,
          offset: 0,
        }),
        q ? searchMatchedTags(db, q, 12) : Promise.resolve([]),
      ]);
      initialData = { ...galleriesResult, matched_tags: matchedTags };
    } catch (error) {
      console.error("[search/page] Initial query failed:", error);
      initialError = SEARCH_UNAVAILABLE_MESSAGE;
    }
  }

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
      <div className="mb-8">
        <h1 className="font-serif text-3xl tracking-wide text-foreground">
          搜索图集
        </h1>
        <p className="mt-2 text-sm text-subtle">
          支持中英日混排词、简繁互搜、期号（如 Vol.447）与模糊容错检索
        </p>
      </div>
      <SearchClient
        initialQuery={q}
        initialSort={sort}
        initialData={initialData}
        initialError={initialError}
      />
    </div>
  );
}
