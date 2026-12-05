/**
 * Pure client-safe account types, validation rules, and user-facing copy.
 * Must NEVER import Node builtins or server-only modules.
 */

export interface AuthUser {
  id: number;
  username: string;
  hasEmail: boolean;
  emailMasked: string | null;
  historyPaused: boolean;
  createdAt: string;
}

export interface AuthMeResponse {
  authenticated: boolean;
  emailEnabled: boolean;
  user: AuthUser | null;
}

export interface PendingInteractionAction {
  type: "bookmark" | "like";
  galleryId: number;
}

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 24;
export const USERNAME_PATTERN = /^[a-zA-Z0-9_-]{3,24}$/;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export const VERIFICATION_CODE_PATTERN = /^\d{6}$/;

export const RESERVED_USERNAME_PREFIXES = [
  "admin",
  "root",
  "system",
  "veil",
] as const;

export const RESERVED_USERNAMES = [
  "admin",
  "administrator",
  "root",
  "system",
  "null",
  "undefined",
  "veil",
  "moderator",
  "support",
  "official",
] as const;

export const ACCOUNT_UNAVAILABLE_MESSAGE = "账号服务暂时繁忙，请稍后再试";
export const UNBOUND_EMAIL_WARNING =
  "无需绑定邮箱即可注册；未绑定邮箱将无法找回密码，可在登录后前往账号设置补充";

export type ValidationResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

/**
 * Check whether a lowercased username matches any reserved exact name or prefix.
 */
export function isReservedUsername(usernameLower: string): boolean {
  if ((RESERVED_USERNAMES as readonly string[]).includes(usernameLower)) {
    return true;
  }
  return RESERVED_USERNAME_PREFIXES.some((prefix) =>
    usernameLower.startsWith(prefix)
  );
}

/**
 * Trim and validate a Member username (3-24 ASCII letters, digits, `_`, `-`).
 */
export function validateUsername(
  raw: unknown
): ValidationResult<{ username: string; usernameLower: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的用户名" };
  }
  const username = raw.trim();
  if (!USERNAME_PATTERN.test(username)) {
    return {
      ok: false,
      error: "用户名需为 3–24 位字母、数字、下划线或连字符",
    };
  }
  const usernameLower = username.toLowerCase();
  if (isReservedUsername(usernameLower)) {
    return { ok: false, error: "该用户名不可用，请更换其他用户名" };
  }
  return { ok: true, username, usernameLower };
}

/**
 * Validate a Member password (8-128 chars) without trimming spaces.
 */
export function validatePassword(
  raw: unknown
): ValidationResult<{ password: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的密码" };
  }
  if (raw.length < PASSWORD_MIN_LENGTH || raw.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: "密码长度需在 8–128 位之间" };
  }
  return { ok: true, password: raw };
}

/**
 * Trim and validate a standard email address.
 */
export function validateEmail(
  raw: unknown
): ValidationResult<{ email: string; emailLower: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const email = raw.trim();
  if (email.length < 5 || email.length > 254 || /\s/.test(email)) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  if (
    local.length > 64 ||
    local.startsWith(".") ||
    local.endsWith(".") ||
    local.includes("..")
  ) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  const domainLabels = domain.split(".");
  if (
    domainLabels.length < 2 ||
    domainLabels.some(
      (label) =>
        label.length === 0 ||
        label.startsWith("-") ||
        label.endsWith("-") ||
        !/^[a-zA-Z0-9-]+$/.test(label)
    ) ||
    domainLabels[domainLabels.length - 1]!.length < 2
  ) {
    return { ok: false, error: "请输入有效的邮箱地址" };
  }
  return { ok: true, email, emailLower: email.toLowerCase() };
}

/**
 * Trim and validate a 6-digit numeric verification code.
 */
export function validateVerificationCode(
  raw: unknown
): ValidationResult<{ code: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "请输入 6 位数字验证码" };
  }
  const code = raw.trim();
  if (!VERIFICATION_CODE_PATTERN.test(code)) {
    return { ok: false, error: "请输入 6 位数字验证码" };
  }
  return { ok: true, code };
}
