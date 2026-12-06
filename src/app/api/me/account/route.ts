import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
  requireMemberContext,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  evictSessionCaches,
  extractSessionHashes,
} from "@/lib/auth-session";
import { verifyAuthenticatedCurrentPassword } from "@/lib/auth-verification";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  extractRollbackLikes,
  rollbackGalleryLikeScores,
} from "@/lib/gallery-views";

export const runtime = "nodejs";

export async function DELETE(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  const ctx = await requireMemberContext(req, {
    requireDb: false,
    authoritative: true,
  });
  if (!ctx.ok) return ctx.response;

  if (ctx.user.role === "admin") {
    return ctx.withRefreshedCookie(
      authJson({ error: "管理员账号不能直接注销" }, 400)
    );
  }

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  try {
    const verified = await verifyAuthenticatedCurrentPassword(
      ctx.user.id,
      body.currentPassword,
      {
        rejectAdminResponse: () =>
          ctx.withRefreshedCookie(
            authJson({ error: "管理员账号不能直接注销" }, 400)
          ),
      }
    );
    if (!verified.ok) return verified.response;

    const { db, passwordHash: verifiedPasswordHash } = verified;

    const deletedRows = await db.query(
      `WITH locked_user AS (
         SELECT u.id
         FROM users u
         WHERE u.id = $1
           AND u.role <> 'admin'
           AND u.disabled_at IS NULL
           AND u.password_hash = $2
           AND (
             $3::text IS NULL
             OR EXISTS (
               SELECT 1
               FROM user_sessions s
               WHERE s.token_hash = $3
                 AND s.user_id = u.id
                 AND s.expires_at > NOW()
             )
           )
         FOR UPDATE
       ),
       deleted_likes AS (
         DELETE FROM user_likes
         WHERE user_id IN (SELECT id FROM locked_user)
         RETURNING gallery_id, created_at
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id IN (SELECT id FROM locked_user)
         RETURNING token_hash
       ),
       deleted_user AS (
         DELETE FROM users
         WHERE id IN (SELECT id FROM locked_user)
         RETURNING id
       )
       SELECT
         (SELECT json_agg(json_build_object('gallery_id', gallery_id, 'created_at', created_at)) FROM deleted_likes) AS likes,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes,
         EXISTS (SELECT 1 FROM deleted_user) AS user_deleted`,
      [ctx.user.id, verifiedPasswordHash, ctx.tokenHash ?? null]
    );

    const row = deletedRows[0];
    if (!row || row.user_deleted !== true) {
      return clearSessionCookie(
        authJson({ error: "登录状态或凭据已变更，请重新登录" }, 401)
      );
    }

    const likeEntries = extractRollbackLikes(ctx.user.id, row.likes);
    const tokenHashes = extractSessionHashes(row.token_hashes, [ctx.tokenHash]);

    await rollbackGalleryLikeScores(likeEntries, { recordWindowLock: false });
    await evictSessionCaches(tokenHashes, {
      userId: ctx.user.id,
      userDisabled: true,
    });

    return clearSessionCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[me/account] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
