import { after, type NextRequest, type NextResponse } from "next/server";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type AuthUser,
  type UserRole,
  toIsoString,
} from "./account-types";
import {
  formatEmailMasked,
  generateSessionToken,
  hashSessionToken,
} from "./auth-crypto";
import { getDb, type DbClient, type DbRow } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { getRedis } from "./redis";

export const SESSION_COOKIE_NAME = "vg_session";
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_RENEW_THRESHOLD_SECONDS = 15 * 24 * 60 * 60;
export const SESSION_CACHE_TTL_SECONDS = 600;
export const SESSION_REVOKED_MARKER = "__REVOKED__";
export const USER_SESSION_VERSION_PREFIX = "auth:user-ver:";
export const USER_DISABLED_MARKER = "__DISABLED__";
const USER_SESSION_VERSION_TTL_SECONDS = SESSION_CACHE_TTL_SECONDS + 60;
const SESSION_RENEW_DEBOUNCE_SECONDS = 3600;
const SESSION_CACHE_PREFIX = "auth:sess:";
const SESSION_RENEW_LOCK_PREFIX = "auth:renew:";

let bypassSessionReadCacheUntil = 0;

/**
 * Reset process-local session read-cache bypass window (test helper).
 */
export function resetSessionCacheBypassForTests(): void {
  bypassSessionReadCacheUntil = 0;
}

function activateSessionCacheBypass(): void {
  bypassSessionReadCacheUntil = Math.max(
    bypassSessionReadCacheUntil,
    Date.now() + SESSION_CACHE_TTL_SECONDS * 1000
  );
}

export class AccountDbUnavailableError extends Error {
  constructor(message = ACCOUNT_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "AccountDbUnavailableError";
  }
}

export class SessionCreationRejectedError extends Error {
  constructor(
    message = "Session creation rejected because account state changed"
  ) {
    super(message);
    this.name = "SessionCreationRejectedError";
  }
}

export interface SessionResolution {
  user: AuthUser | null;
  tokenHash: string | null;
  refreshedCookieValue: string | null;
}

export interface ResolveSessionOptions {
  authoritative?: boolean;
  /** When `false`, performs a read-only check without sliding session renewal or renew lock writes. */
  allowRenew?: boolean;
}

export interface CreateSessionOptions {
  expectedPasswordHash?: string;
  expectedSessionVersion?: number;
}

export interface SessionRevocationOptions {
  userId?: number;
  minSessionVersion?: number;
  userDisabled?: boolean;
  clearDisabled?: boolean;
}

export interface CreatedSession {
  token: string;
  tokenHash: string;
  expiresAt: string;
}

interface CachedSessionPayload {
  userId: number;
  username: string;
  role: UserRole;
  mustChangePassword: boolean;
  hasEmail: boolean;
  emailMasked: string | null;
  historyPaused: boolean;
  createdAt: string;
  expiresAt: string;
  sessionVersion: number;
}

function sessionCacheKey(tokenHash: string): string {
  return `${SESSION_CACHE_PREFIX}${tokenHash}`;
}

function userSessionVersionKey(userId: number): string {
  return `${USER_SESSION_VERSION_PREFIX}${userId}`;
}

export function parseStrictPositiveInt(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 1 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
  }
  return null;
}

function parsePositiveSessionVersion(raw: unknown): number {
  return parseStrictPositiveInt(raw) ?? 1;
}

/**
 * Extract unique non-empty session `token_hash` values from a CTE `json_agg(token_hash)`
 * array/JSON string plus optional extra hashes.
 */
export function extractSessionHashes(
  rawHashes: unknown,
  extraHashes?: readonly (string | null | undefined)[]
): string[] {
  let list: unknown[] = [];
  if (Array.isArray(rawHashes)) {
    list = rawHashes;
  } else if (typeof rawHashes === "string") {
    try {
      const parsed = JSON.parse(rawHashes);
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    } catch {
      list = [];
    }
  }
  const hashes = new Set<string>();
  for (const item of list) {
    if (typeof item === "string" && item.length > 0) {
      hashes.add(item);
    }
  }
  if (extraHashes) {
    for (const extra of extraHashes) {
      if (typeof extra === "string" && extra.length > 0) {
        hashes.add(extra);
      }
    }
  }
  return Array.from(hashes);
}

