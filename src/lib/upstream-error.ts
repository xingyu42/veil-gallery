import { NextResponse } from "next/server";
import {
  GALLERY_BOUNDARY_UNAVAILABLE,
  getErrorMessage,
  UPSTREAM_FORBIDDEN,
  UPSTREAM_RATE_LIMIT,
} from "./upstream-error-messages";

export {
  describeUpstreamError,
  GALLERY_BOUNDARY_UNAVAILABLE,
  getErrorMessage,
  UPSTREAM_FORBIDDEN,
  UPSTREAM_RATE_LIMIT,
} from "./upstream-error-messages";

/** Thrown when our per-region quota is exhausted (before upstream is contacted). */
export class UpstreamRateLimitError extends Error {
  readonly resetMs: number;

  constructor(resetMs = 0) {
    super(UPSTREAM_RATE_LIMIT);
    this.name = "UpstreamRateLimitError";
    this.resetMs = Math.max(0, resetMs);
  }
}

export function getUpstreamError(status: number): Error | null {
  if (status === 429) return new UpstreamRateLimitError(0);
  if (status === 403) return new Error(UPSTREAM_FORBIDDEN);
  return null;
}

export function isUpstreamRateLimitError(
  error: unknown
): error is UpstreamRateLimitError {
  return (
    error instanceof UpstreamRateLimitError ||
    (error instanceof Error && error.message === UPSTREAM_RATE_LIMIT)
  );
}

export function isUpstreamNotFoundError(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 404
  ) {
    return true;
  }
  return error instanceof Error && /^API\s+404\b/i.test(error.message);
}

/** Rate-limit or forbidden — abort the whole batch / rebuild, do not soft-fail. */
export function isHardUpstreamFailure(error: unknown): boolean {
  return (
    isUpstreamRateLimitError(error) ||
    (error instanceof Error && error.message === UPSTREAM_FORBIDDEN)
  );
}

export function getRateLimitResetMs(error: unknown): number {
  if (error instanceof UpstreamRateLimitError) return error.resetMs;
  return 0;
}

/** Standard Retry-After + X-RateLimit-* headers for 429 responses. */
export function rateLimitResponseHeaders(
  resetMs: number,
  limit = 100
): Record<string, string> {
  const safeMs = Math.max(0, resetMs);
  return {
    "Retry-After": String(Math.max(1, Math.ceil(safeMs / 1000))),
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": "0",
    "X-RateLimit-Reset": String(Math.ceil((Date.now() + safeMs) / 1000)),
  };
}

export function getUpstreamHttpStatus(message: string, fallback: number): number {
  if (message === UPSTREAM_RATE_LIMIT) return 429;
  if (message === UPSTREAM_FORBIDDEN) return 403;
  if (message === GALLERY_BOUNDARY_UNAVAILABLE) return 503;
  return fallback;
}

const RAW_API_LEAK_RE = /^API\s+\d+:|\/v\d+\//i;

/** JSON error response with upstream-aware status mapping. */
export function upstreamJsonError(
  error: unknown,
  fallbackStatus = 500,
  fallbackMessage = "请求处理失败，请稍后重试",
  extra?: Record<string, unknown>
): NextResponse {
  const rawMessage = getErrorMessage(error, fallbackMessage);
  const safeMessage =
    rawMessage !== UPSTREAM_RATE_LIMIT &&
    rawMessage !== UPSTREAM_FORBIDDEN &&
    rawMessage !== GALLERY_BOUNDARY_UNAVAILABLE &&
    RAW_API_LEAK_RE.test(rawMessage)
      ? fallbackMessage
      : rawMessage;
  const headers =
    rawMessage === UPSTREAM_RATE_LIMIT
      ? rateLimitResponseHeaders(getRateLimitResetMs(error))
      : undefined;

  return NextResponse.json(
    { error: safeMessage, ...extra },
    { status: getUpstreamHttpStatus(rawMessage, fallbackStatus), headers }
  );
}
