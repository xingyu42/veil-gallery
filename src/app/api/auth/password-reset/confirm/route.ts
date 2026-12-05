import { NextRequest } from "next/server";
import {
  validateEmail,
  validatePassword,
  validateVerificationCode,
} from "@/lib/account-types";
import { hashPassword } from "@/lib/auth-crypto";
import { getClientIp } from "@/lib/auth-csrf";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardJsonMutation,
  isEmailEnabled,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  evictSessionCaches,
  readSessionTokenFromRequest,
} from "@/lib/auth-session";
import {
  INVALID_CODE_MESSAGE,
  verifyVerificationCode,
} from "@/lib/auth-verification";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { VERIFICATION_CODE_MAX_ATTEMPTS } from "@/lib/email-resend";
import { checkAuthLoginIpRateLimit } from "@/lib/rate-limit";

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
 * Confirm a password reset with `{ email, code, newPassword }`, update `password_hash`,
 * revoke ALL sessions in Neon & Redis, and clear `vg_session` if present.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  if (!isEmailEnabled()) {
    return authJson({ error: "邮箱找回暂未开启" }, 404);
  }

  const ipRl = await checkAuthLoginIpRateLimit(getClientIp(req));
  if (!ipRl.allowed) {
    return authRateLimitResponse(ipRl, "操作过于频繁，请稍后再试");
  }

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

  const passwordCheck = validatePassword(body.newPassword);
  if (!passwordCheck.ok) {
    return authJson({ error: passwordCheck.error }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const userRows = await db.query(
      `SELECT id
       FROM users
       WHERE email_lower = $1
         AND email_verified_at IS NOT NULL
         AND disabled_at IS NULL
       LIMIT 1`,
      [emailCheck.emailLower]
    );
    const userId = Number(userRows[0]?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return authJson({ error: INVALID_CODE_MESSAGE }, 400);
    }

    const verification = await verifyVerificationCode(db, {
      purpose: "reset_password",
      userId,
      emailLower: emailCheck.emailLower,
      code: codeCheck.code,
    });
    if (!verification.ok) {
      if (verification.locked) {
        return authJson({ error: verification.error }, 429);
      }
      return authJson({ error: INVALID_CODE_MESSAGE }, 400);
    }

    const nextHash = await hashPassword(passwordCheck.password);
    const cteRows = await db.query(
      `WITH locked_user AS (
         SELECT id
         FROM users
         WHERE id = $2
           AND email_lower = $5
           AND email_verified_at IS NOT NULL
           AND disabled_at IS NULL
         FOR UPDATE
       ),
       consumed AS (
         UPDATE verification_codes
         SET consumed_at = NOW()
         WHERE id = $1
           AND user_id = $2
           AND target_email_lower = $5
           AND consumed_at IS NULL
           AND expires_at > NOW()
           AND attempts < $4
           AND EXISTS (SELECT 1 FROM locked_user)
         RETURNING id
       ),
       updated_user AS (
         UPDATE users
         SET password_hash = $3,
             must_change_password = FALSE,
             session_version = session_version + 1,
             updated_at = NOW()
         WHERE id IN (SELECT id FROM locked_user)
           AND EXISTS (SELECT 1 FROM consumed)
         RETURNING id, session_version
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions
         WHERE user_id IN (SELECT id FROM updated_user)
         RETURNING token_hash
       )
       SELECT
         EXISTS (SELECT 1 FROM consumed) AS code_consumed,
         EXISTS (SELECT 1 FROM updated_user) AS user_updated,
         (SELECT session_version FROM updated_user) AS session_version,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes`,
      [
        verification.codeId,
        userId,
        nextHash,
        VERIFICATION_CODE_MAX_ATTEMPTS,
        emailCheck.emailLower,
      ]
    );
    const cteRow = cteRows[0];
    if (!cteRow?.code_consumed || !cteRow?.user_updated) {
      return authJson({ error: INVALID_CODE_MESSAGE }, 400);
    }

    const parsedVersion = Number(cteRow.session_version);
    const minSessionVersion =
      Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
        ? parsedVersion
        : undefined;
    const tokenHashes = extractTokenHashes(cteRow.token_hashes);

    await evictSessionCaches(tokenHashes, {
      userId,
      minSessionVersion,
    });

    const res = authJson({ ok: true }, 200);
    if (readSessionTokenFromRequest(req)) {
      clearSessionCookie(res);
    }
    return res;
  } catch (error) {
    console.error(
      "[auth/password-reset/confirm] POST failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}
