import { NextRequest } from "next/server";
import { buildAdminAuditCteFragment } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  extractRollbackLikes,
  extractSessionHashes,
  resolveAdminUserActionTarget,
} from "@/lib/admin-users";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { evictSessionCaches } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { rollbackGalleryLikeScores } from "@/lib/gallery-views";

export const runtime = "nodejs";

/**
 * Permanently delete a Member account in one atomic CTE, rolling back
 * Composite Popularity Scores, clearing cached like counts, and evicting Redis sessions.
 * Blocks deleting self or any Administrator account (`400`).
 */
export async function DELETE(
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
      selfError: "不能删除管理员或当前账号",
    });
    if (!resolved.ok) return resolved.response;

    const { target } = resolved;
    const auditCte = buildAdminAuditCteFragment(
      {
        actorUserId: ctx.user.id,
        actorUsername: ctx.user.username,
        action: "user.delete",
        targetType: "user",
        targetId: String(target.id),
        summary: `删除成员 ${target.username}`,
        metadata: {
          targetUsername: target.username,
        },
      },
      {
        paramStart: 2,
        conditionSql: "EXISTS (SELECT 1 FROM deleted_user)",
        metadataMergeSql:
          "jsonb_build_object('revokedLikesCount', (SELECT COUNT(*)::int FROM deleted_likes))",
      }
    );

    const rows = await ctx.db.query(
      `WITH target_check AS (
         SELECT id
         FROM users
         WHERE id = $1 AND role <> 'admin'
       ),
       deleted_likes AS (
         DELETE FROM user_likes
         WHERE user_id = $1
           AND EXISTS (SELECT 1 FROM target_check)
         RETURNING gallery_id, created_at
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id = $1
           AND EXISTS (SELECT 1 FROM target_check)
         RETURNING token_hash
       ),
       deleted_user AS (
         DELETE FROM users
         WHERE id = $1 AND role <> 'admin'
         RETURNING id, username
       ),
       ${auditCte.sql}
       SELECT
         EXISTS (SELECT 1 FROM deleted_user) AS user_deleted,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes,
         (SELECT json_agg(json_build_object('gallery_id', gallery_id, 'created_at', created_at)) FROM deleted_likes) AS likes`,
      [target.id, ...auditCte.params]
    );

    const row = rows[0];
    const tokenHashes = extractSessionHashes(row?.token_hashes);
    if (row && row.user_deleted === false) {
      await evictSessionCaches(tokenHashes);
      return ctx.json({ error: "不能删除管理员或当前账号" }, 400);
    }

    const likeEntries = extractRollbackLikes(target.id, row?.likes);

    await rollbackGalleryLikeScores(likeEntries, { recordWindowLock: false });
    await evictSessionCaches(tokenHashes, {
      userId: target.id,
      userDisabled: true,
    });

    return ctx.json({ ok: true }, 200);
  } catch (error) {
    console.error("[admin/users/delete] Failed:", sanitizeDbErrorMessage(error));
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
