import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { redactConnectionStrings } from "./db-error";

export type VerificationCodePurpose = "bind_email" | "reset_password";

export const BIND_EMAIL_CODE_TTL_MINUTES = 10;
export const RESET_PASSWORD_CODE_TTL_MINUTES = 15;
export const VERIFICATION_CODE_MAX_ATTEMPTS = 5;
export const DEFAULT_RESEND_TIMEOUT_MS = 8_000;

const RESEND_EMAILS_URL = "https://api.resend.com/emails";
const CODE_SALT_BYTES = 16;
const CODE_HASH_BYTES = 32;
const HEX_RE = /^[0-9a-f]+$/i;

export const EMAIL_DELIVERY_UNAVAILABLE_MESSAGE = "验证邮件暂时无法发送，请稍后再试";

export class EmailDeliveryError extends Error {
  constructor(message = EMAIL_DELIVERY_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

export interface SendVerificationCodeEmailInput {
  to: string;
  purpose: VerificationCodePurpose;
  code: string;
  expiresMinutes: number;
  timeoutMs?: number;
}

function resolveResendTimeoutMs(override?: number): number {
  if (typeof override === "number" && Number.isFinite(override) && override > 0) {
    return Math.floor(override);
  }
  const envVal = Number(process.env.RESEND_TIMEOUT_MS);
  if (Number.isFinite(envVal) && envVal > 0) {
    return Math.floor(envVal);
  }
  return DEFAULT_RESEND_TIMEOUT_MS;
}

function buildVerificationEmailText(
  purpose: VerificationCodePurpose,
  code: string,
  expiresMinutes: number
): string {
  const actionLabel =
    purpose === "reset_password" ? "密码重置验证码" : "邮箱绑定验证码";
  return [
    `您的 Veil Gallery ${actionLabel}为：${code}`,
    "",
    `验证码将在 ${expiresMinutes} 分钟内有效，请勿向他人泄露。`,
    "如非本人操作，请忽略此邮件。",
  ].join("\n");
}

/**
 * Generate a cryptographically random 6-digit verification code (`000000`–`999999`).
 */
export function generateSixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * Hash a 6-digit verification code with a per-row 16-byte random salt and HMAC-SHA256.
 */
export function hashVerificationCode(code: string): string {
  const salt = randomBytes(CODE_SALT_BYTES);
  const digest = createHmac("sha256", salt).update(code, "utf8").digest();
  return `hmac-sha256$${salt.toString("hex")}$${digest.toString("hex")}`;
}

/**
 * Verify a candidate 6-digit code against a stored `hmac-sha256$...` hash in constant time.
 */
export function verifyVerificationCodeHash(
  code: string,
  storedHash: string
): boolean {
  if (!code || !storedHash) {
    return false;
  }

  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "hmac-sha256") {
    return false;
  }

  const saltHex = parts[1] ?? "";
  const digestHex = parts[2] ?? "";
  if (
    saltHex.length !== CODE_SALT_BYTES * 2 ||
    digestHex.length !== CODE_HASH_BYTES * 2 ||
    !HEX_RE.test(saltHex) ||
    !HEX_RE.test(digestHex)
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(digestHex, "hex");
  const actual = createHmac("sha256", salt).update(code, "utf8").digest();
  if (actual.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(actual, expected);
}

/**
 * Send a neutral plain-text 6-digit verification code email through Resend's HTTP endpoint.
 * Uses native `fetch` with a bounded `AbortSignal.timeout` and never exposes secrets in logs or thrown errors.
 */
export async function sendVerificationCodeEmail(
  input: SendVerificationCodeEmailInput
): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const emailFrom = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !emailFrom) {
    throw new EmailDeliveryError("邮箱功能暂未开启");
  }

  const timeoutMs = resolveResendTimeoutMs(input.timeoutMs);
  const text = buildVerificationEmailText(
    input.purpose,
    input.code,
    input.expiresMinutes
  );

  let res: Response;
  try {
    res = await fetch(RESEND_EMAILS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: emailFrom,
        to: [input.to],
        subject: "Veil Gallery 验证码",
        text,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const rawMsg =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(
      "[email-resend] Network error:",
      redactConnectionStrings(rawMsg, [apiKey])
    );
    throw new EmailDeliveryError();
  }

  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 200);
    } catch {
      detail = "";
    }
    console.error(
      `[email-resend] Upstream rejected (${res.status}):`,
      redactConnectionStrings(detail, [apiKey])
    );
    throw new EmailDeliveryError();
  }
}
