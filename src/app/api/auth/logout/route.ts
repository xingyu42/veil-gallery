import { NextRequest } from "next/server";
import { hashSessionToken } from "@/lib/auth-crypto";
import {
  authJson,
  authUnavailableResponse,
  guardSameOrigin,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  readSessionTokenFromRequest,
  revokeSessionByHash,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Revoke the current session (if present) in Neon + Redis and clear `vg_session`.
 */
export async function POST(req: NextRequest) {
  const originError = guardSameOrigin(req);
  if (originError) return originError;

  const rawToken = readSessionTokenFromRequest(req);
  if (!rawToken) {
    return clearSessionCookie(authJson({ ok: true }, 200));
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    await revokeSessionByHash(db, hashSessionToken(rawToken));
    return clearSessionCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[auth/logout] Failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
