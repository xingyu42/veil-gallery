import { isIP } from "node:net";

const MAX_IP_LENGTH = 128;

function normalizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_IP_LENGTH) {
    return null;
  }

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx <= 1) return null;
    const host = trimmed.slice(1, closeIdx);
    const rest = trimmed.slice(closeIdx + 1);
    if (rest && !/^:\d{1,5}$/.test(rest)) {
      return null;
    }
    return isIP(host) === 6 ? host : null;
  }

  if (isIP(trimmed) !== 0) {
    return trimmed;
  }

  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(trimmed);
  if (v4WithPort) {
    const host = v4WithPort[1]!;
    const port = Number(v4WithPort[2]);
    if (port >= 0 && port <= 65535 && isIP(host) === 4) {
      return host;
    }
  }

  return null;
}

function parseForwardedIpList(raw: string | null): string[] {
  if (!raw) return [];
  const ips: string[] = [];
  for (const part of raw.split(",")) {
    const normalized = normalizeIpCandidate(part);
    if (normalized) {
      ips.push(normalized);
    }
  }
  return ips;
}

function parseTrustProxyHops(): number | null {
  const raw = process.env.TRUST_PROXY_HOPS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

function rightmostIp(ips: readonly string[], hopsFromRight = 1): string | null {
  if (ips.length === 0) return null;
  const idx = Math.max(0, ips.length - hopsFromRight);
  return ips[idx] ?? null;
}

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
 * Verify that the request is same-origin using Fetch Metadata (`Sec-Fetch-Site`)
 * when present, falling back to `Origin` / `Referer` against the target site's
 * normalized origin (`Host` / `x-forwarded-host` + `x-forwarded-proto`).
 */
export function verifySameOrigin(req: Request): boolean {
  const originHeader = req.headers.get("origin");
  if (originHeader !== null && parseHttpOrigin(originHeader) === null) {
    return false;
  }

  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite) {
    return secFetchSite === "same-origin";
  }

  const expectedOrigin = resolveExpectedOrigin(req);
  if (!expectedOrigin) {
    return false;
  }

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
 * Extract the client IP address using trusted proxy headers only, validating all candidates
 * via `node:net` `isIP` (after stripping IPv4 `:port` or `[ipv6]:port`) to reject spoofed values.
 *
 * Precedence:
 * - `TRUST_PROXY=none|false`: ignore forwarding headers, return `"unknown"`.
 * - `TRUST_PROXY=cloudflare`: prefer `cf-connecting-ip`.
 * - `VERCEL=1` or `TRUST_PROXY=vercel`: prefer platform-injected `x-vercel-forwarded-for`,
 *   then `x-real-ip`, then rightmost valid IP from `x-forwarded-for`.
 * - `TRUST_PROXY_HOPS=N` (positive integer): take the N-th valid IP from the right of `x-forwarded-for`.
 * - Default: prefer valid `x-real-ip`, then rightmost valid IP from `x-forwarded-for`.
 */
export function getClientIp(req: Request): string {
  const trustProxy = (process.env.TRUST_PROXY ?? "").trim().toLowerCase();

  if (trustProxy === "none" || trustProxy === "false") {
    return "unknown";
  }

  if (trustProxy === "cloudflare") {
    const cfIp = normalizeIpCandidate(req.headers.get("cf-connecting-ip"));
    return cfIp ?? "unknown";
  }

  if (process.env.VERCEL === "1" || trustProxy === "vercel") {
    const vercelIps = parseForwardedIpList(
      req.headers.get("x-vercel-forwarded-for")
    );
    const vercelIp = rightmostIp(vercelIps, 1);
    if (vercelIp) return vercelIp;

    const realIp = normalizeIpCandidate(req.headers.get("x-real-ip"));
    if (realIp) return realIp;

    const xffIp = rightmostIp(
      parseForwardedIpList(req.headers.get("x-forwarded-for")),
      1
    );
    return xffIp ?? "unknown";
  }

  const hops = parseTrustProxyHops();
  if (hops !== null) {
    const xffIp = rightmostIp(
      parseForwardedIpList(req.headers.get("x-forwarded-for")),
      hops
    );
    return xffIp ?? "unknown";
  }

  const realIp = normalizeIpCandidate(req.headers.get("x-real-ip"));
  if (realIp) {
    return realIp;
  }

  const xffIp = rightmostIp(
    parseForwardedIpList(req.headers.get("x-forwarded-for")),
    1
  );
  return xffIp ?? "unknown";
}
