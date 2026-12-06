import { NextRequest, NextResponse } from "next/server";
import { normalizePopularWindow } from "@/lib/account-types";
import { getPopularGalleries } from "@/lib/gallery-views";
import { resolvePopularPeriod } from "@/lib/popular-periods";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const now = new Date();
  const window = normalizePopularWindow(sp.get("window"), "all");
  const resolvedPeriod = resolvePopularPeriod(window, sp.get("period"), now);

  if (!resolvedPeriod.ok) {
    return NextResponse.json(
      { error: "INVALID_PERIOD", message: resolvedPeriod.error },
      {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  const limit = Math.min(
    24,
    Math.max(1, parseInt(sp.get("limit") || "12", 10) || 12)
  );
  const offset = Math.max(0, parseInt(sp.get("offset") || "0", 10) || 0);

  const page = await getPopularGalleries({
    window,
    period: resolvedPeriod.period,
    limit,
    offset,
    now,
  });
  return NextResponse.json(page, {
    headers: {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    },
  });
}
