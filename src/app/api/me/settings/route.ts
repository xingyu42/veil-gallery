import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  invalidateUserSessionCaches,
  mapUserRowToAuthUser,
} from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Update Member privacy preferences (e.g. `historyPaused`) and evict
 * every cached Redis session for this Member so all devices refresh immediately.
 */
export async function PATCH(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return ctx.response;

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }
  if (typeof body.historyPaused !== "boolean") {
    return authJson({ error: "请求参数无效" }, 400);
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const rows = await db.query(
      `UPDATE users
       SET history_paused = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, username, role, must_change_password, email, email_lower, email_verified_at, history_paused, created_at`,
      [ctx.user.id, body.historyPaused]
    );

    if (rows.length === 0) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const user = mapUserRowToAuthUser(rows[0]!);
    await invalidateUserSessionCaches(db, user.id);

    return ctx.withRefreshedCookie(authJson({ user }, 200));
  } catch (error) {
    console.error("[me/settings] PATCH failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
