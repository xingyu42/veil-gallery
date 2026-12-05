import { NextRequest } from "next/server";
import {
  JOINED_GALLERY_SELECT_COLUMNS,
  mapJoinedGalleryRow,
} from "@/lib/account-galleries";
import {
  authJson,
  authUnavailableResponse,
  guardSameOrigin,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  applySessionCookie,
  getSession,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

const DEFAULT_HISTORY_LIMIT = 24;
const MAX_HISTORY_LIMIT = 48;

function parseLimit(raw: string | null): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  const value = Number.isFinite(parsed) ? parsed : DEFAULT_HISTORY_LIMIT;
  return Math.min(MAX_HISTORY_LIMIT, Math.max(1, value));
}

function parseOffset(raw: string | null): number {
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Math.max(0, Number.isFinite(parsed) ? parsed : 0);
}

function formatViewedAt(value: unknown): string {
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
  return "";
}

/**
 * Return paginated gallery-level View History for the authenticated Member.
 */
export async function GET(req: NextRequest) {
  let session;
  try {
    session = await getSession(req);
  } catch (error) {
    if (error instanceof AccountDbUnavailableError) {
      return authUnavailableResponse();
    }
    return authUnavailableResponse();
  }

  if (!session.user) {
    return authJson({ error: "请先登录" }, 401);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  const searchParams = req.nextUrl?.searchParams ?? new URL(req.url).searchParams;
  const limit = parseLimit(searchParams.get("limit"));
  const offset = parseOffset(searchParams.get("offset"));

  try {
    const [rows, countRows] = await Promise.all([
      db.query(
        `SELECT
           h.gallery_id,
           h.last_viewed_at,
           ${JOINED_GALLERY_SELECT_COLUMNS}
         FROM user_view_history h
         LEFT JOIN galleries g ON g.id = h.gallery_id
         WHERE h.user_id = $1
         ORDER BY h.last_viewed_at DESC, h.gallery_id DESC
         LIMIT $2 OFFSET $3`,
        [session.user.id, limit, offset]
      ),
      db.query(
        `SELECT COUNT(*)::int AS total
         FROM user_view_history
         WHERE user_id = $1`,
        [session.user.id]
      ),
    ]);

    const items = rows.map((row) => ({
      ...mapJoinedGalleryRow(row),
      viewed_at: formatViewedAt(row.last_viewed_at),
    }));
    const total = Number(countRows[0]?.total ?? 0);
    const nextOffset = offset + items.length;
    const hasNext = items.length > 0 && nextOffset < total;

    const res = authJson(
      {
        items,
        total,
        has_next: hasNext,
        next_offset: nextOffset,
        paused: session.user.historyPaused,
      },
      200
    );
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/history] GET failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

/**
 * Clear all View History entries for the authenticated Member.
 */
export async function DELETE(req: NextRequest) {
  const originError = guardSameOrigin(req);
  if (originError) return originError;

  let session;
  try {
    session = await getSession(req);
  } catch (error) {
    if (error instanceof AccountDbUnavailableError) {
      return authUnavailableResponse();
    }
    return authUnavailableResponse();
  }

  if (!session.user) {
    return authJson({ error: "请先登录" }, 401);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    await db.query("DELETE FROM user_view_history WHERE user_id = $1", [
      session.user.id,
    ]);
    const res = authJson({ ok: true }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/history] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
