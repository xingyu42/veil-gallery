import { preload } from "react-dom";
import HomeFeed from "@/components/HomeFeed";
import { getFeaturedTags, getGalleries } from "@/lib/api";
import { getDb, type DbClient } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { filterHiddenGalleryItems } from "@/lib/gallery-hidden";
import { imageUrl } from "@/lib/image-url";
import { withSearchCache } from "@/lib/search-cache";
import {
  CATEGORY_FILTER_UNAVAILABLE_MESSAGE,
  getSearchCategories,
} from "@/lib/search-categories";
import {
  isGalleryIndexReady,
  loadCachedGallerySearchMeta,
} from "@/lib/search-galleries";
import { firstQueryParam } from "@/lib/search-sql";
import { resolveGalleryBoundaryOffset } from "@/lib/start-offset";
import type {
  CategoryItem,
  FeaturedTag,
  GalleryListItem,
  Paginated,
} from "@/lib/types";
import { describeUpstreamError, getErrorMessage } from "@/lib/upstream-error";

const LCP_PRELOAD_COUNT = 4;

export const dynamic = "force-dynamic";
export const maxDuration = 180;

interface Props {
  searchParams: Promise<{
    category?: string | string[];
    tab?: string | string[];
  }>;
}

type HomeFeedPage = Paginated<GalleryListItem> & {
  next_offset?: number;
  source?: "index" | "upstream";
};

export default async function HomePage({ searchParams }: Props) {
  const params = await searchParams;
  const category = firstQueryParam(params.category);
  const rawTab = firstQueryParam(params.tab);
  const initialTab = rawTab === "saved" ? "saved" : "feed";

  let initialPage: HomeFeedPage | null = null;
  let initialError: string | null = null;
  let categories: CategoryItem[] = [];
  let featuredTags: FeaturedTag[] = [];
  let usingIndex = false;
  let db: DbClient | null = null;
  let dbInitFailed = false;

  try {
    db = getDb();
  } catch (error) {
    dbInitFailed = true;
    console.warn(
      "[home] Neon index unavailable, falling back to upstream:",
      sanitizeDbErrorMessage(error)
    );
  }

  if (db) {
    try {
      const [indexSearch, indexCategories, baselineReady] = await Promise.all([
        loadCachedGallerySearchMeta(db, "home-ssr", {
          category: category || undefined,
          sort: "latest",
          limit: 24,
          offset: 0,
        }),
        withSearchCache(["search-categories"], 300, () =>
          getSearchCategories(db)
        ),
        withSearchCache(["gallery-index-ready"], 300, () =>
          isGalleryIndexReady(db)
        ),
      ]);
      const indexPage = indexSearch.data;
      const ready =
        baselineReady ||
        (Boolean(category) && indexPage.total > 0) ||
        indexPage.items.length > 0;
      if (ready) {
        let verifiedItems = indexPage.items;
        let verifiedOk = true;
        if (indexSearch.fromCache && verifiedItems.length > 0) {
          const cacheFiltered = await filterHiddenGalleryItems(verifiedItems, {
            db,
            preferRedisCache: true,
            strict: true,
          });
          verifiedOk = cacheFiltered.ok;
          verifiedItems = cacheFiltered.items;
        }
        if (verifiedOk) {
          initialPage = {
            ...indexPage,
            items: verifiedItems,
            source: "index",
          };
          categories = indexCategories;
          usingIndex = true;
        }
      }
    } catch (error) {
      console.warn(
        "[home] Neon index unavailable, falling back to upstream:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (!usingIndex) {
    if (category) {
      initialError = CATEGORY_FILTER_UNAVAILABLE_MESSAGE;
    } else {
      try {
        const upstreamData = await getGalleries(
          24,
          await resolveGalleryBoundaryOffset()
        );
        if (upstreamData && Array.isArray(upstreamData.items)) {
          const filtered = await filterHiddenGalleryItems(upstreamData.items, {
            db: dbInitFailed ? undefined : db,
            strict: true,
          });
          if (!filtered.ok) {
            initialError = "当前访问较繁忙，请稍后再试";
          } else {
            initialPage = {
              ...upstreamData,
              items: filtered.items,
              source: "upstream",
            };
          }
        }
      } catch (error) {
        initialError = describeUpstreamError(
          getErrorMessage(error, "图集加载失败"),
          "当前访问较繁忙，请稍后再试"
        );
      }
    }
  }

  try {
    const tagsRes = await getFeaturedTags();
    if (tagsRes?.items?.length) {
      featuredTags = tagsRes.items;
    }
  } catch {
  }

  if (initialTab === "feed" && initialPage?.items.length) {
    const preloadedCoverIds = new Set<number>();
    for (const item of initialPage.items) {
      if (preloadedCoverIds.size >= LCP_PRELOAD_COUNT) break;
      const uploadedCount = item.uploaded_images ?? item.image_count;
      const coverId = item.cover?.image_id;
      if (
        uploadedCount > 0 &&
        typeof coverId === "number" &&
        Number.isInteger(coverId) &&
        coverId > 0 &&
        !preloadedCoverIds.has(coverId)
      ) {
        preloadedCoverIds.add(coverId);
        preload(imageUrl(coverId), { as: "image", fetchPriority: "high" });
      }
    }
  }

  return (
    <HomeFeed
      initialPage={initialPage}
      initialError={initialError}
      categories={categories}
      featuredTags={featuredTags}
      initialCategory={category || null}
      initialTab={initialTab}
    />
  );
}
