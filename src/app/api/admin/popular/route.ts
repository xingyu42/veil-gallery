import { NextRequest } from "next/server";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  getPopularBoardWithScores,
  POPULAR_WINDOWS,
  type PopularWindow,
} from "@/lib/gallery-views";

export const runtime = "nodejs";

/**
 * Inspect `/popular` leaderboards with Composite Popularity Scores and authoritative
 * Postgres `user_likes` counts for Administrators.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const sp = req.nextUrl.searchParams;
  const rawWindow = sp.get("window")?.trim() ?? "day";
  const window: PopularWindow = POPULAR_WINDOWS.includes(
    rawWindow as PopularWindow
  )
    ? (rawWindow as PopularWindow)
    : "day";

  const rawLimit = Number.parseInt(sp.get("limit") || "50", 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(100, Math.max(1, rawLimit))
    : 50;

  const board = await getPopularBoardWithScores(ctx.db, window, limit);
  return ctx.json(board, 200);
}

const unsupportedMethod = createAdminMethodGuard(["GET"]);
export const POST = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
