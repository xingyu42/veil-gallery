import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { withSearchCache } from "@/lib/search-cache";
import { validatePagingParams } from "@/lib/search-sql";
import {
  DEFAULT_TAGS_LIMIT,
  MAX_TAGS_LIMIT,
  searchTags,
  TAGS_UNAVAILABLE,
  TAGS_UNAVAILABLE_MESSAGE,
  type TagSort,
} from "@/lib/search-tags";

export const dynamic = "force-dynamic";

const VALID_SORTS = new Set<TagSort>(["popular", "name"]);

function badRequest(message: string) {
  return NextResponse.json(
    { error: "INVALID_TAGS_PARAMS", message },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const q = searchParams.get("q") ?? "";

  const rawSort = searchParams.get("sort")?.trim();
  let sort: TagSort = "popular";
  if (rawSort) {
    if (!VALID_SORTS.has(rawSort as TagSort)) {
      return badRequest("Invalid sort parameter");
    }
    sort = rawSort as TagSort;
  }

  const paging = validatePagingParams(
    searchParams,
    DEFAULT_TAGS_LIMIT,
    MAX_TAGS_LIMIT
  );
  if (!paging.ok) {
    return badRequest(paging.message);
  }
  const { limit, offset } = paging;

  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: TAGS_UNAVAILABLE, message: TAGS_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const data = await withSearchCache(
      ["tags-api", q.trim(), sort, String(limit), String(offset)],
      300,
      () => searchTags(db, { q, sort, limit, offset })
    );
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=1800",
      },
    });
  } catch (error) {
    console.error("[api/tags] Query failed:", sanitizeDbErrorMessage(error));
    return NextResponse.json(
      { error: TAGS_UNAVAILABLE, message: TAGS_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
