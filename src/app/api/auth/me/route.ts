import { NextRequest } from "next/server";
import type { AuthMeResponse } from "@/lib/account-types";
import { authJson, authUnavailableResponse, isEmailEnabled } from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  applySessionCookie,
  getSession,
} from "@/lib/auth-session";

export const runtime = "nodejs";

/**
 * Return the current Member session (or Visitor defaults) without DB queries when no cookie is present.
 */
export async function GET(req: NextRequest) {
  const emailEnabled = isEmailEnabled();

  try {
    const session = await getSession(req);
    const payload: AuthMeResponse = {
      authenticated: session.user !== null,
      emailEnabled,
      user: session.user,
    };
    const res = authJson(payload, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    if (error instanceof AccountDbUnavailableError) {
      return authUnavailableResponse();
    }
    return authUnavailableResponse();
  }
}
