import {
  type AdminPopularItem,
  type AdminPopularRemoveWindow,
  type AdminPopularResponse,
  type AdminPopularWindow,
  POPULAR_WINDOWS,
  parsePositiveIntId,
} from "./account-types";
import { AccountDbUnavailableError } from "./auth-session";
import { getDb, type DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import {
  getCurrentPopularPeriod,
  POPULAR_WINDOW_RETENTION_DAYS,
  resolvePopularPeriod,
} from "./popular-periods";
import { getRedis } from "./redis";
import type { GalleryListItem } from "./types";

const PV_ZSET = "gallery:pv";
const INFO_HASH = "gallery:info";
const HIDDEN_SET_KEY = "gallery:hidden";
const VISIBILITY_PREFIX = "gallery:vis:";
const LIKES_CACHE_PREFIX = "gallery:likes:";
const LIKE_WINDOW_LOCK_PREFIX = "like:window_lock:";
const LIKE_APPLIED_PREFIX = "gallery:like:applied:";
const LIKE_REVOKED_PREFIX = "gallery:like:revoked:";
const POPULAR_CLEARED_PREFIX = "gallery:popular:cleared:";
const LIKE_APPLIED_FAILED_MARKER = "__FAILED__";
const LIKE_REVOKED_TTL_S = 300;
const LIKE_FAILED_TTL_S = 300;

export const PV_WEIGHT = 1;
export const LIKE_WEIGHT = 5;
export const GALLERY_LIKES_CACHE_TTL_S = 300;

const MERGE_INFO_SCRIPT = `
local incoming = cjson.decode(ARGV[2])
local current_raw = redis.call("HGET", KEYS[1], ARGV[1])
if current_raw then
  local decoded, current = pcall(cjson.decode, current_raw)
  if decoded and incoming.cover_id == nil and current.cover_id ~= nil then
    incoming.cover_id = current.cover_id
  end
end
redis.call("HSET", KEYS[1], ARGV[1], cjson.encode(incoming))
return 1
`;

const MERGE_INFO_IF_MISSING_SCRIPT = `
if redis.call("HEXISTS", KEYS[1], ARGV[1]) == 1 then
  return 0
end
redis.call("HSET", KEYS[1], ARGV[1], ARGV[2])
return 1
`;

export const SAFE_ZINCRBY_FLOOR_SCRIPT = `
local cur = redis.call("ZSCORE", KEYS[1], ARGV[1])
if not cur then
  return 0
end
local next_score = tonumber(cur) + tonumber(ARGV[2])
if next_score <= 0 then
  redis.call("ZREM", KEYS[1], ARGV[1])
  return 0
end
redis.call("ZADD", KEYS[1], next_score, ARGV[1])
return 1
`;

/** Popular boards: all-time cumulative + calendar windows. */
export type PopularWindow = AdminPopularWindow;

export { POPULAR_WINDOWS };

const LIKE_RECEIPT_TTL_S = POPULAR_WINDOW_RETENTION_DAYS.month * 86_400;
const LIKE_WINDOW_LOCK_TTL_S = 62 * 86_400;

const WINDOW_TTL_S: Record<Exclude<PopularWindow, "all">, number> = {
  day: POPULAR_WINDOW_RETENTION_DAYS.day * 86_400,
  week: POPULAR_WINDOW_RETENTION_DAYS.week * 86_400,
  month: POPULAR_WINDOW_RETENTION_DAYS.month * 86_400,
};

/** Rankings deeper than this are not served (bounds per-page Redis fan-out). */
const MAX_BOARD_DEPTH = 500;

function windowKey(
  window: PopularWindow,
  now = new Date(),
  period?: string | null
): string {
  if (window === "all") return PV_ZSET;
  const resolvedPeriod = period ?? getCurrentPopularPeriod(window, now);
  return `gallery:pv:${window}:${resolvedPeriod}`;
}

export interface GalleryViewInput {
  id: number;
  title: string;
  coverId: number;
  category: string | null;
  imageCount: number;
}

/**
 * Record one gallery detail view into Redis: all-time ZSET + day/week/month
 * window ZSETs (TTL'd), plus the card snapshot HASH.
 * Fail-open: missing Redis or errors are logged and swallowed.
 */
export async function recordGalleryView(input: GalleryViewInput): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  const id = input.id;
  const member = String(id);
  const snapshot = buildInfoSnapshot({
    title: input.title,
    category: input.category,
    imageCount: input.imageCount,
    coverId: input.coverId,
  });

  try {
    const now = new Date();
    const p = redis.pipeline();
    p.zincrby(PV_ZSET, PV_WEIGHT, member);
    for (const w of ["day", "week", "month"] as const) {
      const key = windowKey(w, now);
      p.zincrby(key, PV_WEIGHT, member);
      p.expire(key, WINDOW_TTL_S[w]);
    }
    p.eval(MERGE_INFO_SCRIPT, [INFO_HASH], [member, JSON.stringify(snapshot)]);
    await p.exec();
  } catch (error) {
    console.error(
      "[gallery-views] record failed:",
      sanitizeDbErrorMessage(error)
    );
  }
}

