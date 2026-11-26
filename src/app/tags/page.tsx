import type { Metadata } from "next";
import TagsCloud from "@/components/TagsCloud";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { withSearchCache } from "@/lib/search-cache";
import { firstQueryParam } from "@/lib/search-sql";
import {
  searchTags,
  TAGS_UNAVAILABLE_MESSAGE,
  type SearchTagsResult,
  type TagSort,
} from "@/lib/search-tags";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "全部标签",
  description: "浏览并实时搜索 Veil Gallery 全站标签目录，支持按热度与名称排序。",
};

const PAGE_SIZE = 120;
const VALID_SORTS = new Set<TagSort>(["popular", "name"]);

interface Props {
  searchParams: Promise<{
    q?: string | string[];
    sort?: string | string[];
    page?: string | string[];
  }>;
}

export default async function TagsPage({ searchParams }: Props) {
  const params = await searchParams;
  const q = firstQueryParam(params.q);
  const rawSort = firstQueryParam(params.sort);
  const sort: TagSort =
    rawSort && VALID_SORTS.has(rawSort as TagSort)
      ? (rawSort as TagSort)
      : "popular";

  const rawPage = firstQueryParam(params.page);
  const parsedPage = rawPage ? Number.parseInt(rawPage, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const offset = (page - 1) * PAGE_SIZE;

  let initialData: SearchTagsResult | null = null;
  let initialError: string | null = null;

  const db = getDb();
  if (!db) {
    initialError = TAGS_UNAVAILABLE_MESSAGE;
  } else {
    try {
      initialData = await withSearchCache(
        ["tags-ssr", q, sort, String(page)],
        300,
        () =>
          searchTags(db, {
            q,
            sort,
            limit: PAGE_SIZE,
            offset,
          })
      );
    } catch (error) {
      console.error(
        "[tags/page] Initial query failed:",
        sanitizeDbErrorMessage(error)
      );
      initialError = TAGS_UNAVAILABLE_MESSAGE;
    }
  }

  return (
    <div className="mx-auto max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8">
      <h1 className="font-serif text-3xl font-bold tracking-wide text-foreground">
        全部标签
      </h1>
      <TagsCloud
        initialQuery={q}
        initialSort={sort}
        initialPage={page}
        initialData={initialData}
        initialError={initialError}
      />
    </div>
  );
}
