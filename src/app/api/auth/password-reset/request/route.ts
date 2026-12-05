import { NextRequest } from "next/server";
import { validateEmail } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  isEmailEnabled,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  guardEmailSendRateLimits,
  invalidateVerificationCodeById,
  issueVerificationCode,
} from "@/lib/auth-verification";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  EmailDeliveryError,
  RESET_PASSWORD_CODE_TTL_MINUTES,
  sendVerificationCodeEmail,
} from "@/lib/email-resend";

export const runtime = "nodejs";

const RESET_REQUEST_UNIFORM_MESSAGE =
  "如果该邮箱已绑定账号，验证码已发送，请查收";

/**
 * Request a password-reset 6-digit verification code.
 * Runs IP and email Redis rate limits BEFORE querying `users` and always returns
 * a uniform 200 response for non-existent emails to prevent email enumeration.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  if (!isEmailEnabled()) {
    return authJson({ error: "邮箱找回暂未开启" }, 404);
  }

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  const emailCheck = validateEmail(body.email);
  if (!emailCheck.ok) {
    return authJson({ error: emailCheck.error }, 400);
  }

  // Enforce cooldown & hourly limits BEFORE touching Neon to eliminate enumeration side-channels.
  const rateLimitError = await guardEmailSendRateLimits(
    req,
    "reset_password",
    emailCheck.emailLower
  );
  if (rateLimitError) {
    return rateLimitError;
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  let userId: number | null = null;
  let toEmail = emailCheck.email;
  let issuedCodeId: number | null = null;
  let code: string | null = null;

  try {
    const userRows = await db.query(
      `SELECT id, email
       FROM users
       WHERE email_lower = $1
         AND email_verified_at IS NOT NULL
       LIMIT 1`,
      [emailCheck.emailLower]
    );

    const userRow = userRows[0];
    if (!userRow) {
      return authJson(
        { ok: true, message: RESET_REQUEST_UNIFORM_MESSAGE },
        200
      );
    }

    const parsedUserId = Number(userRow.id);
    if (!Number.isSafeInteger(parsedUserId) || parsedUserId <= 0) {
      return authJson(
        { ok: true, message: RESET_REQUEST_UNIFORM_MESSAGE },
        200
      );
    }
    userId = parsedUserId;
    if (typeof userRow.email === "string" && userRow.email.trim()) {
      toEmail = userRow.email.trim();
    }

    const issued = await issueVerificationCode(db, {
      purpose: "reset_password",
      userId,
      emailLower: emailCheck.emailLower,
      ttlMinutes: RESET_PASSWORD_CODE_TTL_MINUTES,
    });
    issuedCodeId = issued.codeId;
    code = issued.code;
  } catch (error) {
    console.error(
      "[auth/password-reset/request] DB failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }

  try {
    await sendVerificationCodeEmail({
      to: toEmail,
      purpose: "reset_password",
      code,
      expiresMinutes: RESET_PASSWORD_CODE_TTL_MINUTES,
    });
  } catch (error) {
    await invalidateVerificationCodeById(db, issuedCodeId);
    const message =
      error instanceof EmailDeliveryError
        ? error.message
        : "验证邮件暂时无法发送，请稍后再试";
    return authJson({ error: message }, 503);
  }

  return authJson({ ok: true, message: RESET_REQUEST_UNIFORM_MESSAGE }, 200);
}
