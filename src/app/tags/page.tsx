import type { Metadata } from "next";
import GalleryBackButton from "@/components/GalleryBackButton";
import TagsCloud from "@/components/TagsCloud";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { firstQueryParam } from "@/lib/search-sql";
import {
  loadCachedTagPage,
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

  try {
    const db = getDb();
    if (!db) {
      initialError = TAGS_UNAVAILABLE_MESSAGE;
    } else {
      initialData = await loadCachedTagPage(db, "tags-ssr", {
        q,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
    }
  } catch (error) {
    console.error(
      "[tags/page] Initial query failed:",
      sanitizeDbErrorMessage(error)
    );
    initialError = TAGS_UNAVAILABLE_MESSAGE;
  }

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-0 sm:px-6 md:pt-5">
      <div className="sticky top-0 z-40 -mx-3 mb-3 flex items-center gap-2 border-b border-border/70 bg-header px-3 py-1 pt-[calc(0.25rem+env(safe-area-inset-top))] backdrop-blur-xl sm:-mx-6 sm:px-6 md:static md:mx-0 md:mb-0 md:border-b-0 md:bg-transparent md:px-0 md:py-0 md:backdrop-blur-none">
        <div className="md:hidden">
          <GalleryBackButton fallbackHref="/search" />
        </div>
        <h1 className="text-base font-semibold tracking-tight text-foreground md:text-xl">
          标签目录
        </h1>
      </div>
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
