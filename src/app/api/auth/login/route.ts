import { NextRequest } from "next/server";
import { PASSWORD_MAX_LENGTH } from "@/lib/account-types";
import { verifyPasswordOrDummy } from "@/lib/auth-crypto";
import { getClientIp } from "@/lib/auth-csrf";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  SessionCreationRejectedError,
  applySessionCookie,
  createSession,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  checkAuthLoginIpRateLimit,
  checkAuthLoginUserRateLimit,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

/**
 * Authenticate a Member with username + password and issue a `vg_session` cookie.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  const ipRl = await checkAuthLoginIpRateLimit(getClientIp(req));
  if (!ipRl.allowed) {
    return authRateLimitResponse(ipRl, "登录尝试过多，请稍后再试");
  }

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  const rawUsername = body.username;
  const rawPassword = body.password;
  if (typeof rawUsername !== "string" || typeof rawPassword !== "string") {
    return authJson({ error: "请输入用户名和密码" }, 400);
  }

  const username = rawUsername.trim();
  if (!username || rawPassword.length === 0 || rawPassword.length > PASSWORD_MAX_LENGTH) {
    return authJson({ error: "请输入用户名和密码" }, 400);
  }

  const usernameLower = username.toLowerCase();
  const userRl = await checkAuthLoginUserRateLimit(usernameLower);
  if (!userRl.allowed) {
    return authRateLimitResponse(userRl, "账号临时保护中，请稍后再试");
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const rows = await db.query(
      `SELECT
         id,
         username,
         password_hash,
         role,
         must_change_password,
         disabled_at,
         session_version,
         email,
         email_verified_at,
         history_paused,
         created_at
       FROM users
       WHERE username_lower = $1
       LIMIT 1`,
      [usernameLower]
    );

    const row = rows[0] ?? null;
    const passwordOk = await verifyPasswordOrDummy(
      rawPassword,
      row ? String(row.password_hash ?? "") : null
    );
    if (!row || !passwordOk) {
      return authJson({ error: "用户名或密码错误" }, 401);
    }

    if (row.disabled_at != null) {
      return authJson({ error: "该账号已被停用" }, 403);
    }

    const user = mapUserRowToAuthUser(row);
    const parsedSessionVersion =
      row.session_version != null ? Number(row.session_version) : undefined;
    const expectedSessionVersion =
      parsedSessionVersion != null &&
      Number.isSafeInteger(parsedSessionVersion) &&
      parsedSessionVersion >= 1
        ? parsedSessionVersion
        : undefined;

    let session;
    try {
      session = await createSession(db, user, {
        expectedPasswordHash: String(row.password_hash ?? ""),
        expectedSessionVersion,
      });
    } catch (error) {
      if (error instanceof SessionCreationRejectedError) {
        const recheckRows = await db.query(
          `SELECT disabled_at FROM users WHERE id = $1 LIMIT 1`,
          [user.id]
        );
        if (recheckRows[0]?.disabled_at != null) {
          return authJson({ error: "该账号已被停用" }, 403);
        }
        return authJson({ error: "登录状态已变更，请重试" }, 401);
      }
      throw error;
    }

    const res = authJson({ user }, 200);
    return applySessionCookie(res, session.token);
  } catch (error) {
    console.error("[auth/login] Failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