function buildInfoSnapshot(input: {
  title: string;
  category: string | null | undefined;
  imageCount: number | null | undefined;
  coverId: number | null | undefined;
}): InfoHash {
  const title = input.title.slice(0, 200);
  const category = (input.category ?? "").slice(0, 100);
  const imageCount = Math.max(0, Math.floor(input.imageCount ?? 0) || 0);
  const coverId = Math.max(0, Math.floor(input.coverId ?? 0) || 0);
  const snapshot: InfoHash = {
    title,
    category,
    image_count: imageCount,
    updated_at: new Date().toISOString(),
  };
  // Never overwrite a good cover with 0 from a bad snapshot.
  if (coverId > 0) {
    snapshot.cover_id = coverId;
  }
  return snapshot;
}

type InfoHash = {
  title?: string;
  cover_id?: string | number;
  category?: string;
  image_count?: string | number;
  updated_at?: string;
};

function parseInfoHash(value: unknown): InfoHash | null {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as InfoHash;
}

function mapInfoToListItem(id: number, hash: InfoHash | null): GalleryListItem | null {
  if (!hash) return null;

  const title = (hash.title ?? "").trim();
  const coverId = Math.max(0, parseInt(String(hash.cover_id || "0"), 10) || 0);
  if (!title && coverId <= 0) return null;

  return {
    id,
    title: title || `Gallery #${id}`,
    series_number: null,
    category: hash.category?.trim() ? hash.category.trim() : null,
    image_count: Math.max(
      0,
      parseInt(String(hash.image_count || "0"), 10) || 0
    ),
    status: "active",
    updated_at: hash.updated_at || new Date(0).toISOString(),
    cover:
      coverId > 0
        ? {
            image_id: coverId,
            width: null,
            height: null,
            orientation: null,
          }
        : null,
  };
}

export interface PopularPage {
  items: GalleryListItem[];
  /** Board size actually served (ZSET cardinality capped at MAX_BOARD_DEPTH). */
  total: number;
  /** Raw consumed cursor — advances past skipped incomplete snapshots. */
  next_offset: number;
  has_next: boolean;
  /** Active UTC+8 period key for day/week/month boards, or null for all-time. */
  period?: string | null;
}

/**
 * Top galleries by Composite Popularity Score within a time window (current or retained historical period).
 * Pure Redis + authoritative DB hidden check — no upstream fetch. Fail-open → empty page.
 */