/**
 * Map a Postgres `users` row (or joined `user_sessions JOIN users` row) into `AuthUser`.
 */
export function mapUserRowToAuthUser(row: DbRow): AuthUser {
  const hasEmail =
    row.email_verified_at !== undefined
      ? Boolean(row.email && row.email_verified_at)
      : row.has_email !== undefined
        ? Boolean(row.has_email)
        : Boolean(row.email);

  const emailMasked =
    hasEmail && typeof row.email === "string"
      ? formatEmailMasked(row.email)
      : null;

  const role: UserRole = row.role === "admin" ? "admin" : "member";
  const mustChangePassword = Boolean(row.must_change_password);

  return {
    id: Number(row.user_id ?? row.id),
    username: String(row.username ?? ""),
    role,
    mustChangePassword,
    hasEmail,
    emailMasked,
    historyPaused: Boolean(row.history_paused),
    createdAt: toIsoString(row.created_at),
  };
}

/**
 * Extract the raw `vg_session` cookie value from a request without touching Redis or Postgres.
 */
export function readSessionTokenFromRequest(req: Request): string | null {
  const maybeNext = req as Partial<NextRequest>;
  if (maybeNext.cookies && typeof maybeNext.cookies.get === "function") {
    const val = maybeNext.cookies.get(SESSION_COOKIE_NAME)?.value?.trim();
    return val ? val : null;
  }

  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!rawVal) return null;
    try {
      const decoded = decodeURIComponent(rawVal).trim();
      return decoded ? decoded : null;
    } catch {
      return rawVal;
    }
  }

  return null;
}

function parseCachedSession(raw: unknown): CachedSessionPayload | null {
  if (raw === SESSION_REVOKED_MARKER) {
    return null;
  }
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object") {
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (
    typeof rec.userId !== "number" ||
    !Number.isSafeInteger(rec.userId) ||
    typeof rec.username !== "string" ||
    typeof rec.expiresAt !== "string" ||
    typeof rec.sessionVersion !== "number" ||
    !Number.isSafeInteger(rec.sessionVersion) ||
    rec.sessionVersion < 1
  ) {
    return null;
  }
  return {
    userId: rec.userId,
    username: rec.username,
    role: rec.role === "admin" ? "admin" : "member",
    mustChangePassword: Boolean(rec.mustChangePassword),
    hasEmail: Boolean(rec.hasEmail),
    emailMasked: typeof rec.emailMasked === "string" ? rec.emailMasked : null,
    historyPaused: Boolean(rec.historyPaused),
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
    expiresAt: rec.expiresAt,
    sessionVersion: rec.sessionVersion,
  };
}

async function writeSessionCache(
  tokenHash: string,
  user: AuthUser,
  expiresAt: string,
  sessionVersion: number,
  options?: { onlyIfAbsent?: boolean }
): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return;
  const remainingSeconds = Math.floor((expiresAtMs - Date.now()) / 1000);
  if (remainingSeconds <= 0) return;

  const ttlSeconds = Math.min(SESSION_CACHE_TTL_SECONDS, remainingSeconds);
  const payload: CachedSessionPayload = {
    userId: user.id,
    username: user.username,
    role: user.role,
    mustChangePassword: user.mustChangePassword,
    hasEmail: user.hasEmail,
    emailMasked: user.emailMasked,
    historyPaused: user.historyPaused,
    createdAt: user.createdAt,
    expiresAt,
    sessionVersion,
  };

  try {
    if (options?.onlyIfAbsent) {
      await redis.set(sessionCacheKey(tokenHash), JSON.stringify(payload), {
        ex: ttlSeconds,
        nx: true,
      });
    } else {
      await redis.set(sessionCacheKey(tokenHash), JSON.stringify(payload), {
        ex: ttlSeconds,
      });
    }
  } catch (error) {
    console.warn(
      "[auth-session] Failed to cache session in Redis:",
      sanitizeDbErrorMessage(error)
    );
  }
}

