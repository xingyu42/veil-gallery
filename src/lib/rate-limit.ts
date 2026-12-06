import { Ratelimit } from "@upstash/ratelimit";
import { getRedis } from "./redis";
import { UpstreamRateLimitError } from "./upstream-error";

/**
 * Per-region rate limiters for upstream traffic + gallery view dedupe.
 *
 * 1) Shared bucket (`rl:upstream`): generic JSON — 100 / 300s / region.
 * 2) Image bucket (`rl:image-upstream`): image attempts — 3000 / 300s for Resin pool,
 *    100 / 300s / region for direct mode (overridable via `IMAGE_PROXY_RATE_LIMIT`).
 * 3) Gallery view bucket (`rl:view`): 1 / 300s per IP + galleryId (beacon dedupe).
 *
 * Fail-open when Redis is missing or errors.
 */

const SHARED_LIMIT = 100;
const SHARED_WINDOW = "300 s";

const DEFAULT_DIRECT_IMAGE_LIMIT = 100;
const DEFAULT_RESIN_IMAGE_LIMIT = 3000;
const IMAGE_WINDOW = "300 s";

/** One counted view per IP per gallery within the window. */
const VIEW_LIMIT = 1;
const VIEW_WINDOW = "300 s";

/** Overall gallery view beacon budget per IP (shields DB from rotating-ID spam). */
const VIEW_IP_LIMIT = 30;
const VIEW_IP_WINDOW = "60 s";

const AUTH_REGISTER_LIMIT = 5;
const AUTH_REGISTER_WINDOW = "3600 s";

const AUTH_LOGIN_IP_LIMIT = 20;
const AUTH_LOGIN_IP_WINDOW = "900 s";

const AUTH_LOGIN_USER_LIMIT = 10;
const AUTH_LOGIN_USER_WINDOW = "900 s";

const AUTH_EMAIL_COOLDOWN_LIMIT = 1;
const AUTH_EMAIL_COOLDOWN_WINDOW = "60 s";

const AUTH_EMAIL_HOUR_EMAIL_LIMIT = 5;
const AUTH_EMAIL_HOUR_IP_LIMIT = 10;
const AUTH_EMAIL_HOUR_WINDOW = "3600 s";

const ME_INTERACT_LIMIT = 60;
const ME_INTERACT_WINDOW = "60 s";

const ME_SENSITIVE_PWD_LIMIT = 10;
const ME_SENSITIVE_PWD_WINDOW = "900 s";

let sharedLimiter: Ratelimit | null = null;
let directImageLimiter: Ratelimit | null = null;
let resinImageLimiter: Ratelimit | null = null;
let viewLimiter: Ratelimit | null = null;
const bucketLimitersByRedis = new WeakMap<object, Map<string, Ratelimit>>();
let redisWarned = false;

function warnNoRedisOnce() {
  if (redisWarned) return;
  redisWarned = true;
  console.warn(
    "[rate-limit] Redis env not set (UPSTASH_* or KV_REST_API_*) — rate limiting DISABLED"
  );
}

function createLimiter(
  limit: number,
  window: `${number} s`,
  prefix: string
): Ratelimit | null {
  const redis = getRedis();
  if (!redis) {
    warnNoRedisOnce();
    return null;
  }

  return new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(limit, window),
    analytics: false,
    prefix,
  });
}

function getSharedLimiter() {
  if (sharedLimiter) return sharedLimiter;
  sharedLimiter = createLimiter(SHARED_LIMIT, SHARED_WINDOW, "rl:upstream");
  return sharedLimiter;
}

export function imageProxyRateLimit(resinEnabled = false): number {
  const configured = Number(process.env.IMAGE_PROXY_RATE_LIMIT);
  if (Number.isSafeInteger(configured) && configured > 0) {
    return configured;
  }
  return resinEnabled
    ? DEFAULT_RESIN_IMAGE_LIMIT
    : DEFAULT_DIRECT_IMAGE_LIMIT;
}

