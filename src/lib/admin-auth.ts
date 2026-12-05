import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import type { AuthUser } from "./account-types";
import {
  authJson,
  authUnavailableResponse,
  requireAccountDb,
} from "./auth-http";
import {
  AccountDbUnavailableError,
  SESSION_COOKIE_NAME,
  applySessionCookie,
  getSession,
  resolveSessionByToken,
} from "./auth-session";
import type { DbClient } from "./db";

export interface AdminContext {
  user: AuthUser;
  tokenHash: string | null;
  db: DbClient;
  withRefreshedCookie: <T extends NextResponse>(res: T) => T;
  json: (
    body: unknown,
    status?: number,
    extraHeaders?: Record<string, string>
  ) => NextResponse;
}

export type AdminContextResult =
  | ({ ok: true } & AdminContext)
  | { ok: false; response: NextResponse };

/**
 * Return a stealth HTTP 404 JSON response with `Cache-Control: private, no-store`
 * so Visitors and non-admin Members cannot detect `/api/admin/*` endpoints.
 */
export function adminNotFoundResponse(): NextResponse {
  return authJson({ error: "Not Found" }, 404);
}

/**
 * Enforce Administrator authentication for `/api/admin/*` Route Handlers:
 * - Returns stealth `404` when unauthenticated or when `user.role !== "admin"`.
 * - Returns `503` on session DB outages or missing DB configuration.
 * - Attaches `json(body, status)` applying sliding session renewal cookies.
 */
export async function requireAdminContext(
  req: Request
): Promise<AdminContextResult> {
  let session;
  try {
    session = await getSession(req);
  } catch (error) {
    if (error instanceof AccountDbUnavailableError) {
      return { ok: false, response: authUnavailableResponse() };
    }
    return { ok: false, response: authUnavailableResponse() };
  }

  if (!session.user || session.user.role !== "admin") {
    return { ok: false, response: adminNotFoundResponse() };
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) {
    return dbResult;
  }

  const withRefreshedCookie = <T extends NextResponse>(res: T): T => {
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  };

  const json = (
    body: unknown,
    status = 200,
    extraHeaders?: Record<string, string>
  ): NextResponse => withRefreshedCookie(authJson(body, status, extraHeaders));

  return {
    ok: true,
    user: session.user,
    tokenHash: session.tokenHash,
    db: dbResult.db,
    withRefreshedCookie,
    json,
  };
}

/**
 * Server-Component-only helper for `/admin` (`src/app/admin/page.tsx`).
 * Reads `vg_session` via `next/headers` `cookies()` and fails closed (`null`)
 * on missing, invalid, non-admin, or unavailable sessions.
 */
export async function resolveServerAdmin(): Promise<AuthUser | null> {
  try {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value?.trim();
    if (!rawToken) {
      return null;
    }
    const session = await resolveSessionByToken(rawToken);
    if (!session.user || session.user.role !== "admin") {
      return null;
    }
    return session.user;
  } catch {
    return null;
  }
}
