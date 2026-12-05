import { NextRequest } from "next/server";
import { validateEmail, validateVerificationCode } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  isEmailEnabled,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  applySessionCookie,
  clearSessionCookie,
  getSession,
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import {
  consumeVerificationCode,
  INVALID_CODE_MESSAGE,
  isPgUniqueViolation,
  verifyVerificationCode,
} from "@/lib/auth-verification";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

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

  let session;
  try {
    session = await getSession(req);
  } catch (error) {
    if (error instanceof AccountDbUnavailableError) {
      return authUnavailableResponse();
    }
    return authUnavailableResponse();
  }

  if (!session.user) {
    return authJson({ error: "请先登录" }, 401);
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

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const verification = await verifyVerificationCode(db, {
      purpose: "bind_email",
      userId: session.user.id,
      emailLower: emailCheck.emailLower,
      code: codeCheck.code,
    });
    if (!verification.ok) {
      return authJson({ error: verification.error }, 400);
    }

    const conflictRows = await db.query(
      `SELECT id
       FROM users
       WHERE email_lower = $1
         AND id <> $2
       LIMIT 1`,
      [emailCheck.emailLower, session.user.id]
    );
    if (conflictRows.length > 0) {
      return authJson({ error: "该邮箱已被其他账号使用" }, 409);
    }

    const consumed = await consumeVerificationCode(db, verification.codeId);
    if (!consumed) {
      return authJson({ error: INVALID_CODE_MESSAGE }, 400);
    }

    const userRows = await db.query(
      `UPDATE users
       SET email = $2,
           email_lower = $3,
           email_verified_at = NOW(),
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, username, email, email_lower, email_verified_at, history_paused, created_at`,
      [session.user.id, emailCheck.email, emailCheck.emailLower]
    );

    if (userRows.length === 0) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const user = mapUserRowToAuthUser(userRows[0]!);
    await invalidateUserSessionCaches(db, user.id);

    const res = authJson({ user }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      return authJson({ error: "该邮箱已被其他账号使用" }, 409);
    }
    console.error("[me/email/verify] POST failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