/**
 * Delete Redis session cache entries directly (for non-revocation profile/settings updates
 * or refreshing the kept current session after password change).
 */
export async function deleteSessionCacheKeys(
  tokenHashes: readonly string[]
): Promise<void> {
  const uniqueHashes = Array.from(
    new Set(tokenHashes.filter((h) => typeof h === "string" && h.length > 0))
  );
  if (uniqueHashes.length === 0) return;
  const redis = getRedis();
  if (!redis) return;

  const keys = uniqueHashes.map(sessionCacheKey);
  try {
    await redis.del(...keys);
  } catch (error) {
    console.warn(
      "[auth-session] Failed to delete session cache keys in Redis:",
      sanitizeDbErrorMessage(error)
    );
  }
}

async function runRevocationWriteWithRetry(
  op: () => Promise<void>,
  label: string
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await op();
      return;
    } catch (error) {
      if (attempt === 1) {
        activateSessionCacheBypass();
        console.warn(
          `[auth-session] ${label} failed after retry; bypassing local session read cache:`,
          sanitizeDbErrorMessage(error)
        );
      }
    }
  }
}

/**
 * Mark sessions as revoked in Redis using `"__REVOKED__"` tombstones (preventing concurrent
 * stale DB reads from re-populating them via `NX`) and optionally bump the user-level
 * session version or disabled marker. Activates process-local read-cache bypass if Redis
 * writes fail after a retry.
 */
export async function markSessionsRevoked(
  tokenHashes: readonly string[],
  options?: SessionRevocationOptions
): Promise<void> {
  const uniqueHashes = Array.from(
    new Set(tokenHashes.filter((h) => typeof h === "string" && h.length > 0))
  );
  const userId =
    options?.userId != null &&
    Number.isSafeInteger(options.userId) &&
    options.userId > 0
      ? options.userId
      : null;
  const minSessionVersion = parseStrictPositiveInt(options?.minSessionVersion);
  const userDisabled = options?.userDisabled === true;

  if (
    uniqueHashes.length === 0 &&
    !(userId !== null && (userDisabled || minSessionVersion !== null))
  ) {
    return;
  }

  const redis = getRedis();
  if (!redis) return;

  await Promise.all(
    uniqueHashes.map((tokenHash) =>
      runRevocationWriteWithRetry(async () => {
        await redis.set(sessionCacheKey(tokenHash), SESSION_REVOKED_MARKER, {
          ex: SESSION_CACHE_TTL_SECONDS,
        });
      }, "Failed to write session revocation tombstone in Redis")
    )
  );

  if (userId !== null) {
    const versionKey = userSessionVersionKey(userId);
    if (userDisabled) {
      await runRevocationWriteWithRetry(async () => {
        await redis.set(versionKey, USER_DISABLED_MARKER, {
          ex: USER_SESSION_VERSION_TTL_SECONDS,
        });
      }, "Failed to write user disabled marker in Redis");
    } else if (minSessionVersion !== null) {
      await runRevocationWriteWithRetry(async () => {
        const existing = await redis.get(versionKey);
        if (existing === USER_DISABLED_MARKER) {
          if (options?.clearDisabled) {
            await redis.set(versionKey, String(minSessionVersion), {
              ex: USER_SESSION_VERSION_TTL_SECONDS,
            });
          }
          return;
        }
        const existingVer = parseStrictPositiveInt(existing);
        if (existingVer === null || minSessionVersion > existingVer) {
          await redis.set(versionKey, String(minSessionVersion), {
            ex: USER_SESSION_VERSION_TTL_SECONDS,
          });
        }
      }, "Failed to update user session version in Redis");
    }
  }
}

