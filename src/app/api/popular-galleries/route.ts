import { NextRequest, NextResponse } from "next/server";
import { normalizePopularWindow } from "@/lib/account-types";
import { getPopularGalleries } from "@/lib/gallery-views";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const window = normalizePopularWindow(sp.get("window"), "all");

  const limit = Math.min(
    24,
    Math.max(1, parseInt(sp.get("limit") || "12", 10) || 12)
  );
  const offset = Math.max(0, parseInt(sp.get("offset") || "0", 10) || 0);

  const page = await getPopularGalleries({ window, limit, offset });
  return NextResponse.json(page, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    }
  );
}
