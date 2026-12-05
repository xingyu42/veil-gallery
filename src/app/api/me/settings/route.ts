import { NextRequest } from "next/server";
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
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Update Member privacy preferences (e.g. `historyPaused`) and evict
 * every cached Redis session for this Member so all devices refresh immediately.
 */
export async function PATCH(req: NextRequest) {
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
  if (typeof body.historyPaused !== "boolean") {
    return authJson({ error: "请求参数无效" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const rows = await db.query(
      `UPDATE users
       SET history_paused = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, username, email, email_lower, email_verified_at, history_paused, created_at`,
      [session.user.id, body.historyPaused]
    );

    if (rows.length === 0) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const user = mapUserRowToAuthUser(rows[0]!);
    await invalidateUserSessionCaches(db, user.id);

    const res = authJson({ user }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/settings] PATCH failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
