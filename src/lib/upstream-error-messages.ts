export const UPSTREAM_RATE_LIMIT = "RATE_LIMIT";
export const UPSTREAM_FORBIDDEN = "UPSTREAM_FORBIDDEN";
export const GALLERY_BOUNDARY_UNAVAILABLE = "GALLERY_BOUNDARY_UNAVAILABLE";

const TECHNICAL_ERROR_RE =
  /^(?:API\s+\d+|HTTP\s+\d+|TypeError|SyntaxError|Error\b)|\/v\d+\/|upstream|timeout|timed out|abort|fetch|network|econn|enotfound|socket/i;

export function getErrorMessage(error: unknown, fallback = "error"): string {
  return error instanceof Error ? error.message : fallback;
}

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