function getImageLimiter(resinEnabled: boolean) {
  if (resinEnabled) {
    if (resinImageLimiter) return resinImageLimiter;
    resinImageLimiter = createLimiter(
      imageProxyRateLimit(true),
      IMAGE_WINDOW,
      "rl:image-upstream"
    );
    return resinImageLimiter;
  }

  if (directImageLimiter) return directImageLimiter;
  directImageLimiter = createLimiter(
    imageProxyRateLimit(false),
    IMAGE_WINDOW,
    "rl:image-upstream"
  );
  return directImageLimiter;
}

function getViewLimiter() {
  if (viewLimiter) return viewLimiter;
  viewLimiter = createLimiter(VIEW_LIMIT, VIEW_WINDOW, "rl:view");
  return viewLimiter;
}

function getBucketLimiter(
  bucketId: string,
  limit: number,
  window: `${number} s`,
  prefix: string
): Ratelimit | null {
  const redis = getRedis();
  if (!redis) {
    warnNoRedisOnce();
    return null;
  }

  let map = bucketLimitersByRedis.get(redis);
  if (!map) {
    map = new Map<string, Ratelimit>();
    bucketLimitersByRedis.set(redis, map);
  }
  const existing = map.get(bucketId);
  if (existing) {
    return existing;
  }

  const created = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(limit, window),
    analytics: false,
    prefix,
  });
  map.set(bucketId, created);
  return created;
}

function safeIp(ip: string): string {
  return (ip || "unknown").trim().slice(0, 128) || "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
}

function currentRegion(): string {
  return process.env.VERCEL_REGION || "dev";
}

async function runLimit(
  limiter: Ratelimit | null,
  key: string,
  fallbackLimit: number
): Promise<RateLimitResult> {
  if (!limiter) {
    return {
      allowed: true,
      limit: fallbackLimit,
      remaining: fallbackLimit,
      resetMs: 0,
    };
  }

  try {
    const { success, limit, remaining, reset } = await limiter.limit(key);
    return {
      allowed: success,
      limit,
      remaining,
      resetMs: Math.max(0, reset - Date.now()),
    };
  } catch (error) {
    console.error("[rate-limit] Redis error:", error);
    return { allowed: true, limit: fallbackLimit, remaining: -1, resetMs: 0 };
  }
}

async function consume(
  check: (region: string) => Promise<RateLimitResult>,
  region: string
): Promise<RateLimitResult> {
  const result = await check(region);
  if (!result.allowed) {
    throw new UpstreamRateLimitError(result.resetMs);
  }
  return result;
}

/**
 * Shared per-region quota (images + generic JSON).
 * Non-throwing — image proxy needs raw result for 429 headers.
 */
export async function checkUpstreamRateLimit(
  region: string = currentRegion()
): Promise<RateLimitResult> {
  return runLimit(getSharedLimiter(), `region:${region}`, SHARED_LIMIT);
}

/** Consume one image attempt. Resin capacity is global; direct capacity is regional. */
export async function checkImageUpstreamRateLimit(
  resinEnabled: boolean,
  region: string = currentRegion()
): Promise<RateLimitResult> {
  return runLimit(
    getImageLimiter(resinEnabled),
    resinEnabled ? "pool:resin" : `region:${region}`,
    imageProxyRateLimit(resinEnabled)
  );
}

/**
 * Consume one unit of the shared per-region upstream quota.
 * Throws UpstreamRateLimitError when the window is exhausted.
 */
export async function consumeUpstreamRateLimit(
  region: string = currentRegion()
): Promise<RateLimitResult> {
  return consume(checkUpstreamRateLimit, region);
}

/**
 * Gallery detail view beacon overall IP budget: 30 / 60s per client IP.
 * Non-throwing; caller treats !allowed as skip (still HTTP 204) before touching Neon.
 */
export async function checkGalleryViewIpRateLimit(
  ip: string
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "view-ip",
      VIEW_IP_LIMIT,
      VIEW_IP_WINDOW,
      "rl:view-ip"
    ),
    safeIp(ip),
    VIEW_IP_LIMIT
  );
}

/**
 * Gallery detail view beacon: 1 counted view / 300s per IP + galleryId.
 * Non-throwing; caller treats !allowed as skip (still HTTP 204).
 */
