import { NextResponse } from "next/server";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type AuthUser,
  parsePositiveIntId,
} from "./account-types";
import { requireJsonBody, verifySameOrigin } from "./auth-csrf";
import { applyRefreshedSessionCookie, getSession } from "./auth-session";
import { getDb, type DbClient } from "./db";
import {
  checkMeInteractRateLimit,
  type RateLimitResult,
} from "./rate-limit";
import { rateLimitResponseHeaders } from "./upstream-error";

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export function isEmailEnabled(): boolean {
  return Boolean(
    process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim()
  );
}

export function authJson(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      ...PRIVATE_NO_STORE_HEADERS,
      ...extraHeaders,
    },
  });
}

export function authUnavailableResponse(): NextResponse {
  return authJson({ error: ACCOUNT_UNAVAILABLE_MESSAGE }, 503);
}

export function authRateLimitResponse(
  rl: RateLimitResult,
  message: string
): NextResponse {
  return authJson(
    { error: message },
    429,
    rateLimitResponseHeaders(rl.resetMs, rl.limit)
  );
}

export function guardSameOrigin(req: Request): NextResponse | null {
  if (!verifySameOrigin(req)) {
    return authJson({ error: "请求来源无效" }, 403);
  }
  return null;
}

export function guardJsonMutation(req: Request): NextResponse | null {
  const originError = guardSameOrigin(req);
  if (originError) return originError;
  if (!requireJsonBody(req)) {
    return authJson({ error: "请求格式错误" }, 400);
  }
  return null;
}

export async function parseJsonObject(
  req: Request
): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return null;
    }
    return body as Record<string, unknown>;
  } catch {
    return null;
  }
}

export interface MemberSessionContext {
  user: AuthUser;
  tokenHash: string | null;
  refreshedCookieValue: string | null;
  withRefreshedCookie: <T extends NextResponse>(res: T) => T;
}

export interface MemberDbContext extends MemberSessionContext {
  db: DbClient;
}

export interface GalleryInteractionContext {
  user: AuthUser;
  db: DbClient;
  galleryId: number;
  withRefreshedCookie: <T extends NextResponse>(res: T) => T;
}

export type MemberContextResult<T> =
  | ({ ok: true } & T)
  | { ok: false; response: NextResponse };

export function requireAccountDb():
  | { ok: true; db: DbClient }
  | { ok: false; response: NextResponse } {
  const db = getDb();
  if (!db) {
    return { ok: false, response: authUnavailableResponse() };
  }
  return { ok: true, db };
}

/**
 * Resolve an authenticated Member session (returning `401` if absent or `503` on
 * `AccountDbUnavailableError`), optionally checking `getDb()` upfront (default `true`),
 * and attaching a `withRefreshedCookie(res)` helper for sliding session renewal.
 */
export async function requireMemberContext(
  req: Request,
  options: { requireDb: false; authoritative?: boolean }
): Promise<MemberContextResult<MemberSessionContext>>;
export async function requireMemberContext(
  req: Request,
  options?: { requireDb?: true; authoritative?: boolean }
): Promise<MemberContextResult<MemberDbContext>>;
export async function requireMemberContext(
  req: Request,
  options?: { requireDb?: boolean; authoritative?: boolean }
): Promise<MemberContextResult<MemberSessionContext | MemberDbContext>> {
  let session;
  try {
    session = options?.authoritative
      ? await getSession(req, { authoritative: true })
      : await getSession(req);
  } catch {
    return { ok: false, response: authUnavailableResponse() };
  }

  if (!session.user) {
    return { ok: false, response: authJson({ error: "请先登录" }, 401) };
  }

  const withRefreshedCookie = <T extends NextResponse>(res: T): T =>
    applyRefreshedSessionCookie(res, session.refreshedCookieValue);

  if (options?.requireDb ?? true) {
    const dbResult = requireAccountDb();
    if (!dbResult.ok) {
      return dbResult;
    }
    return {
      ok: true,
      user: session.user,
      tokenHash: session.tokenHash,
      refreshedCookieValue: session.refreshedCookieValue,
      withRefreshedCookie,
      db: dbResult.db,
    };
  }

  return {
    ok: true,
    user: session.user,
    tokenHash: session.tokenHash,
    refreshedCookieValue: session.refreshedCookieValue,
    withRefreshedCookie,
  };
}

/**
 * Guard a mutating gallery interaction route (`PUT`/`DELETE` bookmarks or likes):
 * enforces same-origin CSRF, authenticated Member session, per-user interaction
 * rate limit, positive 32-bit `galleryId` validation, and DB availability.
 */
export async function requireGalleryInteractionContext(
  req: Request,
  rawId: string,
  invalidIdError: string
): Promise<MemberContextResult<GalleryInteractionContext>> {
  const originError = guardSameOrigin(req);
  if (originError) return { ok: false, response: originError };

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return { ok: false, response: ctx.response };

  const rl = await checkMeInteractRateLimit(ctx.user.id);
  if (!rl.allowed) {
    return {
      ok: false,
      response: authRateLimitResponse(rl, "操作过于频繁，请稍后再试"),
    };
  }

  const galleryId = parsePositiveIntId(rawId);
  if (galleryId === null) {
    return { ok: false, response: authJson({ error: invalidIdError }, 400) };
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return { ok: false, response: dbResult.response };

  return {
    ok: true,
    user: ctx.user,
    db: dbResult.db,
    galleryId,
    withRefreshedCookie: ctx.withRefreshedCookie,
  };
}