export async function getPopularGalleries(opts?: {
  window?: PopularWindow;
  period?: string | null;
  limit?: number;
  offset?: number;
  now?: Date;
}): Promise<PopularPage> {
  const redis = getRedis();
  const win = opts?.window ?? "all";
  const now = opts?.now ?? new Date();
  const offset = Math.max(0, Math.floor(opts?.offset ?? 0) || 0);
  const n = Math.min(24, Math.max(1, Math.floor(opts?.limit ?? 12) || 12));
  const resolvedPeriod = resolvePopularPeriod(win, opts?.period, now);
  const activePeriod = resolvedPeriod.ok ? resolvedPeriod.period : null;
  const emptyPage = (total = 0): PopularPage => ({
    items: [],
    total,
    next_offset: offset,
    has_next: false,
    period: activePeriod,
  });
  if (!resolvedPeriod.ok || !redis) return emptyPage();

  try {
    const key = windowKey(win, now, activePeriod);
    // Same round trip: board size + the slice we might need (covers n+8 slack).
    const board = redis.pipeline();
    board.zcard(key);
    board.zrange<string[]>(key, offset, offset + n + 8 - 1, { rev: true });
    const [card, ranked] = await board.exec<[number, string[]]>();
    const total = Math.min(typeof card === "number" ? card : 0, MAX_BOARD_DEPTH);
    if (offset >= total) return emptyPage(total);

    const members = (ranked ?? []).slice(0, total - offset);
    if (!members.length) return emptyPage(total);

    const ids = members
      .map((m) => parseInt(String(m), 10))
      .filter((id) => Number.isFinite(id) && id > 0);

    if (!ids.length) return emptyPage(total);

    const hiddenIds = new Set<number>();
    let visibilityVerified = false;

    // 1. Prefer verified Redis hidden mirror first (avoids Neon point query on every popular read)
    const redisVisCheck = async (): Promise<boolean> => {
      const needSetCheck: number[] = [];
      const unresolvedSet = new Set<number>();
      let unresolvedHitCount = 0;

      if (typeof (redis as { mget?: unknown }).mget === "function") {
        try {
          const visValues = await redis.mget<(string | null)[]>(
            ...ids.map((id) => `${VISIBILITY_PREFIX}${id}`)
          );
          for (let i = 0; i < ids.length; i++) {
            const id = ids[i]!;
            const val = Array.isArray(visValues) ? visValues[i] : null;
            if (val === "hidden") {
              hiddenIds.add(id);
            } else {
              needSetCheck.push(id);
              if (val !== "visible") unresolvedSet.add(id);
            }
          }
        } catch (error) {
          console.warn(
            "[gallery-views] visibility mget failed:",
            sanitizeDbErrorMessage(error)
          );
          return false;
        }
      } else {
        for (const id of ids) {
          needSetCheck.push(id);
          unresolvedSet.add(id);
        }
      }

      if (needSetCheck.length > 0) {
        if (
          typeof (redis as { smismember?: unknown }).smismember !== "function"
        ) {
          return false;
        }
        try {
          const flags = await redis.smismember(
            HIDDEN_SET_KEY,
            needSetCheck.map(String)
          );
          if (!Array.isArray(flags) || flags.length !== needSetCheck.length) {
            return false;
          }
          for (let i = 0; i < needSetCheck.length; i++) {
            const id = needSetCheck[i]!;
            if (Number(flags[i]) === 1) {
              hiddenIds.add(id);
              if (unresolvedSet.has(id)) unresolvedHitCount += 1;
            }
          }
        } catch (error) {
          console.warn(
            "[gallery-views] hidden check failed:",
            sanitizeDbErrorMessage(error)
          );
          return false;
        }
      }

      if (unresolvedSet.size > 0 && unresolvedHitCount < unresolvedSet.size) {
        const canProbeReady =
          typeof (redis as { get?: unknown }).get === "function" ||
          typeof (redis as { exists?: unknown }).exists === "function";
        if (!canProbeReady) return false;
        try {
          let ready = false;
          if (typeof (redis as { get?: unknown }).get === "function") {
            const marker = await redis.get<string | number | boolean | null>(
              "gallery:hidden:ready"
            );
            ready = marker === "1" || marker === 1 || marker === true;
          } else if (
            typeof (redis as { exists?: unknown }).exists === "function"
          ) {
            const count = await (
              redis as { exists: (key: string) => Promise<number> }
            ).exists("gallery:hidden:ready");
            ready = Number(count) > 0;
          }
          if (!ready) return false;
        } catch (error) {
          console.warn(
            "[gallery-views] hidden ready probe failed:",
            sanitizeDbErrorMessage(error)
          );
          return false;
        }
      }

      return true;
    };

    visibilityVerified = await redisVisCheck();

    // 2. Fallback to authoritative batch Neon lookup when Redis mirror is cold or unavailable
    if (!visibilityVerified) {
      hiddenIds.clear();
      let db: DbClient | null = null;
      let dbConfigured = false;
      try {
        db = getDb();
        dbConfigured = db !== null;
      } catch (error) {
        dbConfigured = true;
        console.warn(
          "[gallery-views] getDb failed during popular hidden filter:",
          sanitizeDbErrorMessage(error)
        );
      }

      if (db) {
        try {
          const hiddenRows = await db.query(
            "SELECT id FROM galleries WHERE id = ANY($1::int[]) AND hidden_at IS NOT NULL",
            [ids]
          );
          for (const row of hiddenRows) {
            const hiddenId = parsePositiveIntId(row.id);
            if (hiddenId !== null) {
              hiddenIds.add(hiddenId);
            }
          }
          visibilityVerified = true;
        } catch (error) {
          console.warn(
            "[gallery-views] DB hidden filter failed:",
            sanitizeDbErrorMessage(error)
          );
        }
      } else if (!dbConfigured) {
        // Neither DB nor Redis hidden-ready mirror is configured (local dev / unit tests without DB)
        if (typeof (redis as { smismember?: unknown }).smismember === "function") {
          try {
            const flags = await redis.smismember(
              HIDDEN_SET_KEY,
              ids.map(String)
            );
            if (Array.isArray(flags)) {
              for (let i = 0; i < ids.length; i++) {
                if (Number(flags[i]) === 1) hiddenIds.add(ids[i]!);
              }
            }
            visibilityVerified = true;
          } catch (error) {
            console.warn(
              "[gallery-views] hidden check failed:",
              sanitizeDbErrorMessage(error)
            );
          }
        } else {
          visibilityVerified = true;
        }
      }
    }

    if (!visibilityVerified) {
      return emptyPage();
    }

    const visibleIds =
      hiddenIds.size > 0 ? ids.filter((id) => !hiddenIds.has(id)) : ids;
    const snapshots =
      visibleIds.length > 0
        ? await redis.hmget<Record<string, InfoHash | string | null>>(
            INFO_HASH,
            ...visibleIds.map(String)
          )
        : {};

    const items: GalleryListItem[] = [];
    let scanned = 0;
    for (let i = 0; i < ids.length && items.length < n; i++) {
      scanned = i + 1;
      const id = ids[i]!;
      if (hiddenIds.has(id)) continue;
      const item = mapInfoToListItem(
        id,
        parseInfoHash(snapshots?.[String(id)])
      );
      if (item) items.push(item);
    }

    const nextOffset = offset + scanned;
    return {
      items,
      total,
      next_offset: nextOffset,
      has_next: nextOffset < total,
      period: activePeriod,
    };
  } catch (error) {
    console.error(
      "[gallery-views] getPopular failed:",
      sanitizeDbErrorMessage(error)
    );
    return emptyPage();
  }
}

