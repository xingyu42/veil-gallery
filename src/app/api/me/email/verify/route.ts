import { NextRequest } from "next/server";
import { validateEmail, validateVerificationCode } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  isEmailEnabled,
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
  INVALID_CODE_MESSAGE,
  verifyVerificationCode,
} from "@/lib/auth-verification";
import { isPgUniqueViolation, sanitizeDbErrorMessage } from "@/lib/db-error";
import { VERIFICATION_CODE_MAX_ATTEMPTS } from "@/lib/email-resend";

export const runtime = "nodejs";

/**
 * Verify a 6-digit `bind_email` code and atomically bind or rebind the Member's email.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  if (!isEmailEnabled()) {
    return authJson({ error: "邮箱功能暂未开启" }, 404);
  }

  const ctx = await requireMemberContext(req, {
    requireDb: false,
    authoritative: true,
  });
  if (!ctx.ok) return ctx.response;

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) {
    return authJson({ error: emailCheck.error }, 400);
  }

  const codeCheck = validateVerificationCode(body.code);
  if (!codeCheck.ok) {
    return authJson({ error: codeCheck.error }, 400);
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const verification = await verifyVerificationCode(db, {
      purpose: "bind_email",
      userId: ctx.user.id,
      emailLower: emailCheck.emailLower,
      code: codeCheck.code,
    });
    if (!verification.ok) {
      return authJson(
        { error: verification.error },
        verification.locked ? 429 : 400
      );
    }

    const cteRows = await db.query(
      `WITH conflict AS (
         SELECT 1 AS hit
         FROM users
         WHERE email_lower = $3
           AND id <> $1
         LIMIT 1
       ),
       target_user AS (
         SELECT id
         FROM users
         WHERE id = $1
           AND disabled_at IS NULL
         FOR UPDATE
       ),
       consumed AS (
         UPDATE verification_codes
         SET consumed_at = NOW()
         WHERE id = $4
           AND user_id = $1
           AND consumed_at IS NULL
           AND expires_at > NOW()
           AND attempts < $5
           AND EXISTS (SELECT 1 FROM target_user)
           AND NOT EXISTS (SELECT 1 FROM conflict)
         RETURNING id
       ),
       updated_user AS (
         UPDATE users
         SET email = $2,
             email_lower = $3,
             email_verified_at = NOW(),
             updated_at = NOW()
         WHERE id IN (SELECT id FROM target_user)
           AND EXISTS (SELECT 1 FROM consumed)
           AND NOT EXISTS (SELECT 1 FROM conflict)
         RETURNING id, username, role, must_change_password, email, email_lower, email_verified_at, history_paused, created_at
       ),
       expired_old_codes AS (
         UPDATE verification_codes
         SET consumed_at = NOW()
         WHERE user_id = $1
           AND purpose IN ('reset_password', 'bind_email')
           AND consumed_at IS NULL
           AND id <> $4
           AND EXISTS (SELECT 1 FROM updated_user)
         RETURNING id
       )
       SELECT
         EXISTS (SELECT 1 FROM conflict) AS has_conflict,
         EXISTS (SELECT 1 FROM target_user) AS has_user,
         EXISTS (SELECT 1 FROM consumed) AS code_consumed,
         u.id,
         u.username,
         u.role,
         u.must_change_password,
         u.email,
         u.email_lower,
         u.email_verified_at,
         u.history_paused,
         u.created_at
       FROM (SELECT 1) AS _
       LEFT JOIN updated_user u ON TRUE`,
      [
        ctx.user.id,
        emailCheck.email,
        emailCheck.emailLower,
        verification.codeId,
        VERIFICATION_CODE_MAX_ATTEMPTS,
      ]
    );

    const row = cteRows[0];
    if (!row || row.has_user === false) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }
    if (row.has_conflict) {
      return authJson({ error: "该邮箱已被其他账号使用" }, 409);
    }
    if (!row.code_consumed || row.id == null) {
      return authJson({ error: INVALID_CODE_MESSAGE }, 400);
    }

    const user = mapUserRowToAuthUser(row);
    await invalidateUserSessionCaches(db, user.id);

    return ctx.withRefreshedCookie(authJson({ user }, 200));
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      return authJson({ error: "该邮箱已被其他账号使用" }, 409);
    }
    console.error("[me/email/verify] POST failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
