import type { NextResponse } from "next/server";
import { PASSWORD_MAX_LENGTH } from "./account-types";
import { verifyPassword } from "./auth-crypto";
import { getClientIp } from "./auth-csrf";
import {
  authJson,
  authRateLimitResponse,
  requireAccountDb,
} from "./auth-http";
import { clearSessionCookie } from "./auth-session";
import type { DbClient } from "./db";
import { isPgUniqueViolation, sanitizeDbErrorMessage } from "./db-error";
import {
  generateSixDigitCode,
  hashVerificationCode,
  VERIFICATION_CODE_MAX_ATTEMPTS,
  type VerificationCodePurpose,
  verifyVerificationCodeHash,
} from "./email-resend";
import {
  checkAuthEmailCooldownRateLimit,
  checkAuthEmailHourEmailRateLimit,
  checkAuthEmailHourIpRateLimit,
  checkMeSensitivePasswordRateLimit,
} from "./rate-limit";

export const INVALID_CODE_MESSAGE = "验证码无效或已过期，请重新获取";
export const WRONG_CODE_MESSAGE = "验证码错误";
export const CODE_LOCKED_MESSAGE = "尝试次数过多，请重新获取验证码";

export { isPgUniqueViolation };

/**
 * Enforce per-account rate limit (10 / 900s) before querying Postgres or running scrypt
 * on sensitive current-password mutations (`POST /api/me/password`, `DELETE /api/me/account`,
 * `DELETE /api/me/email`, `POST /api/me/email/request-code` rebind).
 */
export async function guardSensitivePasswordRateLimit(
  userId: number
): Promise<NextResponse | null> {
  const rl = await checkMeSensitivePasswordRateLimit(userId);
  if (!rl.allowed) {
    return authRateLimitResponse(rl, "密码校验尝试过多，请稍后再试");
  }
  return null;
}

/**
 * Validate `currentPassword` input and verify it against `storedHash`.
 * Returns `400` when missing/empty or `403` when mismatched.
 */
export async function checkCurrentPasswordMatch(
  rawPassword: unknown,
  storedHash: string | null | undefined
): Promise<NextResponse | null> {
  if (typeof rawPassword !== "string" || rawPassword.length === 0) {
    return authJson({ error: "请输入当前密码" }, 400);
  }
  if (rawPassword.length > PASSWORD_MAX_LENGTH || !storedHash) {
    return authJson({ error: "当前密码不正确" }, 403);
  }
  const ok = await verifyPassword(rawPassword, storedHash);
  if (!ok) {
    return authJson({ error: "当前密码不正确" }, 403);
  }
  return null;
}

export type VerifyCurrentPasswordResult =
  | {
      ok: true;
      db: DbClient;
      passwordHash: string;
      role: string;
      mustChangePassword: boolean;
    }
  | { ok: false; response: NextResponse };

/**
 * Validate `currentPassword`, enforce per-account sensitive-password rate limits,
 * load the authoritative user row, reject missing/disabled (and optionally admin)
 * accounts, and verify the password against the stored scrypt hash.
 */
