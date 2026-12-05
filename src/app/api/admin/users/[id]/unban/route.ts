import { NextRequest } from "next/server";
import { buildAdminAuditCteFragment } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { resolveAdminUserActionTarget } from "@/lib/admin-users";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { clearUserDisabledCache } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Unban (re-enable) a disabled Member account by clearing `disabled_at` and `disabled_reason`.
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
      allowOtherAdmins: false,
      selfError: "不能对管理员或当前账号执行此操作",
    });
    if (!resolved.ok) return resolved.response;

    const { target } = resolved;
    const auditCte = buildAdminAuditCteFragment(
      {
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        action: "user.unban",
        targetType: "user",
        targetId: String(target.id),
        summary: `解封成员 ${target.username}`,
        metadata: { targetUsername: target.username },
      },
      {
        paramStart: 2,
        conditionSql: "EXISTS (SELECT 1 FROM unbanned_user)",
      }
    );

    const rows = await ctx.db.query(
      `WITH unbanned_user AS (
         UPDATE users
         SET disabled_at = NULL,
             disabled_reason = NULL,
             updated_at = NOW()
         WHERE id = $1 AND role <> 'admin'
         RETURNING id, username, session_version
       ),
       ${auditCte.sql}
       SELECT id, username, session_version FROM unbanned_user`,
      [target.id, ...auditCte.params]
    );
    if (rows.length === 0) {
      return ctx.json({ error: "不能对管理员或当前账号执行此操作" }, 400);
    }

    const parsedVersion = Number(rows[0]?.session_version);
    const sessionVersion =
      Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
        ? parsedVersion
        : undefined;
    await clearUserDisabledCache(target.id, sessionVersion);

    return ctx.json({ ok: true }, 200);
  } catch (error) {
    console.error("[admin/users/unban] Failed:", sanitizeDbErrorMessage(error));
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
