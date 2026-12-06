import { NextResponse } from "next/server";
import {
  fetchImageUpstream,
  ImageUpstreamFetchError,
  resolveImageUpstreamTarget,
} from "@/lib/image-upstream";
import { checkImageUpstreamRateLimit } from "@/lib/rate-limit";
import { rateLimitResponseHeaders } from "@/lib/upstream-error";
import { USER_AGENT } from "@/lib/upstream";

export const runtime = "edge";

function cacheHeaders(browser: string, cdn: string): Record<string, string> {
  return {
    "Cache-Control": browser,
    "CDN-Cache-Control": cdn,
    "Vercel-CDN-Cache-Control": cdn,
  };
}

const HIT_CACHE = cacheHeaders(
  "public, max-age=31536000, immutable",
  "public, s-maxage=31536000, immutable"
);

/**
 * Steady miss (object not uploaded yet). Longer CDN negative cache avoids
 * stampede; browser no-store so manual Same-URL Retry is not glued to a local
 * error document (CDN may still serve 404 within TTL — accepted).
 */
const MISS_404_CACHE = cacheHeaders(
  "no-store",
  "public, s-maxage=60, stale-while-revalidate=300"
);

/**
 * Transient gateway / recoverable upstream failures. No shared CDN negative
 * cache so Same-URL Retry re-enters Edge immediately (accept stampede; regional
 * rate limit is the backstop). See ADR 0001.
 */
const TRANSIENT_ERROR_CACHE = cacheHeaders("no-store", "private, no-store");

/**
 * Upstream 429/403: short CDN negative cache covers the limit window without
 * blocking retries for as long as a generic 10s-on-everything policy would on
 * 502/504. Browser no-store.
 */
const UPSTREAM_LIMIT_CACHE = cacheHeaders(
  "no-store",
  "public, s-maxage=10"
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return proxyImage(request, params, true);
}

export async function HEAD(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  return proxyImage(request, params, false);
}

async function proxyImage(
  request: Request,
  params: Promise<{ id: string }>,
  includeBody: boolean
) {
  const { id } = await params;

  if (!id || !/^\d+$/.test(id)) {
    return new NextResponse("Bad Request", { status: 400 });
  }

  const referer = request.headers.get("Referer");
  const headers: HeadersInit = { "User-Agent": USER_AGENT };
  if (referer) headers.Referer = referer;

  try {
    const target = resolveImageUpstreamTarget(id);
    const result = await fetchImageUpstream({
      target,
      headers,
      beforeAttempt: () => checkImageUpstreamRateLimit(target.resinEnabled),
    });

    if (result.kind === "local-rate-limit") {
      return new NextResponse("Rate Limit Exceeded", {
        status: 429,
        headers: rateLimitResponseHeaders(
          result.rateLimit.resetMs,
          result.rateLimit.limit
        ),
      });
    }

    const res = result.response;

    if (res.status === 404) {
      return new NextResponse(null, { status: 404, headers: MISS_404_CACHE });
    }

    if (res.status === 429 || res.status === 403) {
      const responseHeaders: Record<string, string> = {
        ...UPSTREAM_LIMIT_CACHE,
      };
      const retryAfter = res.headers.get("Retry-After");
      if (
        retryAfter &&
        (/^\d+$/.test(retryAfter) || !Number.isNaN(Date.parse(retryAfter)))
      ) {
        responseHeaders["Retry-After"] = retryAfter;
      }

      return new NextResponse(null, {
        status: res.status,
        headers: responseHeaders,
      });
    }

    if (!res.ok) {
      return new NextResponse(null, {
        status: res.status,
        headers: TRANSIENT_ERROR_CACHE,
      });
    }

    const contentType = res.headers.get("Content-Type") || "image/jpeg";

    return new NextResponse(includeBody ? res.body : null, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        ...HIT_CACHE,
      },
    });
  } catch (error) {
    const timedOut =
      error instanceof ImageUpstreamFetchError && error.timedOut;
    const attempts =
      error instanceof ImageUpstreamFetchError ? error.attempts : 0;

    console.error(
      `[image-proxy] ${id} attempts=${attempts} ${
        timedOut ? "header-timeout" : "fetch-failed"
      }`
    );

    return new NextResponse(timedOut ? "Gateway Timeout" : "Bad Gateway", {
      status: timedOut ? 504 : 502,
      headers: TRANSIENT_ERROR_CACHE,
    });
  }
}
