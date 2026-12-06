import { NextRequest } from "next/server";
import {
  type AdminActivityPoint,
  type AdminCategoryShare,
  type AdminOverviewCharts,
  type AdminOverviewResponse,
  type AdminServiceProbe,
  type AdminSyncStateItem,
  toIsoString,
} from "@/lib/account-types";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { authUnavailableResponse, isEmailEnabled } from "@/lib/auth-http";
import type { DbClient, DbRow } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { getRedis } from "@/lib/redis";
import { DISPLAYABLE_GALLERY_SQL } from "@/lib/search-sql";
import { isRegistrationPaused } from "@/lib/site-controls";

export const runtime = "nodejs";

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

function createEmptyCharts(): AdminOverviewCharts {
  return {
    activitySeries: [],
    topCategories: [],
    catalogBreakdown: {
      displayableEnriched: 0,
      displayableUnenriched: 0,
      hidden: 0,
    },
  };
}

function mapActivityRows(rows: DbRow[]): AdminActivityPoint[] {
  const result: AdminActivityPoint[] = [];
  for (const row of rows) {
    const date = typeof row.day === "string" ? row.day.trim() : "";
    if (!date) continue;
    result.push({
      date,
      users: Math.max(0, Number(row.users ?? 0)),
      bookmarks: Math.max(0, Number(row.bookmarks ?? 0)),
      likes: Math.max(0, Number(row.likes ?? 0)),
      views: Math.max(0, Number(row.views ?? 0)),
    });
  }
  return result;
}

function mapCategoryRows(rows: DbRow[]): AdminCategoryShare[] {
  const result: AdminCategoryShare[] = [];
  for (const row of rows) {
    const category =
      typeof row.category === "string" ? row.category.trim() : "";
    const count = Math.max(0, Number(row.count ?? 0));
    if (!category || count <= 0) continue;
    result.push({ category, count });
  }
  return result;
}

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
  const registrationPaused = await isRegistrationPaused(
    dbProbe.ok ? ctx.db : null
  );

  if (!dbProbe.ok) {
    const degradedPayload: AdminOverviewResponse = {
      checkedAt: new Date().toISOString(),
      services: {
        db: dbProbe,
        redis: redisProbe,
        emailEnabled,
        registrationPaused,
      },
      metrics: { ...EMPTY_METRICS },
      syncStates: [],
      charts: createEmptyCharts(),
    };
    return ctx.json(degradedPayload, 200);
  }

  try {
    const [metricsRows, syncRows, activityRows, categoryRows] =
      await Promise.all([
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
             (SELECT COUNT(*)::int FROM galleries WHERE ${DISPLAYABLE_GALLERY_SQL}) AS galleries_displayable,
             (SELECT COUNT(*)::int FROM galleries WHERE enriched_at IS NOT NULL) AS galleries_enriched,
             (SELECT COUNT(*)::int FROM galleries WHERE ${DISPLAYABLE_GALLERY_SQL} AND enriched_at IS NOT NULL) AS galleries_displayable_enriched,
             (SELECT COUNT(*)::int FROM galleries WHERE hidden_at IS NOT NULL) AS galleries_hidden,
             (SELECT COUNT(*)::int FROM tags) AS tags_total`
        ),
        ctx.db.query(
          `SELECT key, value, updated_at
           FROM sync_state
           ORDER BY key ASC`
        ),
        ctx.db.query(
          `WITH bounds AS (
             SELECT (date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai') - INTERVAL '13 days') AS start_local,
                    date_trunc('day', NOW() AT TIME ZONE 'Asia/Shanghai') AS end_local
           ),
           days AS (
             SELECT generate_series(bounds.start_local, bounds.end_local, INTERVAL '1 day') AS day_local
             FROM bounds
           ),
           u AS (
             SELECT date_trunc('day', created_at AT TIME ZONE 'Asia/Shanghai') AS day_local, COUNT(*)::int AS cnt
             FROM users, bounds
             WHERE created_at >= (bounds.start_local AT TIME ZONE 'Asia/Shanghai')
             GROUP BY 1
           ),
           b AS (
             SELECT date_trunc('day', created_at AT TIME ZONE 'Asia/Shanghai') AS day_local, COUNT(*)::int AS cnt
             FROM user_bookmarks, bounds
             WHERE created_at >= (bounds.start_local AT TIME ZONE 'Asia/Shanghai')
             GROUP BY 1
           ),
           l AS (
             SELECT date_trunc('day', created_at AT TIME ZONE 'Asia/Shanghai') AS day_local, COUNT(*)::int AS cnt
             FROM user_likes, bounds
             WHERE created_at >= (bounds.start_local AT TIME ZONE 'Asia/Shanghai')
             GROUP BY 1
           ),
           v AS (
             SELECT date_trunc('day', last_viewed_at AT TIME ZONE 'Asia/Shanghai') AS day_local, COUNT(*)::int AS cnt
             FROM user_view_history, bounds
             WHERE last_viewed_at >= (bounds.start_local AT TIME ZONE 'Asia/Shanghai')
             GROUP BY 1
           )
           SELECT
             to_char(days.day_local, 'YYYY-MM-DD') AS day,
             COALESCE(u.cnt, 0)::int AS users,
             COALESCE(b.cnt, 0)::int AS bookmarks,
             COALESCE(l.cnt, 0)::int AS likes,
             COALESCE(v.cnt, 0)::int AS views
           FROM days
           LEFT JOIN u ON u.day_local = days.day_local
           LEFT JOIN b ON b.day_local = days.day_local
           LEFT JOIN l ON l.day_local = days.day_local
           LEFT JOIN v ON v.day_local = days.day_local
           ORDER BY days.day_local ASC`
        ),
        ctx.db.query(
          `SELECT BTRIM(category) AS category, COUNT(*)::int AS count
           FROM galleries
           WHERE ${DISPLAYABLE_GALLERY_SQL}
             AND category IS NOT NULL
             AND BTRIM(category) <> ''
           GROUP BY BTRIM(category)
           ORDER BY count DESC, category ASC
           LIMIT 8`
        ),
      ]);

    const syncStates: AdminSyncStateItem[] = syncRows.map((row) => ({
      key: String(row.key ?? ""),
      updatedAt: toIsoString(row.updated_at),
      summary: summarizeSyncValue(row.value),
    }));

    const metricsRow = metricsRows[0];
    const metrics = mapMetricsRow(metricsRow);
    const displayableEnriched =
      metricsRow?.galleries_displayable_enriched !== undefined &&
      metricsRow?.galleries_displayable_enriched !== null
        ? Math.min(
            metrics.galleriesDisplayable,
            Math.max(0, Number(metricsRow.galleries_displayable_enriched))
          )
        : Math.min(metrics.galleriesDisplayable, metrics.galleriesEnriched);
    const displayableUnenriched = Math.max(
      0,
      metrics.galleriesDisplayable - displayableEnriched
    );

    const payload: AdminOverviewResponse = {
      checkedAt: new Date().toISOString(),
      services: {
        db: dbProbe,
        redis: redisProbe,
        emailEnabled,
        registrationPaused,
      },
      metrics,
      syncStates,
      charts: {
        activitySeries: mapActivityRows(activityRows),
        topCategories: mapCategoryRows(categoryRows),
        catalogBreakdown: {
          displayableEnriched,
          displayableUnenriched,
          hidden: metrics.galleriesHidden,
        },
      },
    };

    return ctx.json(payload, 200);
  } catch (error) {
    console.error("[admin/overview] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["GET"]);
export const POST = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