/**
 * Clear or replace a user's `"__DISABLED__"` Redis marker after unbanning.
 */
export async function clearUserDisabledCache(
  userId: number,
  sessionVersion?: number
): Promise<void> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return;
  const redis = getRedis();
  if (!redis) return;

  const key = userSessionVersionKey(userId);
  const parsedVersion = parseStrictPositiveInt(sessionVersion);
  try {
    if (parsedVersion !== null) {
      await redis.set(key, String(parsedVersion), {
        ex: USER_SESSION_VERSION_TTL_SECONDS,
      });
    } else {
      await redis.del(key);
    }
  } catch (error) {
    console.warn(
      "[auth-session] Failed to clear user disabled marker in Redis:",
      sanitizeDbErrorMessage(error)
    );
  }
}

async function renewSessionInDb(
  db: DbClient,
  tokenHash: string
): Promise<string | null> {
  const nextExpiresAt = new Date(
    Date.now() + SESSION_TTL_SECONDS * 1000
  ).toISOString();
  const rows = await db.query(
    `UPDATE user_sessions
     SET expires_at = $2::timestamptz,
         last_seen_at = NOW()
     WHERE token_hash = $1
       AND expires_at > NOW()
       AND expires_at < NOW() + INTERVAL '15 days'
     RETURNING expires_at`,
    [tokenHash, nextExpiresAt]
  );
  if (rows.length === 0) {
    return null;
  }
  return toIsoString(rows[0]!.expires_at);
}

function scheduleExpiredSessionCleanup(db: DbClient): void {
  try {
    after(async () => {
      try {
        await db.query(
          `DELETE FROM user_sessions
           WHERE token_hash IN (
             SELECT token_hash
             FROM user_sessions
             WHERE expires_at < NOW()
             LIMIT 100
           )`
        );
      } catch (error) {
        console.warn(
          "[auth-session] Async expired session cleanup failed:",
          sanitizeDbErrorMessage(error)
        );
      }
    });
  } catch {
  }
}

/**
 * Resolve a raw `vg_session` token string into an authenticated active `AuthUser`
 * (excluding disabled accounts).
 * - Returns null user with ZERO Redis/Neon calls when the token is absent or blank.
 * - Reads Redis `auth:sess:{tokenHash}` first, falling back to Neon on miss.
 * - Throws `AccountDbUnavailableError` when a token is present, Redis misses, and Neon fails.
 */
