import { NextRequest, NextResponse } from "next/server";
import { getGalleries } from "@/lib/api";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { filterHiddenGalleryItems } from "@/lib/gallery-hidden";
import {
  CATEGORY_FILTER_UNAVAILABLE,
  CATEGORY_FILTER_UNAVAILABLE_MESSAGE,
  getSearchCategories,
} from "@/lib/search-categories";
import {
  getCachedBrowseGalleriesTotal,
  isGalleryIndexReady,
  resolveBrowseDisplayTotal,
  searchGalleries,
} from "@/lib/search-galleries";
import { resolveGalleryBoundary } from "@/lib/start-offset";
import {
  GALLERY_BOUNDARY_UNAVAILABLE,
  upstreamJsonError,
} from "@/lib/upstream-error";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

type CursorSource = "index" | "upstream";

function parseCursorSource(raw: string | null): CursorSource | null {
  const trimmed = raw?.trim();
  if (trimmed === "index" || trimmed === "upstream") return trimmed;
  return null;
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const requestedLimit = Number.parseInt(searchParams.get("limit") || "12", 10);
  const limit = Math.min(
    24,
    Math.max(1, Number.isFinite(requestedLimit) ? requestedLimit : 12)
  );
  const rawOffset = searchParams.get("offset")?.trim();
  const category = searchParams.get("category")?.trim() || "";
  const includeCategories = searchParams.get("include_categories") === "1";
  const clientSource = parseCursorSource(searchParams.get("source"));

  let db = null;
  let dbInitFailed = false;
  try {
    db = getDb();
  } catch (error) {
    dbInitFailed = true;
    console.warn(
      "[api/galleries] Neon index unavailable, handling fallback:",
      sanitizeDbErrorMessage(error)
    );
  }
  if (db) {
    const switchedFromUpstream = clientSource === "upstream";
    const indexOffset =
      !switchedFromUpstream && rawOffset
        ? Math.max(0, Number.parseInt(rawOffset, 10) || 0)
        : 0;
    try {
      const [page, categories, baselineReady, browseTotal] = await Promise.all([
        searchGalleries(db, {
          category: category || undefined,
          sort: "latest",
          limit,
          offset: indexOffset,
          skipBrowseCount: true,
        }),
        includeCategories ? getSearchCategories(db) : Promise.resolve(null),
        isGalleryIndexReady(db),
        getCachedBrowseGalleriesTotal(db, category || null),
      ]);

      const resolvedTotal = resolveBrowseDisplayTotal(
        page.total,
        browseTotal,
        indexOffset,
        page.items.length,
        page.has_next
      );
      const resolvedPage = {
        ...page,
        total: resolvedTotal,
      };

      const ready = baselineReady || (Boolean(category) && resolvedPage.total > 0);
      if (ready) {
        const cacheFiltered = await filterHiddenGalleryItems(
          resolvedPage.items,
          { db: null }
        );
        const payload = {
          ...resolvedPage,
          items: cacheFiltered.items,
          source: "index" as const,
          ...(switchedFromUpstream ? { reset: true } : {}),
          ...(categories ? { categories } : {}),
        };

        return NextResponse.json(payload, {
          headers: {
            "Cache-Control": switchedFromUpstream
              ? "no-store"
              : "public, s-maxage=300, stale-while-revalidate=600",
          },
        });
      }
    } catch (error) {
      console.warn(
        "[api/galleries] Neon index unavailable, handling fallback:",
        sanitizeDbErrorMessage(error)
      );
    }
  } else if (dbInitFailed) {
    // Fall through cleanly to upstream/degraded handling below.
  }

  if (category) {
    return NextResponse.json(
      {
        error: CATEGORY_FILTER_UNAVAILABLE,
        message: CATEGORY_FILTER_UNAVAILABLE_MESSAGE,
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const switchedFromIndex = clientSource === "index";
    const useBoundary = !rawOffset || switchedFromIndex;
    const boundary = useBoundary ? await resolveGalleryBoundary() : null;
    if (boundary?.status === "unavailable") {
      return NextResponse.json(
        {
          error: GALLERY_BOUNDARY_UNAVAILABLE,
          boundary: boundary.status,
          reason: boundary.reason,
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    const offset = useBoundary
      ? boundary!.offset
      : Math.max(0, Number.parseInt(rawOffset!, 10) || 0);
    const data = await getGalleries(limit, offset);
    const filtered = await filterHiddenGalleryItems(data.items ?? [], {
      db,
      strict: true,
    });
    if (!filtered.ok) {
      return NextResponse.json(
        {
          error: "GALLERY_VISIBILITY_UNAVAILABLE",
          message: "图集服务暂时繁忙，请稍后再试",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      {
        ...data,
        items: filtered.items,
        source: "upstream" as const,
        ...(switchedFromIndex ? { reset: true } : {}),
      },
      {
        headers: {
          "Cache-Control": switchedFromIndex
            ? "no-store"
            : "public, s-maxage=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (e) {
    return upstreamJsonError(e, 500);
  }
}