export interface GalleryLikeSnapshot {
  title?: string | null;
  coverId?: number | null;
  category?: string | null;
  imageCount?: number | null;
}

export interface LikeRollbackEntry {
  userId: number;
  galleryId: number;
  createdAt: string | Date;
}

/**
 * Extract `LikeRollbackEntry[]` from CTE `json_agg(json_build_object('gallery_id', ..., 'created_at', ...))`.
 */
export function extractRollbackLikes(
  userId: number,
  rawLikes: unknown
): LikeRollbackEntry[] {
  let list: unknown[] = [];
  if (Array.isArray(rawLikes)) {
    list = rawLikes;
  } else if (typeof rawLikes === "string") {
    try {
      const parsed = JSON.parse(rawLikes);
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    } catch {
      list = [];
    }
  }
  const entries: LikeRollbackEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const galleryId = Number(rec.gallery_id);
    if (!Number.isSafeInteger(galleryId) || galleryId <= 0) continue;
    const createdAt = rec.created_at;
    if (typeof createdAt !== "string" && !(createdAt instanceof Date)) {
      continue;
    }
    entries.push({ userId, galleryId, createdAt });
  }
  return entries;
}

export interface ApplyGalleryLikeScoreOptions {
  createdAt?: Date | string;
}

export interface RemoveFromPopularResult {
  ok: boolean;
  reason?: "invalid" | "unconfigured" | "redis_error";
}

interface AppliedLikeReceipt {
  createdAtMs: number;
  all: boolean;
  windows: string[];
}

const TIME_WINDOWS = ["day", "week", "month"] as const;

function likesCacheKey(galleryId: number): string {
  return `${LIKES_CACHE_PREFIX}${galleryId}`;
}

function likeWindowLockKey(userId: number, galleryId: number): string {
  return `${LIKE_WINDOW_LOCK_PREFIX}${userId}:${galleryId}`;
}

function likeAppliedKey(userId: number, galleryId: number): string {
  return `${LIKE_APPLIED_PREFIX}${userId}:${galleryId}`;
}

function likeRevokedKey(userId: number, galleryId: number): string {
  return `${LIKE_REVOKED_PREFIX}${userId}:${galleryId}`;
}

export function popularClearedKey(
  scope: PopularWindow,
  galleryId: number
): string {
  return `${POPULAR_CLEARED_PREFIX}${scope}:${galleryId}`;
}

async function readManyKeys(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  keys: readonly string[]
): Promise<unknown[]> {
  if (typeof (redis as { mget?: unknown }).mget === "function") {
    const res = await redis.mget<unknown[]>(...keys);
    return Array.isArray(res) ? res : [];
  }
  return Promise.all(keys.map((k) => redis.get(k)));
}

function parseClearedTimestamps(
  values: readonly unknown[],
  offset = 0
): Record<PopularWindow, number | null> {
  return {
    day: parseTimestampMs(values[offset]),
    week: parseTimestampMs(values[offset + 1]),
    month: parseTimestampMs(values[offset + 2]),
    all: parseTimestampMs(values[offset + 3]),
  };
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parseAppliedLikeReceipt(raw: unknown): AppliedLikeReceipt | null {
  if (raw === null || raw === undefined || raw === LIKE_APPLIED_FAILED_MARKER) {
    return null;
  }
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const rec = parsed as Record<string, unknown>;
  if (typeof rec.all !== "boolean" || !Array.isArray(rec.windows)) {
    return null;
  }
  const createdAtMs = parseTimestampMs(rec.createdAtMs) ?? 0;
  const windows = rec.windows.filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
  return {
    createdAtMs,
    all: rec.all,
    windows,
  };
}

function parseWindowLocks(raw: unknown): Set<string> {
  if (!raw) return new Set();
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw.split(",").map((s) => s.trim()).filter(Boolean);
    }
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(
    parsed.filter((item): item is string => typeof item === "string" && item.length > 0)
  );
}

async function readWindowLocks(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  lockKey: string
): Promise<Set<string>> {
  try {
    return parseWindowLocks(await redis.get(lockKey));
  } catch {
    return new Set();
  }
}

/**
 * Read public gallery like count from Redis cache (`gallery:likes:{id}`),
 * falling back to Postgres `user_likes` and caching for 300s on miss.
 * Throws `AccountDbUnavailableError` when cache misses and DB is unavailable/errors.
 */
