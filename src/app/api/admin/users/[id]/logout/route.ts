import { NextRequest } from "next/server";
import { buildAdminAuditCteFragment } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  extractSessionHashes,
  resolveAdminUserActionTarget,
} from "@/lib/admin-users";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { evictSessionCaches } from "@/lib/auth-session";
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
    const auditCte = buildAdminAuditCteFragment(
      {
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        action: "user.force_logout",
        targetType: "user",
        targetId: String(target.id),
        summary: `强制下线成员 ${target.username}`,
        metadata: { targetUsername: target.username },
      },
      {
        paramStart: 2,
        conditionSql: "EXISTS (SELECT 1 FROM bumped_user)",
      }
    );

    const rows = await ctx.db.query(
      `WITH bumped_user AS (
         UPDATE users
         SET session_version = session_version + 1,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, session_version
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id = $1
           AND EXISTS (SELECT 1 FROM bumped_user)
         RETURNING token_hash
       ),
       ${auditCte.sql}
       SELECT
         EXISTS (SELECT 1 FROM bumped_user) AS user_updated,
         (SELECT session_version FROM bumped_user) AS session_version,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes`,
      [target.id, ...auditCte.params]
    );

    const row = rows[0];
    if (row && row.user_updated === false) {
      return ctx.json({ error: "用户不存在" }, 404);
    }

    const tokenHashes = extractSessionHashes(row?.token_hashes);
    const parsedVersion = Number(row?.session_version);
    const minSessionVersion =
      Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
        ? parsedVersion
        : undefined;

    await evictSessionCaches(tokenHashes, {
      userId: target.id,
      minSessionVersion,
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
