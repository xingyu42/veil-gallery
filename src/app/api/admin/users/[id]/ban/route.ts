import { NextRequest } from "next/server";
import { buildAdminAuditCteFragment } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  extractRollbackLikes,
  extractSessionHashes,
  resolveAdminUserActionTarget,
} from "@/lib/admin-users";
import {
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import { evictSessionCaches } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { rollbackGalleryLikeScores } from "@/lib/gallery-views";

export const runtime = "nodejs";

/**
 * Ban (disable) a Member account, revoke all active sessions, and optionally
 * delete public Likes + roll back Composite Popularity Scores in one atomic CTE.
 * Blocks banning self or any Administrator account (`400`).
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const guardError = guardJsonMutation(req);
  if (guardError) return ctx.withRefreshedCookie(guardError);

  const body = await parseJsonObject(req);
  if (!body) {
    return ctx.json({ error: "请求格式错误" }, 400);
  }

  if (
    body.reason !== undefined &&
    body.reason !== null &&
    typeof body.reason !== "string"
  ) {
    return ctx.json({ error: "请求参数错误" }, 400);
  }
  if (
    body.rollbackLikes !== undefined &&
    typeof body.rollbackLikes !== "boolean"
  ) {
    return ctx.json({ error: "请求参数错误" }, 400);
  }

  const trimmedReason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
  const reason = trimmedReason.length > 0 ? trimmedReason : null;
  const rollbackLikes = body.rollbackLikes !== false;

  const { id } = await context.params;

  try {
    const resolved = await resolveAdminUserActionTarget(ctx, id, {
      allowOtherAdmins: false,
      selfError: "不能停用管理员或当前账号",
    });
    if (!resolved.ok) return resolved.response;

    const { target } = resolved;
    const auditCte = buildAdminAuditCteFragment(
      {
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        action: "user.ban",
        targetType: "user",
        targetId: String(target.id),
        summary: `停用成员 ${target.username}`,
        metadata: {
          targetUsername: target.username,
          reason,
          rollbackLikes,
        },
      },
      {
        paramStart: 4,
        conditionSql: "EXISTS (SELECT 1 FROM banned_user)",
        metadataMergeSql:
          "jsonb_build_object('revokedLikesCount', (SELECT COUNT(*)::int FROM deleted_likes))",
      }
    );

    const rows = await ctx.db.query(
      `WITH banned_user AS (
         UPDATE users
         SET disabled_at = NOW(),
             disabled_reason = $2,
             session_version = session_version + 1,
             updated_at = NOW()
         WHERE id = $1 AND role <> 'admin'
         RETURNING id, username, session_version
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id = $1
           AND EXISTS (SELECT 1 FROM banned_user)
         RETURNING token_hash
       ),
       deleted_likes AS (
         DELETE FROM user_likes
         WHERE user_id = $1 AND $3::boolean
           AND EXISTS (SELECT 1 FROM banned_user)
         RETURNING gallery_id, created_at
       ),
       ${auditCte.sql}
       SELECT
         EXISTS (SELECT 1 FROM banned_user) AS user_banned,
         (SELECT session_version FROM banned_user) AS session_version,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes,
         (SELECT json_agg(json_build_object('gallery_id', gallery_id, 'created_at', created_at)) FROM deleted_likes) AS likes`,
      [target.id, reason, rollbackLikes, ...auditCte.params]
    );
    const row = rows[0];
    if (row && row.user_banned === false) {
      return ctx.json({ error: "不能停用管理员或当前账号" }, 400);
    }

    const tokenHashes = extractSessionHashes(row?.token_hashes);
    const parsedVersion = Number(row?.session_version);
    const minSessionVersion =
      Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
        ? parsedVersion
        : undefined;
    const likeEntries = rollbackLikes
      ? extractRollbackLikes(target.id, row?.likes)
      : [];

    await evictSessionCaches(tokenHashes, {
      userId: target.id,
      minSessionVersion,
      userDisabled: true,
    });
    if (rollbackLikes && likeEntries.length > 0) {
      await rollbackGalleryLikeScores(likeEntries, { recordWindowLock: false });
    }

    return ctx.json({ ok: true, revokedLikesCount: likeEntries.length }, 200);
  } catch (error) {
    console.error("[admin/users/ban] Failed:", sanitizeDbErrorMessage(error));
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
