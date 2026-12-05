import { NextRequest } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { requireJsonBody } from "@/lib/auth-csrf";
import {
  authUnavailableResponse,
  guardSameOrigin,
  parseJsonObject,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { hideGallery, unhideGallery } from "@/lib/gallery-hidden";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Conceal a gallery site-wide (`Hidden Gallery`) with optional reason and audit trail.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const originError = guardSameOrigin(req);
  if (originError) return ctx.withRefreshedCookie(originError);

  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return ctx.json({ error: "无效的图集编号" }, 400);
  }

  let reason = "";
  const contentType = req.headers.get("content-type");
  if (contentType !== null) {
    if (!requireJsonBody(req)) {
      return ctx.json({ error: "请求格式错误" }, 400);
    }
    const body = await parseJsonObject(req);
    if (typeof body?.reason === "string") {
      reason = body.reason.trim().slice(0, 200);
    }
  } else {
    const rawBody = await req.text().catch(() => "");
    if (rawBody.trim().length > 0) {
      return ctx.json({ error: "请求格式错误" }, 400);
    }
  }

  try {
    await hideGallery(ctx.db, id);
    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "gallery.hide",
      targetType: "gallery",
      targetId: String(id),
      summary: reason ? `屏蔽图集 #${id}（${reason}）` : `屏蔽图集 #${id}`,
      metadata: reason ? { reason } : {},
    });
    return ctx.json({ ok: true, hidden: true }, 200);
  } catch (error) {
    console.error("[admin/galleries/hide] POST failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

/**
 * Restore visibility of a previously hidden gallery and record an audit trail entry.
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const originError = guardSameOrigin(req);
  if (originError) return ctx.withRefreshedCookie(originError);

  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return ctx.json({ error: "无效的图集编号" }, 400);
  }

  try {
    await unhideGallery(ctx.db, id);
    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "gallery.unhide",
      targetType: "gallery",
      targetId: String(id),
      summary: `恢复展示图集 #${id}`,
      metadata: {},
    });
    return ctx.json({ ok: true, hidden: false }, 200);
  } catch (error) {
    console.error(
      "[admin/galleries/hide] DELETE failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["POST", "DELETE"]);
export const GET = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
