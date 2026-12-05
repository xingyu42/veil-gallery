import { NextResponse } from "next/server";

export const UPSTREAM_RATE_LIMIT = "RATE_LIMIT";
export const UPSTREAM_FORBIDDEN = "UPSTREAM_FORBIDDEN";
export const GALLERY_BOUNDARY_UNAVAILABLE = "GALLERY_BOUNDARY_UNAVAILABLE";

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

export function getErrorMessage(error: unknown, fallback = "error"): string {
  return error instanceof Error ? error.message : fallback;
}

export function isUpstreamRateLimitError(
  error: unknown
): error is UpstreamRateLimitError {
  return (
    error instanceof UpstreamRateLimitError ||
    (error instanceof Error && error.message === UPSTREAM_RATE_LIMIT)
  );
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

const TECHNICAL_ERROR_RE =
  /^(?:API\s+\d+|HTTP\s+\d+|TypeError|SyntaxError|Error\b)|\/v\d+\/|upstream|timeout|timed out|abort|fetch|network|econn|enotfound|socket/i;

const RAW_API_LEAK_RE = /^API\s+\d+:|\/v\d+\//i;

export function describeUpstreamError(
  message: string,
  rateLimitMessage: string,
  forbiddenMessage = "当前访问受限，请稍后再试",
  fallbackMessage = "内容加载失败，请稍后重试"
): string {
  if (message === UPSTREAM_RATE_LIMIT) return rateLimitMessage;
  if (message === UPSTREAM_FORBIDDEN) return forbiddenMessage;
  if (message === GALLERY_BOUNDARY_UNAVAILABLE) {
    return "图集列表暂时不可用，请稍后重试";
  }
  if (!message.trim() || TECHNICAL_ERROR_RE.test(message)) {
    return fallbackMessage;
  }
  return message;
}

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
