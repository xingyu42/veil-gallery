import { NextRequest } from "next/server";
import { validatePassword } from "@/lib/account-types";
import { hashPassword } from "@/lib/auth-crypto";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  applySessionCookie,
  clearSessionCookie,
  getSession,
  revokeAllUserSessions,
  revokeOtherUserSessions,
} from "@/lib/auth-session";
import { checkCurrentPasswordMatch } from "@/lib/auth-verification";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Change the signed-in Member's password after verifying `currentPassword`,
 * revoking all other device sessions while keeping the current session logged in.
 */
export async function POST(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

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

  if (typeof body.currentPassword !== "string" || body.currentPassword.length === 0) {
    return authJson({ error: "请输入当前密码" }, 400);
  }

  const newPasswordCheck = validatePassword(body.newPassword);
  if (!newPasswordCheck.ok) {
    return authJson({ error: newPasswordCheck.error }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const rows = await db.query(
      `SELECT password_hash
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [session.user.id]
    );
    const currentUser = rows[0];
    if (!currentUser) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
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

    const nextHash = await hashPassword(newPasswordCheck.password);
    await db.query(
      `UPDATE users
       SET password_hash = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [session.user.id, nextHash]
    );

    if (session.tokenHash) {
      await revokeOtherUserSessions(db, session.user.id, session.tokenHash);
    } else {
      await revokeAllUserSessions(db, session.user.id);
    }

    const res = authJson({ ok: true }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/password] POST failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
