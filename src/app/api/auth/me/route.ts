import { NextRequest } from "next/server";
import type { AuthMeResponse } from "@/lib/account-types";
import { authJson, authUnavailableResponse, isEmailEnabled } from "@/lib/auth-http";
import {
  applyRefreshedSessionCookie,
  getSession,
  readSessionTokenFromRequest,
} from "@/lib/auth-session";
import { isRegistrationPaused } from "@/lib/site-controls";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const emailEnabled = isEmailEnabled();

  try {
    const hasSessionCookie = readSessionTokenFromRequest(req) !== null;
    const [session, registrationPaused] = await Promise.all([
      getSession(req),
      isRegistrationPaused(
        undefined,
        hasSessionCookie ? undefined : { cacheOnly: true }
      ),
    ]);
    const payload: AuthMeResponse = {
      authenticated: session.user !== null,
      emailEnabled,
      registrationPaused,
      user: session.user,
    };
    return applyRefreshedSessionCookie(
      authJson(payload, 200),
      session.refreshedCookieValue
    );
  } catch {
    return authUnavailableResponse();
  }
}
