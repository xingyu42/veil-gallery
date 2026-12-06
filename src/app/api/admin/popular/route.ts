import { NextRequest } from "next/server";
import { normalizePopularWindow } from "@/lib/account-types";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { getPopularBoardWithScores } from "@/lib/gallery-views";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const sp = req.nextUrl.searchParams;
  const window = normalizePopularWindow(sp.get("window"), "day");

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
