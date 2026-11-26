import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSearchCategories } from "@/lib/search-categories";
import {
  SEARCH_UNAVAILABLE,
  SEARCH_UNAVAILABLE_MESSAGE,
  searchGalleries,
  type SearchSort,
} from "@/lib/search-galleries";
import { dedupeTags } from "@/lib/search-normalize";
import { searchMatchedTags } from "@/lib/search-tags";

export const dynamic = "force-dynamic";

const VALID_SORTS = new Set<SearchSort>(["relevance", "latest", "images"]);
const MAX_LIMIT = 48;
const DEFAULT_LIMIT = 12;

function parseStrictInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  if (!/^-?\d+$/.test(raw.trim())) return Number.NaN;
  return Number.parseInt(raw.trim(), 10);
}

function badRequest(message: string) {
  return NextResponse.json(
    { error: "INVALID_SEARCH_PARAMS", message },
    { status: 400, headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const q = searchParams.get("q") ?? "";
  const category = searchParams.get("category")?.trim() || undefined;
  const tags = dedupeTags(searchParams.getAll("tag"));
  const includeCategories = searchParams.get("include_categories") === "1";

  const rawSort = searchParams.get("sort")?.trim();
  let sort: SearchSort = "relevance";
  if (rawSort) {
    if (!VALID_SORTS.has(rawSort as SearchSort)) {
      return badRequest("Invalid sort parameter");
    }
    sort = rawSort as SearchSort;
  }

  const parsedLimit = parseStrictInt(searchParams.get("limit"));
  let limit = DEFAULT_LIMIT;
  if (parsedLimit !== null) {
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return badRequest("Invalid limit parameter");
    }
    limit = Math.min(MAX_LIMIT, parsedLimit);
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
      { error: SEARCH_UNAVAILABLE, message: SEARCH_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const trimmedQ = q.trim();
    const [data, matchedTags, categories] = await Promise.all([
      searchGalleries(db, { q, category, tags, sort, limit, offset }),
      trimmedQ ? searchMatchedTags(db, trimmedQ, 12) : Promise.resolve([]),
      includeCategories ? getSearchCategories(db) : Promise.resolve(null),
    ]);
    return NextResponse.json(
      {
        ...data,
        matched_tags: matchedTags,
        ...(categories ? { categories } : {}),
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=1800",
        },
      }
    );
  } catch (error) {
    console.error("[api/search] Query failed:", error);
    return NextResponse.json(
      { error: SEARCH_UNAVAILABLE, message: SEARCH_UNAVAILABLE_MESSAGE },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