export async function resolveSessionByToken(
  rawTokenInput: string | null | undefined,
  options?: ResolveSessionOptions
): Promise<SessionResolution> {
  const rawToken =
    typeof rawTokenInput === "string" ? rawTokenInput.trim() : "";
  if (!rawToken) {
    return { user: null, tokenHash: null, refreshedCookieValue: null };
  }

  const tokenHash = hashSessionToken(rawToken);
  const redis = getRedis();
  const skipReadCache =
    options?.authoritative === true || Date.now() < bypassSessionReadCacheUntil;
  const allowRenew = options?.allowRenew !== false;
  let staleCachedVersion = false;

  if (redis && !skipReadCache) {
    try {
      const rawCached = await redis.get(sessionCacheKey(tokenHash));
      if (rawCached === SESSION_REVOKED_MARKER) {
        return { user: null, tokenHash: null, refreshedCookieValue: null };
      }

      const cached = parseCachedSession(rawCached);
      if (cached) {
        const expiresAtMs = Date.parse(cached.expiresAt);
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
          await deleteSessionCacheKeys([tokenHash]);
          return { user: null, tokenHash: null, refreshedCookieValue: null };
        }

        const rawUserVer = await redis.get(userSessionVersionKey(cached.userId));
        if (rawUserVer === USER_DISABLED_MARKER) {
          try {
            await redis.set(sessionCacheKey(tokenHash), SESSION_REVOKED_MARKER, {
              ex: SESSION_CACHE_TTL_SECONDS,
            });
          } catch {
          }
          return { user: null, tokenHash: null, refreshedCookieValue: null };
        }

        const parsedUserVer = parseStrictPositiveInt(rawUserVer);
        if (parsedUserVer !== null && parsedUserVer > cached.sessionVersion) {
          staleCachedVersion = true;
        } else {
          const user: AuthUser = {
            id: cached.userId,
            username: cached.username,
            role: cached.role,
            mustChangePassword: cached.mustChangePassword,
            hasEmail: cached.hasEmail,
            emailMasked: cached.emailMasked,
            historyPaused: cached.historyPaused,
            createdAt: cached.createdAt,
          };

          let refreshedCookieValue: string | null = null;
          const remainingSeconds = Math.floor((expiresAtMs - Date.now()) / 1000);
          if (allowRenew && remainingSeconds < SESSION_RENEW_THRESHOLD_SECONDS) {
            try {
              const lockAcquired = await redis.set(
                `${SESSION_RENEW_LOCK_PREFIX}${tokenHash}`,
                "1",
                { ex: SESSION_RENEW_DEBOUNCE_SECONDS, nx: true }
              );
              if (lockAcquired) {
                const db = getDb();
                if (db) {
                  const renewedExpiry = await renewSessionInDb(db, tokenHash);
                  if (renewedExpiry) {
                    refreshedCookieValue = rawToken;
                  }
                }
              }
            } catch {
            }
          }

          return { user, tokenHash, refreshedCookieValue };
        }
      }
    } catch (error) {
      console.warn(
        "[auth-session] Redis session read failed, falling back to DB:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  const db = getDb();
  if (!db) {
    throw new AccountDbUnavailableError();
  }

  let rows: DbRow[];
  try {
    rows = await db.query(
      `SELECT
         u.id AS user_id,
         u.username,
         u.role,
         u.must_change_password,
         (u.email_lower IS NOT NULL AND u.email_verified_at IS NOT NULL) AS has_email,
         u.email,
         u.history_paused,
         u.created_at,
         u.session_version,
         s.expires_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1
         AND s.expires_at > NOW()
         AND u.disabled_at IS NULL
         AND s.session_version = u.session_version
       LIMIT 1`,
      [tokenHash]
    );
  } catch (error) {
    throw new AccountDbUnavailableError(sanitizeDbErrorMessage(error));
  }

  if (rows.length === 0) {
    if (staleCachedVersion && redis) {
      try {
        await redis.set(sessionCacheKey(tokenHash), SESSION_REVOKED_MARKER, {
          ex: SESSION_CACHE_TTL_SECONDS,
        });
      } catch {
      }
    }
    return { user: null, tokenHash: null, refreshedCookieValue: null };
  }

  const row = rows[0]!;
  const user = mapUserRowToAuthUser(row);
  const sessionVersion = parsePositiveSessionVersion(row.session_version);
  let effectiveExpiresAt = toIsoString(row.expires_at);
  const expiresAtMs = Date.parse(effectiveExpiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return { user: null, tokenHash: null, refreshedCookieValue: null };
  }

  let refreshedCookieValue: string | null = null;
  const remainingSeconds = Math.floor((expiresAtMs - Date.now()) / 1000);
  if (allowRenew && remainingSeconds < SESSION_RENEW_THRESHOLD_SECONDS) {
    try {
      const renewedExpiry = await renewSessionInDb(db, tokenHash);
      if (renewedExpiry) {
        effectiveExpiresAt = renewedExpiry;
        refreshedCookieValue = rawToken;
      }
    } catch (error) {
      console.warn(
        "[auth-session] Sliding session renewal failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  await writeSessionCache(tokenHash, user, effectiveExpiresAt, sessionVersion, {
    onlyIfAbsent: !staleCachedVersion,
  });
  return { user, tokenHash, refreshedCookieValue };
}

/**
 * Resolve the current session from the request's `vg_session` cookie.
 */
export async function getSession(
  req: Request,
  options?: ResolveSessionOptions
): Promise<SessionResolution> {
  const rawToken = readSessionTokenFromRequest(req);
  return resolveSessionByToken(rawToken, options);
}

/**
 * Create a new persistent Member session in Neon (`SHA-256` token digest) using
 * an atomic `FOR UPDATE` Writable CTE that re-verifies account active status and
 * optional password hash / session version before inserting, seeds Redis cache
 * with `NX`, and schedules bounded expired-session cleanup via `after()`.
 */
export async function createSession(
  db: DbClient,
  user: AuthUser,
  options?: CreateSessionOptions
): Promise<CreatedSession> {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(
    Date.now() + SESSION_TTL_SECONDS * 1000
  ).toISOString();

  const expectedPasswordHash =
    typeof options?.expectedPasswordHash === "string"
      ? options.expectedPasswordHash
      : null;
  const expectedSessionVersion =
    options?.expectedSessionVersion != null &&
    Number.isSafeInteger(options.expectedSessionVersion) &&
    options.expectedSessionVersion >= 1
      ? options.expectedSessionVersion
      : null;

  const rows = await db.query(
    `WITH locked_user AS (
       SELECT
         id,
         username,
         role,
         must_change_password,
         email,
         email_lower,
         email_verified_at,
         history_paused,
         created_at,
         session_version
       FROM users
       WHERE id = $2
         AND disabled_at IS NULL
         AND ($4::text IS NULL OR password_hash = $4)
         AND ($5::bigint IS NULL OR session_version = $5)
       FOR UPDATE
     ),
     inserted_session AS (
       INSERT INTO user_sessions (token_hash, user_id, expires_at, session_version)
       SELECT $1, id, $3::timestamptz, session_version
       FROM locked_user
       RETURNING token_hash, expires_at, session_version
     )
     SELECT
       i.token_hash,
       i.expires_at,
       i.session_version
     FROM inserted_session i`,
    [tokenHash, user.id, expiresAt, expectedPasswordHash, expectedSessionVersion]
  );

  if (rows.length === 0) {
    throw new SessionCreationRejectedError();
  }

  const sessionVersion = parsePositiveSessionVersion(
    rows[0]?.session_version ?? expectedSessionVersion
  );

  await writeSessionCache(tokenHash, user, expiresAt, sessionVersion, {
    onlyIfAbsent: true,
  });
  scheduleExpiredSessionCleanup(db);

  return { token, tokenHash, expiresAt };
}

/**
 * Revoke a single session by `tokenHash` in Neon and write its Redis revocation tombstone.
 */
export async function revokeSessionByHash(
  db: DbClient,
  tokenHash: string
): Promise<void> {
  await db.query("DELETE FROM user_sessions WHERE token_hash = $1", [
    tokenHash,
  ]);
  await markSessionsRevoked([tokenHash]);
  scheduleExpiredSessionCleanup(db);
}

function extractRevocationResult(rows: readonly DbRow[]): {
  tokenHashes: string[];
  sessionVersion: number | undefined;
} {
  const hashes = new Set<string>();
  let sessionVersion: number | undefined;

  for (const row of rows) {
    if (row.token_hashes !== undefined) {
      for (const h of extractSessionHashes(row.token_hashes)) {
        hashes.add(h);
      }
    }
    if (typeof row.token_hash === "string" && row.token_hash.length > 0) {
      hashes.add(row.token_hash);
    }
    const ver = parseStrictPositiveInt(row.session_version);
    if (ver !== null) {
      sessionVersion = ver;
    }
  }

  return { tokenHashes: Array.from(hashes), sessionVersion };
}

/**
 * Atomically bump `users.session_version`, revoke all sessions for `userId` in Neon,
 * and write Redis revocation tombstones + updated user session version.
 */
export async function revokeAllUserSessions(
  db: DbClient,
  userId: number
): Promise<void> {
  const rows = await db.query(
    `WITH bumped_user AS (
       UPDATE users
       SET session_version = session_version + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING session_version
     ),
     deleted_sessions AS (
       DELETE FROM user_sessions
       WHERE user_id = $1
       RETURNING token_hash
     )
     SELECT
       (SELECT session_version FROM bumped_user) AS session_version,
       (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes`,
    [userId]
  );
  const { tokenHashes, sessionVersion } = extractRevocationResult(rows);
  await markSessionsRevoked(tokenHashes, {
    userId,
    minSessionVersion: sessionVersion,
  });
}

/**
 * Atomically bump `users.session_version`, revoke all sessions for `userId` EXCEPT
 * `keepTokenHash`, delete the kept session's old cache entry (never tombstoning it),
 * and write Redis revocation tombstones + updated user session version.
 */
export async function revokeOtherUserSessions(
  db: DbClient,
  userId: number,
  keepTokenHash: string
): Promise<void> {
  const rows = await db.query(
    `WITH bumped_user AS (
       UPDATE users
       SET session_version = session_version + 1,
           updated_at = NOW()
       WHERE id = $1
       RETURNING session_version
     ),
     upgraded_kept_session AS (
       UPDATE user_sessions
       SET session_version = (SELECT session_version FROM bumped_user)
       WHERE user_id = $1
         AND token_hash = $2
         AND EXISTS (SELECT 1 FROM bumped_user)
       RETURNING token_hash
     ),
     deleted_sessions AS (
       DELETE FROM user_sessions
       WHERE user_id = $1
         AND token_hash <> $2
       RETURNING token_hash
     )
     SELECT
       (SELECT session_version FROM bumped_user) AS session_version,
       (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes`,
    [userId, keepTokenHash]
  );
  const { tokenHashes, sessionVersion } = extractRevocationResult(rows);
  await deleteSessionCacheKeys([keepTokenHash]);
  await markSessionsRevoked(
    tokenHashes.filter((h) => h !== keepTokenHash),
    {
      userId,
      minSessionVersion: sessionVersion,
    }
  );
}

/**
 * Mark an already-deleted set of `token_hash` values as revoked in Redis via tombstones
 * and optional user-level session version / disabled marker.
 */
export async function evictSessionCaches(
  tokenHashes: readonly string[],
  options?: SessionRevocationOptions
): Promise<void> {
  await markSessionsRevoked(tokenHashes, options);
}

/**
 * Evict Redis session cache entries for all active sessions of `userId`
 * after profile/settings mutations (e.g., email bind/unbind, history_paused toggle).
 */
export async function invalidateUserSessionCaches(
  db: DbClient,
  userId: number
): Promise<void> {
  const rows = await db.query(
    "SELECT token_hash FROM user_sessions WHERE user_id = $1",
    [userId]
  );
  const { tokenHashes } = extractRevocationResult(rows);
  await deleteSessionCacheKeys(tokenHashes);
}

/**
 * Cookie options for setting or refreshing `vg_session`.
 */
export function buildSessionCookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge,
    secure: process.env.NODE_ENV === "production",
  };
}

/**
 * Cookie options for clearing `vg_session`.
 */
export function clearSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
    expires: new Date(0),
    secure: process.env.NODE_ENV === "production",
  };
}

/**
 * Attach a newly issued or sliding-renewed `vg_session` cookie onto a `NextResponse`.
 */
export function applySessionCookie(
  res: NextResponse,
  token: string
): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, token, buildSessionCookieOptions());
  return res;
}

/**
 * Conditionally attach a sliding-renewed `vg_session` cookie when `token` is present.
 */
export function applyRefreshedSessionCookie<T extends NextResponse>(
  res: T,
  token: string | null | undefined
): T {
  if (token) {
    applySessionCookie(res, token);
  }
  return res;
}

/**
 * Clear the `vg_session` cookie onto a `NextResponse`.
 */
export function clearSessionCookie(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE_NAME, "", clearSessionCookieOptions());
  return res;
}
