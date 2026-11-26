import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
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

function parseStrictInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  if (!/^-?\d+$/.test(raw.trim())) return Number.NaN;
  return Number.parseInt(raw.trim(), 10);
}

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

  const parsedLimit = parseStrictInt(searchParams.get("limit"));
  let limit = DEFAULT_TAGS_LIMIT;
  if (parsedLimit !== null) {
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return badRequest("Invalid limit parameter");
    }
    limit = Math.min(MAX_TAGS_LIMIT, parsedLimit);
  }

  const parsedOffset = parseStrictInt(searchParams.get("offset"));
  let offset = 0;
  if (parsedOffset !== null) {
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
      return badRequest("Invalid offset parameter");
    }
    offset = parsedOffset;
  }

  const db = getDb();
  if (!db) {
    return NextResponse.json(
      { error: TAGS_UNAVAILABLE, message: TAGS_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const data = await searchTags(db, { q, sort, limit, offset });
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=1800",
      },
    });
  } catch (error) {
    console.error("[api/tags] Query failed:", error);
    return NextResponse.json(
      { error: TAGS_UNAVAILABLE, message: TAGS_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