export async function checkGalleryViewRateLimit(
  ip: string,
  galleryId: string | number
): Promise<RateLimitResult> {
  return runLimit(
    getViewLimiter(),
    `${safeIp(ip)}:${galleryId}`,
    VIEW_LIMIT
  );
}

/** Registration limit: 5 / 3600s per client IP. */
export async function checkAuthRegisterRateLimit(
  ip: string
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "auth-register",
      AUTH_REGISTER_LIMIT,
      AUTH_REGISTER_WINDOW,
      "rl:auth-register"
    ),
    safeIp(ip),
    AUTH_REGISTER_LIMIT
  );
}

/** Login IP limit: 20 / 900s per client IP. */
export async function checkAuthLoginIpRateLimit(
  ip: string
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "auth-login-ip",
      AUTH_LOGIN_IP_LIMIT,
      AUTH_LOGIN_IP_WINDOW,
      "rl:auth-login-ip"
    ),
    safeIp(ip),
    AUTH_LOGIN_IP_LIMIT
  );
}

/** Login account limit: 10 / 900s per lowercased username. */
export async function checkAuthLoginUserRateLimit(
  usernameLower: string
): Promise<RateLimitResult> {
  const key = usernameLower.trim().toLowerCase().slice(0, 64) || "unknown";
  return runLimit(
    getBucketLimiter(
      "auth-login-user",
      AUTH_LOGIN_USER_LIMIT,
      AUTH_LOGIN_USER_WINDOW,
      "rl:auth-login-user"
    ),
    key,
    AUTH_LOGIN_USER_LIMIT
  );
}

/** Verification email cooldown: 1 / 60s per purpose + lowercased email. */
export async function checkAuthEmailCooldownRateLimit(
  purpose: string,
  emailLower: string
): Promise<RateLimitResult> {
  const cleanEmail = emailLower.trim().toLowerCase().slice(0, 254);
  return runLimit(
    getBucketLimiter(
      "auth-email-cooldown",
      AUTH_EMAIL_COOLDOWN_LIMIT,
      AUTH_EMAIL_COOLDOWN_WINDOW,
      "rl:auth-email-cooldown"
    ),
    `${purpose}:${cleanEmail}`,
    AUTH_EMAIL_COOLDOWN_LIMIT
  );
}

/** Verification email hourly email limit: 5 / 3600s per lowercased email. */
export async function checkAuthEmailHourEmailRateLimit(
  emailLower: string
): Promise<RateLimitResult> {
  const cleanEmail = emailLower.trim().toLowerCase().slice(0, 254);
  return runLimit(
    getBucketLimiter(
      "auth-email-hour-email",
      AUTH_EMAIL_HOUR_EMAIL_LIMIT,
      AUTH_EMAIL_HOUR_WINDOW,
      "rl:auth-email-hour"
    ),
    `email:${cleanEmail}`,
    AUTH_EMAIL_HOUR_EMAIL_LIMIT
  );
}

/** Verification email hourly IP limit: 10 / 3600s per client IP. */
export async function checkAuthEmailHourIpRateLimit(
  ip: string
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "auth-email-hour-ip",
      AUTH_EMAIL_HOUR_IP_LIMIT,
      AUTH_EMAIL_HOUR_WINDOW,
      "rl:auth-email-hour"
    ),
    `ip:${safeIp(ip)}`,
    AUTH_EMAIL_HOUR_IP_LIMIT
  );
}

/** Member interaction write limit: 60 / 60s per userId. */
export async function checkMeInteractRateLimit(
  userId: number
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "me-interact",
      ME_INTERACT_LIMIT,
      ME_INTERACT_WINDOW,
      "rl:me-interact"
    ),
    `user:${userId}`,
    ME_INTERACT_LIMIT
  );
}

/** Member sensitive current-password verification limit: 10 / 900s per userId. */
export async function checkMeSensitivePasswordRateLimit(
  userId: number
): Promise<RateLimitResult> {
  return runLimit(
    getBucketLimiter(
      "me-sensitive-pwd",
      ME_SENSITIVE_PWD_LIMIT,
      ME_SENSITIVE_PWD_WINDOW,
      "rl:me-sensitive-pwd"
    ),
    `user:${userId}`,
    ME_SENSITIVE_PWD_LIMIT
  );
}
