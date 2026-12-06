import { NextRequest, NextResponse } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  checkGalleryVisibility,
  filterHiddenGalleryItems,
} from "@/lib/gallery-hidden";
import {
  DEFAULT_RELATED_LIMIT,
  findRelatedGalleries,
  MAX_RELATED_LIMIT,
} from "@/lib/related-galleries";
import { withSearchCacheMeta } from "@/lib/search-cache";
import { parseStrictPositiveInt } from "@/lib/search-sql";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RESPONSE_CACHE_CONTROL = "private, no-store";

function degradedResponse() {
  return NextResponse.json(
    {
      items: [],
      matched_model: null,
      same_model_count: 0,
      degraded: true,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const galleryId = parsePositiveIntId(id);
  if (galleryId === null) {
    return NextResponse.json(
      { error: "Not Found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const parsedLimit = parseStrictPositiveInt(
    request.nextUrl.searchParams.get("limit")
  );
  let limit = DEFAULT_RELATED_LIMIT;
  if (parsedLimit !== null) {
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return NextResponse.json(
        { error: "INVALID_PARAMS", message: "Invalid limit parameter" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    limit = Math.min(MAX_RELATED_LIMIT, parsedLimit);
  }

  const targetVisibility = await checkGalleryVisibility(galleryId);
  if (targetVisibility === "hidden") {
    return NextResponse.json(
      { error: "Not Found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (targetVisibility === "unknown") {
    return degradedResponse();
  }

  try {
    const db = getDb();
    if (!db) {
      return degradedResponse();
    }

    const { data: result, fromCache } = await withSearchCacheMeta(
      ["gallery-related", String(galleryId), String(limit)],
      300,
      () => findRelatedGalleries(db, galleryId, limit)
    );

    if (result.status === "hidden") {
      return NextResponse.json(
        { error: "Not Found" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    let visibleCandidates = result.items;
    if (visibleCandidates.length > 0) {
      const filtered = await filterHiddenGalleryItems(visibleCandidates, {
        db: fromCache ? db : null,
        preferRedisCache: true,
        strict: fromCache,
      });
      if (fromCache && !filtered.ok) {
        return degradedResponse();
      }
      visibleCandidates = filtered.items;
    }
    const visibleItems = visibleCandidates
      .filter((item) => item.id !== galleryId)
      .slice(0, limit);
    const sameModelSet = new Set(result.sameModelIds);
    const sameModelCount = visibleItems.reduce(
      (acc, item) => acc + (sameModelSet.has(item.id) ? 1 : 0),
      0
    );

    return NextResponse.json(
      {
        items: visibleItems,
        matched_model: result.matchedModel,
        same_model_count: sameModelCount,
      },
      {
        headers: {
          "Cache-Control": RESPONSE_CACHE_CONTROL,
        },
      }
    );
  } catch (error) {
    console.warn(
      `[api/gallery/${galleryId}/related] Local index lookup degraded:`,
      sanitizeDbErrorMessage(error)
    );
    return degradedResponse();
  }
}