export async function getGalleryLikeCount(
  db: DbClient | null,
  galleryId: number
): Promise<number> {
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) {
    return 0;
  }

  const redis = getRedis();
  if (redis) {
    try {
      const cached = await redis.get(likesCacheKey(galleryId));
      if (cached !== null && cached !== undefined) {
        const count =
          typeof cached === "number"
            ? cached
            : Number.parseInt(String(cached), 10);
        if (Number.isFinite(count) && count >= 0) {
          return Math.floor(count);
        }
      }
    } catch (error) {
      console.warn(
        "[gallery-views] like count cache read failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  if (!db) {
    throw new AccountDbUnavailableError();
  }

  let rows: Record<string, unknown>[];
  try {
    rows = await db.query(
      "SELECT COUNT(*)::int AS count FROM user_likes WHERE gallery_id = $1",
      [galleryId]
    );
  } catch (error) {
    throw new AccountDbUnavailableError(sanitizeDbErrorMessage(error));
  }

  const rawCount = Number(rows[0]?.count ?? 0);
  const count =
    Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;

  if (redis) {
    try {
      await redis.set(likesCacheKey(galleryId), count, {
        ex: GALLERY_LIKES_CACHE_TTL_S,
      });
    } catch (error) {
      console.warn(
        "[gallery-views] like count cache write failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  return count;
}

/**
 * Evict cached public like count for a gallery.
 * Returns `true` when evicted or when Redis is unconfigured; returns `false` on invalid ID or Redis errors.
 */
export async function invalidateGalleryLikeCount(
  galleryId: number
): Promise<boolean> {
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) return false;
  const redis = getRedis();
  if (!redis) return true;
  try {
    await redis.del(likesCacheKey(galleryId));
    return true;
  } catch (error) {
    console.warn(
      "[gallery-views] like count cache invalidate failed:",
      sanitizeDbErrorMessage(error)
    );
    return false;
  }
}

/**
 * Add `+5` Composite Popularity Score for an active Member Like,
 * aligning day/week/month UTC+8 windows to `options.createdAt` (DB `created_at`),
 * skipping out-of-order already-revoked likes and locked windows, recording an
 * applied receipt (`gallery:like:applied:{userId}:{galleryId}`) or failure marker,
 * optionally refreshing `gallery:info`, and invalidating `gallery:likes:{id}`.
 */
export async function applyGalleryLikeScore(
  userId: number,
  galleryId: number,
  infoSnapshot?: GalleryLikeSnapshot,
  options?: ApplyGalleryLikeScoreOptions
): Promise<void> {
  if (!Number.isSafeInteger(userId) || userId <= 0) return;
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) return;

  const redis = getRedis();
  if (!redis) return;

  let createdDate = new Date();
  if (options?.createdAt !== undefined && options?.createdAt !== null) {
    const candidate =
      options.createdAt instanceof Date
        ? options.createdAt
        : new Date(options.createdAt);
    if (Number.isFinite(candidate.getTime())) {
      createdDate = candidate;
    }
  }
  const createdAtMs = createdDate.getTime();
  const appliedKey = likeAppliedKey(userId, galleryId);
  const revokedKey = likeRevokedKey(userId, galleryId);

  try {
    const rawRevoked = await redis.get(revokedKey);
    const revokedMs = parseTimestampMs(rawRevoked);
    if (revokedMs !== null && revokedMs >= createdAtMs) {
      return;
    }

    const member = String(galleryId);
    const lockedKeys = await readWindowLocks(
      redis,
      likeWindowLockKey(userId, galleryId)
    );

    const appliedWindows: string[] = [];
    const p = redis.pipeline();
    p.zincrby(PV_ZSET, LIKE_WEIGHT, member);
    for (const w of TIME_WINDOWS) {
      const key = windowKey(w, createdDate);
      if (lockedKeys.has(key)) continue;
      p.zincrby(key, LIKE_WEIGHT, member);
      p.expire(key, WINDOW_TTL_S[w]);
      appliedWindows.push(key);
    }

    const cleanTitle = (infoSnapshot?.title ?? "").trim();
    const cleanCoverId = Math.max(
      0,
      Math.floor(infoSnapshot?.coverId ?? 0) || 0
    );
    if (cleanTitle || cleanCoverId > 0) {
      const snapshot = buildInfoSnapshot({
        title: cleanTitle || `Gallery #${galleryId}`,
        category: infoSnapshot?.category,
        imageCount: infoSnapshot?.imageCount,
        coverId: cleanCoverId,
      });
      p.eval(
        MERGE_INFO_IF_MISSING_SCRIPT,
        [INFO_HASH],
        [member, JSON.stringify(snapshot)]
      );
    }

    const receipt: AppliedLikeReceipt = {
      createdAtMs,
      all: true,
      windows: appliedWindows,
    };
    p.set(appliedKey, JSON.stringify(receipt), { ex: LIKE_RECEIPT_TTL_S });
    p.del(likesCacheKey(galleryId));
    await p.exec();
  } catch (error) {
    console.error(
      "[gallery-views] apply like score failed:",
      sanitizeDbErrorMessage(error)
    );
    try {
      await redis.set(appliedKey, LIKE_APPLIED_FAILED_MARKER, {
        ex: LIKE_FAILED_TTL_S,
      });
    } catch {
    }
  }
}

const ROLLBACK_CONCURRENCY = 10;

async function rollbackSingleGalleryLike(
  redis: NonNullable<ReturnType<typeof getRedis>>,
  entry: LikeRollbackEntry,
  now: Date,
  currentKeys: Record<(typeof TIME_WINDOWS)[number], string>,
  validCurrentKeys: ReadonlySet<string>,
  recordWindowLock: boolean
): Promise<void> {
  if (
    !Number.isSafeInteger(entry.userId) ||
    entry.userId <= 0 ||
    !Number.isSafeInteger(entry.galleryId) ||
    entry.galleryId <= 0
  ) {
    return;
  }

  try {
    const member = String(entry.galleryId);
    const lockKey = likeWindowLockKey(entry.userId, entry.galleryId);
    const appliedKey = likeAppliedKey(entry.userId, entry.galleryId);
    const revokedKey = likeRevokedKey(entry.userId, entry.galleryId);
    const createdDate =
      entry.createdAt instanceof Date
        ? entry.createdAt
        : new Date(entry.createdAt);
    const hasValidCreated = Number.isFinite(createdDate.getTime());
    const createdAtMs = hasValidCreated ? createdDate.getTime() : now.getTime();

    const readValues = await readManyKeys(redis, [
      revokedKey,
      appliedKey,
      lockKey,
      ...POPULAR_WINDOWS.map((w) => popularClearedKey(w, entry.galleryId)),
    ]);
    const [rawRevoked, rawApplied, rawLocks] = readValues;

    const existingRevokedMs = parseTimestampMs(rawRevoked);
    const nextRevokedMs =
      existingRevokedMs !== null && existingRevokedMs > createdAtMs
        ? existingRevokedMs
        : createdAtMs;

    const p = redis.pipeline();
    p.set(revokedKey, String(nextRevokedMs), { ex: LIKE_REVOKED_TTL_S });

    if (rawApplied === LIKE_APPLIED_FAILED_MARKER) {
      p.del(appliedKey);
      p.del(likesCacheKey(entry.galleryId));
      if (!recordWindowLock) {
        p.del(lockKey);
      }
      await p.exec();
      return;
    }

    const receipt = parseAppliedLikeReceipt(rawApplied);
    if (
      receipt &&
      hasValidCreated &&
      receipt.createdAtMs > 0 &&
      receipt.createdAtMs !== createdAtMs
    ) {
      // Receipt belongs to a different like (e.g. a rapid subsequent re-like);
      // keep that receipt intact and do not subtract its score.
      p.del(likesCacheKey(entry.galleryId));
      await p.exec();
      return;
    }

    if (
      (rawApplied === null || rawApplied === undefined) &&
      hasValidCreated &&
      Date.now() - createdAtMs < LIKE_REVOKED_TTL_S * 1000
    ) {
      // Recent like without an applied receipt means applyGalleryLikeScore has not
      // committed yet (or is racing in-flight); keep the revoked watermark to block
      // any delayed apply and skip ZSET -5 so existing PV scores are never eroded.
      if (!recordWindowLock) {
        p.del(lockKey);
      }
      p.del(likesCacheKey(entry.galleryId));
      await p.exec();
      return;
    }

    const lockedKeys = parseWindowLocks(rawLocks);
    const clearedAt = parseClearedTimestamps(readValues, 3);
    const isClearedAtOrAfterLike = (scope: PopularWindow): boolean => {
      if (!hasValidCreated) return false;
      const clearedMs = clearedAt[scope];
      return clearedMs !== null && clearedMs >= createdAtMs;
    };

    if (rawApplied !== null && rawApplied !== undefined) {
      p.del(appliedKey);
    }

    const shouldDecrementAll = receipt ? receipt.all : true;
    if (shouldDecrementAll && !isClearedAtOrAfterLike("all")) {
      p.eval(
        SAFE_ZINCRBY_FLOOR_SCRIPT,
        [PV_ZSET],
        [member, String(-LIKE_WEIGHT)]
      );
    }

    let addedLock = false;
    const appliedWindowSet = receipt ? new Set(receipt.windows) : null;
    const decrementedKeys = new Set<string>();

    const resolveWindowFromKey = (
      key: string
    ): (typeof TIME_WINDOWS)[number] | null => {
      if (key.startsWith("gallery:pv:day:")) return "day";
      if (key.startsWith("gallery:pv:week:")) return "week";
      if (key.startsWith("gallery:pv:month:")) return "month";
      return null;
    };

    // Roll back every calendar window recorded in the applied receipt,
    // including historical day/week/month boards that are still queryable.
    if (appliedWindowSet) {
      for (const recordedKey of appliedWindowSet) {
        const scope = resolveWindowFromKey(recordedKey);
        if (!scope || decrementedKeys.has(recordedKey)) continue;
        if (!isClearedAtOrAfterLike(scope)) {
          p.eval(
            SAFE_ZINCRBY_FLOOR_SCRIPT,
            [recordedKey],
            [member, String(-LIKE_WEIGHT)]
          );
          decrementedKeys.add(recordedKey);
        }
      }
    }

    for (const w of TIME_WINDOWS) {
      const currKey = currentKeys[w];
      const isLocked = lockedKeys.has(currKey);
      const appliedInCurrentWindow = appliedWindowSet
        ? appliedWindowSet.has(currKey)
        : hasValidCreated && windowKey(w, createdDate) === currKey && !isLocked;

      if (appliedInCurrentWindow) {
        if (!decrementedKeys.has(currKey) && !isClearedAtOrAfterLike(w)) {
          p.eval(
            SAFE_ZINCRBY_FLOOR_SCRIPT,
            [currKey],
            [member, String(-LIKE_WEIGHT)]
          );
          decrementedKeys.add(currKey);
        }
      } else if (recordWindowLock && !isLocked) {
        lockedKeys.add(currKey);
        addedLock = true;
      }
    }

    if (!recordWindowLock) {
      p.del(lockKey);
    } else if (addedLock) {
      const boundedLocks = Array.from(lockedKeys).filter((k) =>
        validCurrentKeys.has(k)
      );
      p.set(lockKey, JSON.stringify(boundedLocks), {
        ex: LIKE_WINDOW_LOCK_TTL_S,
      });
    }

    p.del(likesCacheKey(entry.galleryId));
    await p.exec();
  } catch (error) {
    console.error(
      "[gallery-views] rollback like score failed:",
      sanitizeDbErrorMessage(error)
    );
  }
}

/**
 * Roll back `-5` Composite Popularity Score for one or more deleted likes
 * (single unlike or batch account deletion), setting a short-lived revoked watermark
 * to block delayed out-of-order score applications, honoring `gallery:like:applied`
 * receipts (skipping `"__FAILED__"` likes and only decrementing windows actually applied),
 * clamping scores >= 0 (`ZREM` at 0), and recording anti-farming window locks for
 * non-current windows when `recordWindowLock` is true.
 */
export async function rollbackGalleryLikeScores(
  entries: readonly LikeRollbackEntry[],
  options?: { recordWindowLock?: boolean }
): Promise<void> {
  if (entries.length === 0) return;
  const redis = getRedis();
  if (!redis) return;

  const recordWindowLock = options?.recordWindowLock ?? true;
  const now = new Date();
  const currentKeys = {
    day: windowKey("day", now),
    week: windowKey("week", now),
    month: windowKey("month", now),
  };
  const validCurrentKeys = new Set(Object.values(currentKeys));

  for (let i = 0; i < entries.length; i += ROLLBACK_CONCURRENCY) {
    await Promise.all(
      entries
        .slice(i, i + ROLLBACK_CONCURRENCY)
        .map((entry) =>
          rollbackSingleGalleryLike(
            redis,
            entry,
            now,
            currentKeys,
            validCurrentKeys,
            recordWindowLock
          )
        )
    );
  }
}

export type PopularRemovalTarget = AdminPopularRemoveWindow;

/**
 * Remove a gallery from one `/popular` ZSET window or all four windows (`day`, `week`, `month`, `all`).
 * Reports structured success/failure so admin mutation endpoints never falsely succeed on Redis outages.
 */
export async function removeGalleryFromPopular(
  galleryId: number,
  targetWindow: PopularRemovalTarget
): Promise<RemoveFromPopularResult> {
  if (!Number.isSafeInteger(galleryId) || galleryId <= 0) {
    return { ok: false, reason: "invalid" };
  }

  const redis = getRedis();
  if (!redis) {
    return { ok: false, reason: "unconfigured" };
  }

  const member = String(galleryId);
  try {
    const now = new Date();
    const clearedAt = String(now.getTime());
    if (targetWindow === "all_windows") {
      const p = redis.pipeline();
      for (const w of POPULAR_WINDOWS) {
        p.zrem(windowKey(w, now), member);
        p.set(popularClearedKey(w, galleryId), clearedAt, {
          ex: LIKE_RECEIPT_TTL_S,
        });
      }
      await p.exec();
      return { ok: true };
    }

    const validWindow: PopularWindow = POPULAR_WINDOWS.includes(targetWindow)
      ? targetWindow
      : "all";
    const p = redis.pipeline();
    p.zrem(windowKey(validWindow, now), member);
    p.set(popularClearedKey(validWindow, galleryId), clearedAt, {
      ex: LIKE_RECEIPT_TTL_S,
    });
    await p.exec();
    return { ok: true };
  } catch (error) {
    console.error(
      "[gallery-views] remove from popular failed:",
      sanitizeDbErrorMessage(error)
    );
    return { ok: false, reason: "redis_error" };
  }
}

function parseZrangeWithScores(raw: unknown): Array<{ galleryId: number; score: number }> {
  if (!Array.isArray(raw) || raw.length === 0) return [];

  const parsed: Array<{ galleryId: number; score: number }> = [];
  const first = raw[0];
  if (first && typeof first === "object" && !Array.isArray(first)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as { member?: unknown; value?: unknown; score?: unknown };
      const id = parsePositiveIntId(obj.member ?? obj.value);
      const score = Number(obj.score);
      if (id !== null && Number.isFinite(score)) {
        parsed.push({ galleryId: id, score });
      }
    }
    return parsed;
  }

  for (let i = 0; i + 1 < raw.length; i += 2) {
    const id = parsePositiveIntId(raw[i]);
    const score = Number(raw[i + 1]);
    if (id !== null && Number.isFinite(score)) {
      parsed.push({ galleryId: id, score });
    }
  }
  return parsed;
}

/**
 * Inspect a `/popular` leaderboard with Composite Popularity Scores, Redis snapshots,
 * authoritative `user_likes` counts, and `hidden_at` status (admin patrol view).
 */
export async function getPopularBoardWithScores(
  db: DbClient | null,
  window: PopularWindow = "day",
  limit = 50
): Promise<AdminPopularResponse> {
  const resolvedWindow: PopularWindow = POPULAR_WINDOWS.includes(window)
    ? window
    : "day";
  const clampedLimit = Math.min(
    100,
    Math.max(1, Math.floor(Number.isFinite(limit) && limit > 0 ? limit : 50))
  );

  const redis = getRedis();
  if (!redis) {
    return { window: resolvedWindow, total: 0, items: [] };
  }

  try {
    const key = windowKey(resolvedWindow);
    const board = redis.pipeline();
    board.zcard(key);
    board.zrange(key, 0, clampedLimit - 1, { rev: true, withScores: true });
    const [card, rawRanked] = await board.exec<[number, unknown[]]>();
    const total = Math.min(typeof card === "number" ? card : 0, MAX_BOARD_DEPTH);

    const ranked = parseZrangeWithScores(rawRanked);
    if (ranked.length === 0) {
      return { window: resolvedWindow, total, items: [] };
    }

    const galleryIds = ranked.map((entry) => entry.galleryId);
    const snapshots = await redis.hmget<
      Record<string, InfoHash | string | null>
    >(INFO_HASH, ...galleryIds.map(String));

    const likeCounts = new Map<number, number>();
    const dbMeta = new Map<
      number,
      {
        title: string | null;
        category: string | null;
        coverId: number | null;
        imageCount: number | null;
        hidden: boolean;
      }
    >();

    if (db) {
      try {
        const [likeRows, galleryRows] = await Promise.all([
          db.query(
            `SELECT gallery_id, COUNT(*)::int AS count
             FROM user_likes
             WHERE gallery_id = ANY($1::int[])
             GROUP BY gallery_id`,
            [galleryIds]
          ),
          db.query(
            `SELECT id, title, category, cover_image_id, image_count, (hidden_at IS NOT NULL) AS is_hidden
             FROM galleries
             WHERE id = ANY($1::int[])`,
            [galleryIds]
          ),
        ]);

        for (const row of likeRows) {
          const id = parsePositiveIntId(row.gallery_id);
          const count = Number(row.count ?? 0);
          if (id !== null && Number.isFinite(count) && count >= 0) {
            likeCounts.set(id, Math.floor(count));
          }
        }

        for (const row of galleryRows) {
          const id = parsePositiveIntId(row.id);
          if (id === null) continue;
          const rawCoverId =
            row.cover_image_id != null ? Number(row.cover_image_id) : null;
          const rawImageCount =
            row.image_count != null ? Number(row.image_count) : null;
          dbMeta.set(id, {
            title:
              typeof row.title === "string" && row.title.trim()
                ? row.title.trim()
                : null,
            category:
              typeof row.category === "string" && row.category.trim()
                ? row.category.trim()
                : null,
            coverId:
              rawCoverId !== null && Number.isFinite(rawCoverId) && rawCoverId > 0
                ? Math.floor(rawCoverId)
                : null,
            imageCount:
              rawImageCount !== null &&
              Number.isFinite(rawImageCount) &&
              rawImageCount >= 0
                ? Math.floor(rawImageCount)
                : null,
            hidden: Boolean(row.is_hidden),
          });
        }
      } catch (error) {
        console.warn(
          "[gallery-views] popular board DB enrichment failed:",
          sanitizeDbErrorMessage(error)
        );
      }
    }

    const items: AdminPopularItem[] = ranked.map((entry, idx) => {
      const info = parseInfoHash(snapshots?.[String(entry.galleryId)]);
      const snapshotTitle = info?.title?.trim() || "";
      const snapshotCategory = info?.category?.trim() || null;
      const snapshotCoverIdRaw =
        parseInt(String(info?.cover_id || "0"), 10) || 0;
      const snapshotCoverId = snapshotCoverIdRaw > 0 ? snapshotCoverIdRaw : null;
      const snapshotImageCount = Math.max(
        0,
        parseInt(String(info?.image_count || "0"), 10) || 0
      );

      const dbRow = dbMeta.get(entry.galleryId);
      const title =
        dbRow?.title ?? (snapshotTitle || `Gallery #${entry.galleryId}`);
      const category = dbRow?.category ?? snapshotCategory;
      const coverId = dbRow?.coverId ?? snapshotCoverId;
      const imageCount = dbRow?.imageCount ?? snapshotImageCount;

      return {
        rank: idx + 1,
        galleryId: entry.galleryId,
        title,
        category,
        coverId,
        imageCount,
        score: entry.score,
        likeCount: likeCounts.get(entry.galleryId) ?? 0,
        hidden: dbRow?.hidden ?? false,
      };
    });

    return {
      window: resolvedWindow,
      total,
      items,
    };
  } catch (error) {
    console.error(
      "[gallery-views] getPopularBoardWithScores failed:",
      sanitizeDbErrorMessage(error)
    );
    return { window: resolvedWindow, total: 0, items: [] };
  }
}
