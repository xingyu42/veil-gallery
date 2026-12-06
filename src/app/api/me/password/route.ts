import { NextRequest } from "next/server";
import { validatePassword } from "@/lib/account-types";
import { hashPassword } from "@/lib/auth-crypto";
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
  deleteSessionCacheKeys,
  evictSessionCaches,
} from "@/lib/auth-session";
import {
  checkCurrentPasswordMatch,
  guardSensitivePasswordRateLimit,
} from "@/lib/auth-verification";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

function extractTokenHashes(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    } catch {
      list = [];
    }
  }
  return list.filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
}

/**
 * Change the signed-in Member's password after verifying `currentPassword`,
 * atomically re-verifying the password hash & active session under `FOR UPDATE`,
 * bumping `session_version`, and revoking all other device sessions while keeping
 * the current session logged in.
 */
export async function POST(req: NextRequest) {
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

  const newPasswordCheck = validatePassword(body.newPassword);
  if (!newPasswordCheck.ok) {
    return authJson({ error: newPasswordCheck.error }, 400);
  }

  const rateLimitErr = await guardSensitivePasswordRateLimit(ctx.user.id);
  if (rateLimitErr) return rateLimitErr;

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const rows = await db.query(
      `SELECT password_hash, must_change_password, disabled_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [ctx.user.id]
    );
    const currentUser = rows[0];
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

    if (
      Boolean(currentUser.must_change_password) &&
      newPasswordCheck.password === body.currentPassword
    ) {
      return authJson({ error: "新密码不能与当前临时密码相同" }, 400);
    }

    const nextHash = await hashPassword(newPasswordCheck.password);
    const cteRows = await db.query(
      `WITH locked_user AS (
         SELECT u.id
         FROM users u
         WHERE u.id = $1
           AND u.disabled_at IS NULL
           AND u.password_hash = $2
           AND (
             $4::text IS NULL
             OR EXISTS (
               SELECT 1
               FROM user_sessions s
               WHERE s.token_hash = $4
                 AND s.user_id = u.id
                 AND s.expires_at > NOW()
                 AND s.session_version = u.session_version
             )
           )
         FOR UPDATE
       ),
       updated_user AS (
         UPDATE users
         SET password_hash = $3,
             must_change_password = FALSE,
             session_version = session_version + 1,
             updated_at = NOW()
         WHERE id IN (SELECT id FROM locked_user)
         RETURNING id, session_version
       ),
       upgraded_current_session AS (
         UPDATE user_sessions
         SET session_version = (SELECT session_version FROM updated_user)
         WHERE token_hash = $4
           AND user_id = $1
           AND EXISTS (SELECT 1 FROM updated_user)
         RETURNING token_hash
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id IN (SELECT id FROM updated_user)
           AND ($4::text IS NULL OR token_hash <> $4)
         RETURNING token_hash
       )
       SELECT
         EXISTS (SELECT 1 FROM updated_user) AS user_updated,
         (SELECT session_version FROM updated_user) AS session_version,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes`,
      [ctx.user.id, verifiedPasswordHash, nextHash, ctx.tokenHash ?? null]
    );

    const row = cteRows[0];
    if (!row || row.user_updated !== true) {
      return clearSessionCookie(
        authJson({ error: "登录状态或凭据已变更，请重新登录" }, 401)
      );
    }

    const parsedVersion = Number(row.session_version);
    const minSessionVersion =
      Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
        ? parsedVersion
        : undefined;
    const deletedHashes = extractTokenHashes(row.token_hashes);

    if (ctx.tokenHash) {
      await deleteSessionCacheKeys([ctx.tokenHash]);
      await evictSessionCaches(
        deletedHashes.filter((h) => h !== ctx.tokenHash),
        {
          userId: ctx.user.id,
          minSessionVersion,
        }
      );
    } else {
      await evictSessionCaches(deletedHashes, {
        userId: ctx.user.id,
        minSessionVersion,
      });
    }

    return ctx.withRefreshedCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[me/password] POST failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
