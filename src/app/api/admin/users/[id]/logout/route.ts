import { NextRequest } from "next/server";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { resolveAdminUserActionTarget } from "@/lib/admin-users";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { revokeAllUserSessions } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Force-logout all active device sessions for a target Member.
 * Stealth-404 protected for Visitors and non-admin Members.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const guardError = guardSameOrigin(req);
  if (guardError) return ctx.withRefreshedCookie(guardError);

  const { id } = await context.params;

  try {
    const resolved = await resolveAdminUserActionTarget(ctx, id, {
      allowOtherAdmins: true,
      selfError: "不能在后台对自己执行强制下线",
    });
    if (!resolved.ok) return resolved.response;

    const { target } = resolved;
    await revokeAllUserSessions(ctx.db, target.id);
    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "user.force_logout",
      targetType: "user",
      targetId: String(target.id),
      summary: `强制下线成员 ${target.username}`,
      metadata: { targetUsername: target.username },
    });

    return ctx.json({ ok: true }, 200);
  } catch (error) {
    console.error(
      "[admin/users/logout] Failed:",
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
