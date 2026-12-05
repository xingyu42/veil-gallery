import { NextResponse } from "next/server";
import { ACCOUNT_UNAVAILABLE_MESSAGE } from "./account-types";
import { requireJsonBody, verifySameOrigin } from "./auth-csrf";
import type { RateLimitResult } from "./rate-limit";
import { rateLimitResponseHeaders } from "./upstream-error";

export const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

/**
 * Check whether Resend outbound verification email credentials are configured.
 */
export function isEmailEnabled(): boolean {
  return Boolean(
    process.env.RESEND_API_KEY?.trim() && process.env.EMAIL_FROM?.trim()
  );
}

/**
 * Create a JSON response with `Cache-Control: private, no-store`.
 */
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

/**
 * Create a calm Chinese 503 response without exposing backend jargon.
 */
export function authUnavailableResponse(): NextResponse {
  return authJson({ error: ACCOUNT_UNAVAILABLE_MESSAGE }, 503);
}

/**
 * Create a 429 response with `Retry-After` and `Cache-Control: private, no-store`.
 */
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

/**
 * Enforce same-origin CSRF check on mutating requests; returns a 403 `NextResponse` on failure.
 */
export function guardSameOrigin(req: Request): NextResponse | null {
  if (!verifySameOrigin(req)) {
    return authJson({ error: "请求来源无效" }, 403);
  }
  return null;
}

/**
 * Enforce same-origin CSRF check + `Content-Type: application/json`; returns error `NextResponse` on failure.
 */
export function guardJsonMutation(req: Request): NextResponse | null {
  const originError = guardSameOrigin(req);
  if (originError) return originError;
  if (!requireJsonBody(req)) {
    return authJson({ error: "请求格式错误" }, 400);
  }
  return null;
}

/**
 * Safely parse a JSON object request body, returning `null` if malformed or non-object.
 */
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
