const MAX_IP_LENGTH = 128;

function firstHeaderValue(raw: string | null): string {
  if (!raw) return "";
  return raw.split(",")[0]?.trim() ?? "";
}

function parseHttpOrigin(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function resolveExpectedOrigin(req: Request): string | null {
  let urlHost = "";
  let urlProto = "";
  try {
    const reqUrl = new URL(req.url);
    urlHost = reqUrl.host;
    urlProto = reqUrl.protocol.replace(":", "").toLowerCase();
  } catch {
    // Ignore unparseable request URLs when Host/X-Forwarded-Host headers are provided.
  }

  const host =
    firstHeaderValue(req.headers.get("x-forwarded-host")) ||
    firstHeaderValue(req.headers.get("host")) ||
    urlHost;
  const proto = (
    firstHeaderValue(req.headers.get("x-forwarded-proto")) || urlProto
  ).toLowerCase();

  if (!host || (proto !== "http" && proto !== "https")) {
    return null;
  }
  if (/[\s/\\@?#]/.test(host)) {
    return null;
  }

  try {
    const expected = new URL(`${proto}://${host}`);
    if (expected.username || expected.password || expected.pathname !== "/") {
      return null;
    }
    return expected.origin;
  } catch {
    return null;
  }
}

/**
 * Verify that the request's `Origin` (or fallback `Referer`) matches the target site's
 * normalized origin (`Host` / `x-forwarded-host` + `x-forwarded-proto`).
 */
export function verifySameOrigin(req: Request): boolean {
  const expectedOrigin = resolveExpectedOrigin(req);
  if (!expectedOrigin) {
    return false;
  }

  const originHeader = req.headers.get("origin");
  if (originHeader !== null) {
    const requestOrigin = parseHttpOrigin(originHeader);
    return requestOrigin !== null && requestOrigin === expectedOrigin;
  }

  const refererHeader = req.headers.get("referer");
  if (refererHeader !== null) {
    const refererOrigin = parseHttpOrigin(refererHeader);
    return refererOrigin !== null && refererOrigin === expectedOrigin;
  }

  return false;
}

/**
 * Require an `application/json` `Content-Type` header on mutating JSON routes.
 */
export function requireJsonBody(req: Request): boolean {
  const contentType = req.headers.get("content-type");
  if (!contentType) return false;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json";
}

/**
 * Extract the client IP address from `x-forwarded-for` or `x-real-ip`.
 */
export function getClientIp(req: Request): string {
  const forwardedFor = firstHeaderValue(req.headers.get("x-forwarded-for"));
  if (forwardedFor) {
    return forwardedFor.slice(0, MAX_IP_LENGTH);
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp.slice(0, MAX_IP_LENGTH);
  }
  return "unknown";
}
