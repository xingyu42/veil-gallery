import { NextRequest } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { invalidateGalleryLikeCount } from "@/lib/gallery-views";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ galleryId: string }>;
}

/**
 * Evict cached `gallery:likes:{id}`, recompute authoritative `user_likes` count,
 * and record an Audit Log entry.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const originError = guardSameOrigin(req);
  if (originError) return ctx.withRefreshedCookie(originError);

  const { galleryId: rawId } = await context.params;
  const galleryId = parsePositiveIntId(rawId);
  if (galleryId === null) {
    return ctx.json({ error: "无效的图集编号" }, 400);
  }

  try {
    const rows = await ctx.db.query(
      "SELECT COUNT(*)::int AS count FROM user_likes WHERE gallery_id = $1",
      [galleryId]
    );
    const rawCount = Number(rows[0]?.count ?? 0);
    const likeCount =
      Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;

    const cacheInvalidated = await invalidateGalleryLikeCount(galleryId);
    if (!cacheInvalidated) {
      return ctx.json({ error: "缓存刷新失败，请稍后重试" }, 503);
    }

    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "popular.recalibrate_likes",
      targetType: "gallery",
      targetId: String(galleryId),
      summary: `校准图集 #${galleryId} 点赞数（${likeCount}）`,
      metadata: { likeCount },
    });

    return ctx.json({ galleryId, likeCount }, 200);
  } catch (error) {
    console.error(
      "[admin/popular/recalibrate-likes] POST failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["POST"]);
export const GET = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
