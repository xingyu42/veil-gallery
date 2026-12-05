import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardSameOrigin,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  clearSessionCookie,
  getSession,
  revokeAllUserSessions,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Revoke every active session for the signed-in Member and clear `vg_session`.
 */
export async function POST(req: NextRequest) {
  const originError = guardSameOrigin(req);
  if (originError) return originError;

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

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    await revokeAllUserSessions(db, session.user.id);
    return clearSessionCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[auth/logout-all] Failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
