import { NextRequest } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  POPULAR_WINDOWS,
  type PopularRemovalTarget,
  type PopularWindow,
  removeGalleryFromPopular,
} from "@/lib/gallery-views";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ galleryId: string }>;
}

function parseRemovalWindow(raw: string | null): PopularRemovalTarget | null {
  if (raw === null || raw.trim() === "") return "all";
  const trimmed = raw.trim();
  if (trimmed === "all_windows") return "all_windows";
  if (POPULAR_WINDOWS.includes(trimmed as PopularWindow)) {
    return trimmed as PopularWindow;
  }
  return null;
}

/**
 * Remove a gallery from one or all `/popular` leaderboard windows and record an audit log.
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const originError = guardSameOrigin(req);
  if (originError) return ctx.withRefreshedCookie(originError);

  const { galleryId: rawId } = await context.params;
  const galleryId = parsePositiveIntId(rawId);
  if (galleryId === null) {
    return ctx.json({ error: "无效的图集编号" }, 400);
  }

  const targetWindow = parseRemovalWindow(req.nextUrl.searchParams.get("window"));
  if (!targetWindow) {
    return ctx.json({ error: "无效的榜单窗口参数" }, 400);
  }

  const removeResult = await removeGalleryFromPopular(galleryId, targetWindow);
  if (!removeResult.ok) {
    return ctx.json({ error: "热门榜单服务暂不可用，请稍后重试" }, 503);
  }

  try {
    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "popular.remove",
      targetType: "gallery",
      targetId: String(galleryId),
      summary:
        targetWindow === "all_windows"
          ? `将图集 #${galleryId} 移出全部热门榜单`
          : `将图集 #${galleryId} 移出热门榜单（${targetWindow}）`,
      metadata: { window: targetWindow },
    });
    return ctx.json({ ok: true }, 200);
  } catch (error) {
    console.error("[admin/popular] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["DELETE"]);
export const GET = unsupportedMethod;
export const POST = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
