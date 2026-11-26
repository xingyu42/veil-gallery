import { NextRequest, NextResponse } from "next/server";
import { getGalleries } from "@/lib/api";
import { getDb } from "@/lib/db";
import {
  CATEGORY_FILTER_UNAVAILABLE,
  CATEGORY_FILTER_UNAVAILABLE_MESSAGE,
  getSearchCategories,
} from "@/lib/search-categories";
import { searchGalleries } from "@/lib/search-galleries";
import { resolveGalleryBoundary } from "@/lib/start-offset";
import {
  GALLERY_BOUNDARY_UNAVAILABLE,
  upstreamJsonError,
} from "@/lib/upstream-error";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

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

  const db = getDb();
  if (db) {
    const indexOffset = rawOffset
      ? Math.max(0, Number.parseInt(rawOffset, 10) || 0)
      : 0;
    try {
      const [page, categories] = await Promise.all([
        searchGalleries(db, {
          category: category || undefined,
          sort: "latest",
          limit,
          offset: indexOffset,
        }),
        includeCategories ? getSearchCategories(db) : Promise.resolve(null),
      ]);

      return NextResponse.json(
        categories ? { ...page, categories } : page,
        {
          headers: {
            "Cache-Control":
              "public, s-maxage=300, stale-while-revalidate=600",
          },
        }
      );
    } catch (error) {
      console.warn(
        "[api/galleries] Neon index unavailable, handling fallback:",
        error
      );
    }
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
    const boundary = rawOffset ? null : await resolveGalleryBoundary();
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
    const offset = rawOffset
      ? Math.max(0, Number.parseInt(rawOffset, 10) || 0)
      : boundary!.offset;
    const data = await getGalleries(limit, offset);
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
      },
    });
  } catch (e) {
    return upstreamJsonError(e, 500);
  }
}
