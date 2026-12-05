import { NextRequest } from "next/server";
import { validatePassword, validateUsername } from "@/lib/account-types";
import { hashPassword } from "@/lib/auth-crypto";
import { getClientIp } from "@/lib/auth-csrf";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  applySessionCookie,
  createSession,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { checkAuthRegisterRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

function isPgUniqueViolation(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      (error as { code?: unknown }).code === "23505"
  );
}

/**
 * Register a new Member account with username and password (no email required).
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  const rl = await checkAuthRegisterRateLimit(getClientIp(req));
  if (!rl.allowed) {
    return authRateLimitResponse(rl, "注册过于频繁，请稍后再试");
  }

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  const usernameResult = validateUsername(body.username);
  if (!usernameResult.ok) {
    return authJson({ error: usernameResult.error }, 400);
  }

  const passwordResult = validatePassword(body.password);
  if (!passwordResult.ok) {
    return authJson({ error: passwordResult.error }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const passwordHash = await hashPassword(passwordResult.password);
    const rows = await db.query(
      `INSERT INTO users (username, username_lower, password_hash)
       VALUES ($1, $2, $3)
       ON CONFLICT (username_lower) DO NOTHING
       RETURNING id, username, email, email_verified_at, history_paused, created_at`,
      [usernameResult.username, usernameResult.usernameLower, passwordHash]
    );

    if (rows.length === 0) {
      return authJson({ error: "该用户名已被使用" }, 409);
    }

    const user = mapUserRowToAuthUser(rows[0]!);
    const session = await createSession(db, user);
    const res = authJson({ user }, 201);
    return applySessionCookie(res, session.token);
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      return authJson({ error: "该用户名已被使用" }, 409);
    }
    console.error("[auth/register] Failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
