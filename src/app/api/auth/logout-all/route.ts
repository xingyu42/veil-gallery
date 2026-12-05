import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardSameOrigin,
  requireMemberContext,
} from "@/lib/auth-http";
import {
  clearSessionCookie,
  revokeAllUserSessions,
} from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Revoke every active session for the signed-in Member and clear `vg_session`.
 */
export async function POST(req: NextRequest) {
  const originError = guardSameOrigin(req);
  if (originError) return originError;

  const ctx = await requireMemberContext(req, { authoritative: true });
  if (!ctx.ok) return ctx.response;

  try {
    await revokeAllUserSessions(ctx.db, ctx.user.id);
    return clearSessionCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[auth/logout-all] Failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