export async function verifyAuthenticatedCurrentPassword(
  userId: number,
  rawCurrentPassword: unknown,
  options?: {
    includeMustChangePassword?: boolean;
    rejectAdminResponse?: () => NextResponse;
  }
): Promise<VerifyCurrentPasswordResult> {
  if (typeof rawCurrentPassword !== "string" || rawCurrentPassword.length === 0) {
    return { ok: false, response: authJson({ error: "请输入当前密码" }, 400) };
  }

  const rateLimitErr = await guardSensitivePasswordRateLimit(userId);
  if (rateLimitErr) {
    return { ok: false, response: rateLimitErr };
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) {
    return { ok: false, response: dbResult.response };
  }
  const { db } = dbResult;

  const selectColumns = options?.includeMustChangePassword
    ? "password_hash, must_change_password, disabled_at"
    : options?.rejectAdminResponse
      ? "password_hash, role, disabled_at"
      : "id, password_hash, disabled_at";

  const rows = await db.query(
    `SELECT ${selectColumns}
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );
  const currentUser = rows[0];
  if (!currentUser || currentUser.disabled_at != null) {
    return {
      ok: false,
      response: clearSessionCookie(authJson({ error: "请先登录" }, 401)),
    };
  }
  if (options?.rejectAdminResponse && currentUser.role === "admin") {
    return { ok: false, response: options.rejectAdminResponse() };
  }

  const passwordHash =
    typeof currentUser.password_hash === "string"
      ? currentUser.password_hash
      : null;
  const passwordErr = await checkCurrentPasswordMatch(
    rawCurrentPassword,
    passwordHash
  );
  if (passwordErr) {
    return { ok: false, response: passwordErr };
  }

  return {
    ok: true,
    db,
    passwordHash: passwordHash!,
    role: String(currentUser.role ?? "member"),
    mustChangePassword: Boolean(currentUser.must_change_password),
  };
}

/**
 * Enforce email cooldown (1/60s), per-email hourly (5/3600s), and per-IP hourly (10/3600s)
 * rate limits BEFORE touching target-email lookups in Neon.
 */
export async function guardEmailSendRateLimits(
  req: Request,
  purpose: VerificationCodePurpose,
  emailLower: string
): Promise<NextResponse | null> {
  const cooldownRl = await checkAuthEmailCooldownRateLimit(purpose, emailLower);
  if (!cooldownRl.allowed) {
    return authRateLimitResponse(cooldownRl, "验证码发送过于频繁，请稍后再试");
  }

  const emailHourRl = await checkAuthEmailHourEmailRateLimit(emailLower);
  if (!emailHourRl.allowed) {
    return authRateLimitResponse(
      emailHourRl,
      "该邮箱请求验证码次数已达上限，请稍后再试"
    );
  }

  const ipHourRl = await checkAuthEmailHourIpRateLimit(getClientIp(req));
  if (!ipHourRl.allowed) {
    return authRateLimitResponse(ipHourRl, "验证码请求过于频繁，请稍后再试");
  }

  return null;
}

/**
 * Invalidate prior unconsumed codes for `(userId, purpose)` and insert a newly hashed 6-digit code
 * in a single atomic CTE statement.
 */
export async function issueVerificationCode(
  db: DbClient,
  input: {
    purpose: VerificationCodePurpose;
    userId: number;
    emailLower: string;
    ttlMinutes: number;
  }
): Promise<{ codeId: number | null; code: string }> {
  const code = generateSixDigitCode();
  const codeHash = hashVerificationCode(code);
  const expiresAt = new Date(
    Date.now() + input.ttlMinutes * 60 * 1000
  ).toISOString();

  const sql = `WITH locked_user AS (
       SELECT id
       FROM users
       WHERE id = $1
       FOR UPDATE
     ),
     inv AS (
       UPDATE verification_codes
       SET consumed_at = NOW()
       WHERE user_id = $1
         AND purpose = $2
         AND consumed_at IS NULL
         AND EXISTS (SELECT 1 FROM locked_user)
       RETURNING id
     )
     INSERT INTO verification_codes (purpose, user_id, target_email_lower, code_hash, expires_at)
     SELECT $2, locked_user.id, $3, $4, $5::timestamptz
     FROM locked_user
     CROSS JOIN (SELECT COUNT(*) AS invalidated_count FROM inv) AS _inv_done
     RETURNING id`;
  const params = [
    input.userId,
    input.purpose,
    input.emailLower,
    codeHash,
    expiresAt,
  ];

  let rows: Record<string, unknown>[];
  try {
    rows = await db.query(sql, params);
  } catch (error) {
    if (!isPgUniqueViolation(error)) {
      throw error;
    }
    rows = await db.query(sql, params);
  }

  const rawId = rows[0]?.id;
  const parsedId = Number(rawId);
  const codeId =
    Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : null;

  return { codeId, code };
}

/**
 * Best-effort invalidation of an un-delivered verification code when upstream email fails.
 */
export async function invalidateVerificationCodeById(
  db: DbClient,
  codeId: number | null
): Promise<void> {
  if (!codeId) return;
  try {
    await db.query(
      `UPDATE verification_codes
       SET consumed_at = NOW()
       WHERE id = $1
         AND consumed_at IS NULL`,
      [codeId]
    );
  } catch (error) {
    console.warn(
      "[auth-verification] Failed to invalidate undelivered code:",
      sanitizeDbErrorMessage(error)
    );
  }
}

export type VerifyCodeResult =
  | { ok: true; codeId: number }
  | { ok: false; locked: boolean; error: string };

/**
 * Validate a candidate 6-digit verification code against the latest unconsumed row for
 * `(userId, purpose, emailLower)`. Increments `attempts` on mismatch and locks at 5.
 */
export async function verifyVerificationCode(
  db: DbClient,
  input: {
    purpose: VerificationCodePurpose;
    userId: number;
    emailLower: string;
    code: string;
  }
): Promise<VerifyCodeResult> {
  const rows = await db.query(
    `SELECT id, code_hash, attempts, expires_at
     FROM verification_codes
     WHERE user_id = $1
       AND purpose = $2
       AND target_email_lower = $3
       AND consumed_at IS NULL
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [input.userId, input.purpose, input.emailLower]
  );

  const row = rows[0];
  if (!row) {
    return { ok: false, locked: false, error: INVALID_CODE_MESSAGE };
  }

  const codeId = Number(row.id);
  const attempts = Number(row.attempts ?? 0);
  const expiresAtMs =
    row.expires_at instanceof Date
      ? row.expires_at.getTime()
      : Date.parse(String(row.expires_at ?? ""));

  if (
    !Number.isSafeInteger(codeId) ||
    codeId <= 0 ||
    !Number.isFinite(expiresAtMs) ||
    expiresAtMs <= Date.now() ||
    attempts >= VERIFICATION_CODE_MAX_ATTEMPTS
  ) {
    return { ok: false, locked: false, error: INVALID_CODE_MESSAGE };
  }

  const matched = verifyVerificationCodeHash(
    input.code,
    String(row.code_hash ?? "")
  );

  if (!matched) {
    const incRows = await db.query(
      `UPDATE verification_codes
       SET attempts = attempts + 1,
           consumed_at = CASE WHEN attempts + 1 >= $2 THEN NOW() ELSE consumed_at END
       WHERE id = $1
         AND consumed_at IS NULL
       RETURNING attempts`,
      [codeId, VERIFICATION_CODE_MAX_ATTEMPTS]
    );
    const nextAttempts = Number(incRows[0]?.attempts ?? attempts + 1);
    const locked = nextAttempts >= VERIFICATION_CODE_MAX_ATTEMPTS;
    return {
      ok: false,
      locked,
      error: locked ? CODE_LOCKED_MESSAGE : WRONG_CODE_MESSAGE,
    };
  }

  return { ok: true, codeId };
}

/**
 * Atomically mark a verified code consumed (`AND consumed_at IS NULL RETURNING id`)
 * to prevent concurrent replay races.
 */
export async function consumeVerificationCode(
  db: DbClient,
  codeId: number
): Promise<boolean> {
  const rows = await db.query(
    `UPDATE verification_codes
     SET consumed_at = NOW()
     WHERE id = $1
       AND consumed_at IS NULL
       AND expires_at > NOW()
       AND attempts < $2
     RETURNING id`,
    [codeId, VERIFICATION_CODE_MAX_ATTEMPTS]
  );
  return rows.length > 0;
}
