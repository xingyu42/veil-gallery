import Link from "next/link";
import { Suspense } from "react";
import FilterBar from "@/components/FilterBar";
import InfiniteGalleries from "@/components/InfiniteGalleries";
import { getGalleries } from "@/lib/api";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { withSearchCache } from "@/lib/search-cache";
import {
  CATEGORY_FILTER_UNAVAILABLE_MESSAGE,
  getSearchCategories,
} from "@/lib/search-categories";
import { isGalleryIndexReady, searchGalleries } from "@/lib/search-galleries";
import { firstQueryParam } from "@/lib/search-sql";
import { resolveGalleryBoundaryOffset } from "@/lib/start-offset";
import type { CategoryItem, GalleryListItem, Paginated } from "@/lib/types";
import { describeUpstreamError, getErrorMessage } from "@/lib/upstream-error";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

interface Props {
  searchParams: Promise<{ category?: string | string[] }>;
}

export default async function GalleriesPage({ searchParams }: Props) {
  const params = await searchParams;
  const category = firstQueryParam(params.category);

  let data: (Paginated<GalleryListItem> & { next_offset?: number }) | null =
    null;
  let categories: CategoryItem[] = [];
  let error: string | null = null;
  let categoryDegraded = false;
  let usingIndex = false;

  const db = getDb();
  if (db) {
    try {
      const cached = await withSearchCache(
        ["galleries-ssr", category],
        300,
        async () => {
          const [indexPage, indexCategories, baselineReady] = await Promise.all([
            searchGalleries(db, {
              category: category || undefined,
              sort: "latest",
              limit: 12,
              offset: 0,
            }),
            getSearchCategories(db),
            isGalleryIndexReady(db),
          ]);
          const ready =
            baselineReady || (Boolean(category) && indexPage.total > 0);
          return { indexPage, indexCategories, ready };
        }
      );
      if (cached.ready) {
        data = { ...cached.indexPage, source: "index" };
        categories = cached.indexCategories;
        usingIndex = true;
      }
    } catch (e) {
      console.warn(
        "[galleries/page] Neon index unavailable, handling fallback:",
        sanitizeDbErrorMessage(e)
      );
    }
  }

  if (!usingIndex) {
    if (category) {
      categoryDegraded = true;
      error = CATEGORY_FILTER_UNAVAILABLE_MESSAGE;
    } else {
      try {
        const upstreamData = await getGalleries(
          12,
          await resolveGalleryBoundaryOffset()
        );
        data = { ...upstreamData, source: "upstream" };
      } catch (e) {
        error = getErrorMessage(e, "加载失败");
      }
    }
  }

  const listKey = `${category || "__all__"}:${usingIndex ? "index" : "upstream"}`;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
      <div className="mb-6">
        <h1 className="font-serif text-3xl tracking-wide text-foreground">
          {category ? `图集 · ${category}` : "图集"}
        </h1>
        <p className="mt-2 text-sm text-subtle">
          仅展示已上传图片的图集 · 下拉加载更多
          {usingIndex && data ? ` · 共 ${data.total.toLocaleString()} 套` : ""}
        </p>
      </div>

      {categories.length > 0 && (
        <Suspense fallback={null}>
          <FilterBar
            categories={categories}
            currentCategory={category || undefined}
          />
        </Suspense>
      )}

      {error && (
        <div className="mb-8 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-center text-sm text-status-warning">
          <span>
            {categoryDegraded
              ? error
              : describeUpstreamError(error, "源站限流中，请稍后再试")}
          </span>
          {categoryDegraded && (
            <Link
              href="/galleries"
              className="ml-2 font-medium text-accent underline"
            >
              浏览全部图集
            </Link>
          )}
        </div>
      )}

      {data && (data.items.length > 0 || data.has_next) ? (
        <InfiniteGalleries
          key={listKey}
          initial={data}
          category={category || undefined}
          pageSize={12}
        />
      ) : (
        !error && (
          <p className="py-20 text-center text-subtle">
            {category ? `分类“${category}”暂无可用图集` : "暂无可用图集"}
          </p>
        )
      )}
    </div>
  );
}
