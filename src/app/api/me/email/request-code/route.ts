import { NextRequest } from "next/server";
import { validateEmail } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  isEmailEnabled,
  parseJsonObject,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import { clearSessionCookie } from "@/lib/auth-session";
import {
  checkCurrentPasswordMatch,
  guardEmailSendRateLimits,
  guardSensitivePasswordRateLimit,
  invalidateVerificationCodeById,
  issueVerificationCode,
} from "@/lib/auth-verification";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  BIND_EMAIL_CODE_TTL_MINUTES,
  EmailDeliveryError,
  sendVerificationCodeEmail,
} from "@/lib/email-resend";

export const runtime = "nodejs";

/**
 * Request a 6-digit verification code to bind or rebind the Member's optional email.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  if (!isEmailEnabled()) {
    return authJson({ error: "邮箱功能暂未开启" }, 404);
  }

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return ctx.response;

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) {
    return authJson({ error: emailCheck.error }, 400);
  }

  // Enforce email + IP rate limits BEFORE touching Neon or running scrypt password checks.
  const rateLimitError = await guardEmailSendRateLimits(
    req,
    "bind_email",
    emailCheck.emailLower
  );
  if (rateLimitError) {
    return rateLimitError;
  }

  let sensitivePasswordRateLimitChecked = false;
  if (ctx.user.hasEmail) {
    const passwordRateLimitErr = await guardSensitivePasswordRateLimit(ctx.user.id);
    if (passwordRateLimitErr) {
      return passwordRateLimitErr;
    }
    sensitivePasswordRateLimitChecked = true;
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  let currentUser: Record<string, unknown> | undefined;
  try {
    const userRows = await db.query(
      `SELECT id, password_hash, email_lower
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [ctx.user.id]
    );
    currentUser = userRows[0];
  } catch (error) {
    console.error("[me/email/request-code] User lookup failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }

  if (!currentUser) {
    return clearSessionCookie(authJson({ error: "请先登录" }, 401));
  }

  // Rebind guard: already-bound accounts must verify currentPassword and choose a different email.
  if (currentUser.email_lower !== null && currentUser.email_lower !== undefined) {
    if (!sensitivePasswordRateLimitChecked) {
      const passwordRateLimitErr = await guardSensitivePasswordRateLimit(ctx.user.id);
      if (passwordRateLimitErr) {
        return passwordRateLimitErr;
      }
    }

    const passwordErr = await checkCurrentPasswordMatch(
      body.currentPassword,
      typeof currentUser.password_hash === "string"
        ? currentUser.password_hash
        : null
    );
    if (passwordErr) {
      return passwordErr;
    }

    if (
      String(currentUser.email_lower).trim().toLowerCase() ===
      emailCheck.emailLower
    ) {
      return authJson({ error: "新邮箱不能与当前邮箱相同" }, 400);
    }
  }

  let issuedCodeId: number | null = null;
  let code: string;
  try {
    const conflictRows = await db.query(
      `SELECT id
       FROM users
       WHERE email_lower = $1
         AND id <> $2
       LIMIT 1`,
      [emailCheck.emailLower, ctx.user.id]
    );
    if (conflictRows.length > 0) {
      return authJson({ error: "该邮箱已被其他账号使用" }, 409);
    }

    const issued = await issueVerificationCode(db, {
      purpose: "bind_email",
      userId: ctx.user.id,
      emailLower: emailCheck.emailLower,
      ttlMinutes: BIND_EMAIL_CODE_TTL_MINUTES,
    });
    issuedCodeId = issued.codeId;
    code = issued.code;
  } catch (error) {
    console.error("[me/email/request-code] DB failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }

  try {
    await sendVerificationCodeEmail({
      to: emailCheck.email,
      purpose: "bind_email",
      code,
      expiresMinutes: BIND_EMAIL_CODE_TTL_MINUTES,
    });
  } catch (error) {
    await invalidateVerificationCodeById(db, issuedCodeId);
    const message =
      error instanceof EmailDeliveryError
        ? error.message
        : "验证邮件暂时无法发送，请稍后再试";
    return authJson({ error: message }, 503);
  }

  return ctx.withRefreshedCookie(authJson({ ok: true }, 200));
}
