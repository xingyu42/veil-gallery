import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import {
  checkCurrentPasswordMatch,
  guardSensitivePasswordRateLimit,
} from "@/lib/auth-verification";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Unbind the Member's verified email after confirming `currentPassword`,
 * expiring any unconsumed verification codes and evicting cached sessions.
 */
export async function DELETE(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  const ctx = await requireMemberContext(req, {
    requireDb: false,
    authoritative: true,
  });
  if (!ctx.ok) return ctx.response;

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  if (typeof body.currentPassword !== "string" || body.currentPassword.length === 0) {
    return authJson({ error: "请输入当前密码" }, 400);
  }

  const rateLimitErr = await guardSensitivePasswordRateLimit(ctx.user.id);
  if (rateLimitErr) return rateLimitErr;

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const authRows = await db.query(
      `SELECT id, password_hash, disabled_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [ctx.user.id]
    );
    const currentUser = authRows[0];
    if (!currentUser || currentUser.disabled_at != null) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const verifiedPasswordHash =
      typeof currentUser.password_hash === "string"
        ? currentUser.password_hash
        : null;
    const passwordErr = await checkCurrentPasswordMatch(
      body.currentPassword,
      verifiedPasswordHash
    );
    if (passwordErr) {
      return passwordErr;
    }
    if (!verifiedPasswordHash) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const updatedRows = await db.query(
      `WITH locked_user AS (
         SELECT u.id
         FROM users u
         WHERE u.id = $1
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
       updated_user AS (
         UPDATE users
         SET email = NULL,
             email_lower = NULL,
             email_verified_at = NULL,
             updated_at = NOW()
         WHERE id IN (SELECT id FROM locked_user)
         RETURNING id, username, role, must_change_password, email, email_lower, email_verified_at, history_paused, created_at
       ),
       expired_codes AS (
         UPDATE verification_codes
         SET consumed_at = NOW()
         WHERE user_id = $1
           AND purpose IN ('bind_email', 'reset_password')
           AND consumed_at IS NULL
           AND EXISTS (SELECT 1 FROM updated_user)
         RETURNING id
       )
       SELECT
         id, username, role, must_change_password, email, email_lower, email_verified_at, history_paused, created_at
       FROM updated_user`,
      [ctx.user.id, verifiedPasswordHash, ctx.tokenHash ?? null]
    );

    if (updatedRows.length === 0) {
      return clearSessionCookie(
        authJson({ error: "登录状态或凭据已变更，请重新登录" }, 401)
      );
    }

    const user = mapUserRowToAuthUser(updatedRows[0]!);
    await invalidateUserSessionCaches(db, user.id);

    return ctx.withRefreshedCookie(authJson({ user }, 200));
  } catch (error) {
    console.error("[me/email] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
