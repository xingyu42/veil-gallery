import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import type { AuthUser } from "./account-types";
import {
  PRIVATE_NO_STORE_HEADERS,
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  guardSameOrigin,
  requireAccountDb,
} from "./auth-http";
import {
  SESSION_COOKIE_NAME,
  applyRefreshedSessionCookie,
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
 * Return a stealth HTTP 404 response with `Cache-Control: private, no-store`
 * (and empty body for `HEAD`) so Visitors and non-admin Members cannot detect
 * `/api/admin/*` endpoints.
 */
export function adminNotFoundResponse(req?: Request): NextResponse {
  if (req?.method === "HEAD") {
    return new NextResponse(null, {
      status: 404,
      headers: PRIVATE_NO_STORE_HEADERS,
    });
  }
  return authJson({ error: "Not Found" }, 404);
}

/**
 * Enforce authoritative Administrator authentication for `/api/admin/*` Route Handlers:
 * - Returns stealth `404` when unauthenticated or when `user.role !== "admin"`.
 * - Returns `503` on session DB outages or missing DB configuration.
 * - Attaches `json(body, status)` applying sliding session renewal cookies.
 */
export async function requireAdminContext(
  req: Request,
  options?: { mutation?: "same-origin" | "json" }
): Promise<AdminContextResult> {
  let session;
  try {
    session = await getSession(req, { authoritative: true });
  } catch {
    return { ok: false, response: authUnavailableResponse() };
  }

  if (!session.user || session.user.role !== "admin") {
    return { ok: false, response: adminNotFoundResponse(req) };
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) {
    return dbResult;
  }

  const withRefreshedCookie = <T extends NextResponse>(res: T): T =>
    applyRefreshedSessionCookie(res, session.refreshedCookieValue);

  if (options?.mutation === "same-origin") {
    const guardError = guardSameOrigin(req);
    if (guardError) {
      return { ok: false, response: withRefreshedCookie(guardError) };
    }
  } else if (options?.mutation === "json") {
    const guardError = guardJsonMutation(req);
    if (guardError) {
      return { ok: false, response: withRefreshedCookie(guardError) };
    }
  }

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
 * Stealth-authenticated handler for unsupported HTTP methods on `/api/admin/*` routes.
 * - Visitors and non-admin Members receive the exact same stealth `404` with NO `Allow` header.
 * - Authenticated Administrators receive `204` + `Allow` on `OPTIONS`, or `405` + `Allow` otherwise.
 */
export async function handleAdminUnsupportedMethod(
  req: Request,
  allowedMethods: readonly string[]
): Promise<NextResponse> {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) {
    return ctx.response;
  }

  const allowHeader = allowedMethods.join(", ");
  if (req.method === "OPTIONS") {
    return ctx.withRefreshedCookie(
      new NextResponse(null, {
        status: 204,
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          Allow: allowHeader,
        },
      })
    );
  }

  if (req.method === "HEAD") {
    return ctx.withRefreshedCookie(
      new NextResponse(null, {
        status: 405,
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          Allow: allowHeader,
        },
      })
    );
  }

  return ctx.json({ error: "Method Not Allowed" }, 405, {
    Allow: allowHeader,
  });
}

/**
 * Factory creating a Route Handler for unsupported HTTP methods on `/api/admin/*`.
 */
export function createAdminMethodGuard(allowedMethods: readonly string[]) {
  return function adminUnsupportedMethodHandler(
    req: Request
  ): Promise<NextResponse> {
    return handleAdminUnsupportedMethod(req, allowedMethods);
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
    const session = await resolveSessionByToken(rawToken, {
      authoritative: true,
      allowRenew: false,
    });
    if (!session.user || session.user.role !== "admin") {
      return null;
    }
    return session.user;
  } catch {
    return null;
  }
}
