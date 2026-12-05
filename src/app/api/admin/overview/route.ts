import { NextRequest } from "next/server";
import type {
  AdminOverviewResponse,
  AdminServiceProbe,
  AdminSyncStateItem,
} from "@/lib/account-types";
import { requireAdminContext } from "@/lib/admin-auth";
import { authUnavailableResponse, isEmailEnabled } from "@/lib/auth-http";
import type { DbClient, DbRow } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { getRedis } from "@/lib/redis";
import { DISPLAYABLE_GALLERY_SQL } from "@/lib/search-sql";

export const runtime = "nodejs";

function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
    return value;
  }
  return new Date(0).toISOString();
}

function parseSyncValueObject(raw: unknown): Record<string, unknown> {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return {};
  }
  return obj as Record<string, unknown>;
}

function summarizeSyncValue(raw: unknown): Record<string, unknown> {
  const obj = parseSyncValueObject(raw);
  const summary: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(obj)) {
    if (k === "staleCandidateIds" && Array.isArray(v)) {
      summary.staleCandidateCount = v.length;
      continue;
    }
    if (
      k === "deferred" &&
      v &&
      typeof v === "object" &&
      !Array.isArray(v)
    ) {
      summary.deferredCount = Object.keys(v).length;
      continue;
    }
    if (
      k === "checkpoint" &&
      v &&
      typeof v === "object" &&
      !Array.isArray(v)
    ) {
      const cp = v as Record<string, unknown>;
      const cpSummary: Record<string, unknown> = {};
      for (const cpKey of [
        "mode",
        "phase",
        "nextOffset",
        "total",
        "stoppedReason",
        "stoppedAt",
      ]) {
        if (cp[cpKey] !== undefined) {
          cpSummary[cpKey] = cp[cpKey];
        }
      }
      summary.checkpoint = cpSummary;
      continue;
    }
    if (
      v === null ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      summary[k] = v;
    }
  }

  return summary;
}

async function probeDb(db: DbClient): Promise<AdminServiceProbe> {
  const startedAt = performance.now();
  try {
    await db.query("SELECT 1 AS ok");
    return {
      ok: true,
      configured: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      error: sanitizeDbErrorMessage(error),
    };
  }
}

async function probeRedis(): Promise<AdminServiceProbe> {
  const redis = getRedis();
  if (!redis) {
    return {
      ok: false,
      configured: false,
      latencyMs: null,
    };
  }
  const startedAt = performance.now();
  try {
    await redis.ping();
    return {
      ok: true,
      configured: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      error: sanitizeDbErrorMessage(error),
    };
  }
}

const EMPTY_METRICS: AdminOverviewResponse["metrics"] = {
  usersTotal: 0,
  usersToday: 0,
  usersDisabled: 0,
  usersVerifiedEmail: 0,
  activeSessions: 0,
  bookmarksTotal: 0,
  likesTotal: 0,
  viewHistoryTotal: 0,
  galleriesDisplayable: 0,
  galleriesEnriched: 0,
  galleriesHidden: 0,
  tagsTotal: 0,
};

function mapMetricsRow(
  row: DbRow | undefined
): AdminOverviewResponse["metrics"] {
  if (!row) return { ...EMPTY_METRICS };
  return {
    usersTotal: Number(row.users_total ?? 0),
    usersToday: Number(row.users_today ?? 0),
    usersDisabled: Number(row.users_disabled ?? 0),
    usersVerifiedEmail: Number(row.users_verified_email ?? 0),
    activeSessions: Number(row.active_sessions ?? 0),
    bookmarksTotal: Number(row.bookmarks_total ?? 0),
    likesTotal: Number(row.likes_total ?? 0),
    viewHistoryTotal: Number(row.view_history_total ?? 0),
    galleriesDisplayable: Number(row.galleries_displayable ?? 0),
    galleriesEnriched: Number(row.galleries_enriched ?? 0),
    galleriesHidden: Number(row.galleries_hidden ?? 0),
    tagsTotal: Number(row.tags_total ?? 0),
  };
}

/**
 * Return Administrator service health probes, aggregate counts, and `sync_state` cursors.
 * Stealth-404 protected for Visitors and non-admin Members.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const emailEnabled = isEmailEnabled();
  const [dbProbe, redisProbe] = await Promise.all([
    probeDb(ctx.db),
    probeRedis(),
  ]);

  if (!dbProbe.ok) {
    const degradedPayload: AdminOverviewResponse = {
      checkedAt: new Date().toISOString(),
      services: {
        db: dbProbe,
        redis: redisProbe,
        emailEnabled,
        registrationPaused: false,
      },
      metrics: { ...EMPTY_METRICS },
      syncStates: [],
    };
    return ctx.json(degradedPayload, 200);
  }

  try {
    const [metricsRows, syncRows] = await Promise.all([
      ctx.db.query(
        `SELECT
           (SELECT COUNT(*)::int FROM users) AS users_total,
           (SELECT COUNT(*)::int FROM users WHERE created_at >= (date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')) AS users_today,
           (SELECT COUNT(*)::int FROM users WHERE disabled_at IS NOT NULL) AS users_disabled,
           (SELECT COUNT(*)::int FROM users WHERE email_verified_at IS NOT NULL) AS users_verified_email,
           (SELECT COUNT(*)::int FROM user_sessions WHERE expires_at > NOW()) AS active_sessions,
           (SELECT COUNT(*)::int FROM user_bookmarks) AS bookmarks_total,
           (SELECT COUNT(*)::int FROM user_likes) AS likes_total,
           (SELECT COUNT(*)::int FROM user_view_history) AS view_history_total,
           (SELECT COUNT(*)::int FROM galleries WHERE (${DISPLAYABLE_GALLERY_SQL}) AND hidden_at IS NULL) AS galleries_displayable,
           (SELECT COUNT(*)::int FROM galleries WHERE enriched_at IS NOT NULL) AS galleries_enriched,
           (SELECT COUNT(*)::int FROM galleries WHERE hidden_at IS NOT NULL) AS galleries_hidden,
           (SELECT COUNT(*)::int FROM tags) AS tags_total`
      ),
      ctx.db.query(
        `SELECT key, value, updated_at
         FROM sync_state
         ORDER BY key ASC`
      ),
    ]);

    let registrationPaused = false;
    const syncStates: AdminSyncStateItem[] = syncRows.map((row) => {
      const key = String(row.key ?? "");
      if (key === "site_controls") {
        const parsed = parseSyncValueObject(row.value);
        registrationPaused = Boolean(parsed.registrationPaused);
      }
      return {
        key,
        updatedAt: toIsoString(row.updated_at),
        summary: summarizeSyncValue(row.value),
      };
    });

    const payload: AdminOverviewResponse = {
      checkedAt: new Date().toISOString(),
      services: {
        db: dbProbe,
        redis: redisProbe,
        emailEnabled,
        registrationPaused,
      },
      metrics: mapMetricsRow(metricsRows[0]),
      syncStates,
    };

    return ctx.json(payload, 200);
  } catch (error) {
    console.error("[admin/overview] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
