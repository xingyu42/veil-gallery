import { NextRequest } from "next/server";
import {
  JOINED_GALLERY_SELECT_COLUMNS,
  mapJoinedGalleryRow,
  scheduleMissingGalleriesEnrichment,
} from "@/lib/account-galleries";
import { validateMePaging } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  guardSameOrigin,
  requireMemberContext,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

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
  const ctx = await requireMemberContext(req);
  if (!ctx.ok) return ctx.response;
  const { user, db, withRefreshedCookie } = ctx;

  const searchParams = req.nextUrl?.searchParams ?? new URL(req.url).searchParams;
  const paging = validateMePaging(searchParams);
  if (!paging.ok) {
    return withRefreshedCookie(authJson({ error: paging.error }, 400));
  }
  const { limit, offset } = paging;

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
           AND (g.id IS NULL OR g.hidden_at IS NULL)
         ORDER BY h.last_viewed_at DESC, h.gallery_id DESC
         LIMIT $2 OFFSET $3`,
        [user.id, limit, offset]
      ),
      db.query(
        `SELECT COUNT(*)::int AS total
         FROM user_view_history h
         LEFT JOIN galleries g ON g.id = h.gallery_id
         WHERE h.user_id = $1
           AND (g.id IS NULL OR g.hidden_at IS NULL)`,
        [user.id]
      ),
    ]);

    const items = rows.map((row) => ({
      ...mapJoinedGalleryRow(row),
      viewed_at: formatViewedAt(row.last_viewed_at),
    }));
    if (rows.some((row) => row.id == null)) {
      scheduleMissingGalleriesEnrichment(db, rows);
    }
    const total = Number(countRows[0]?.total ?? 0);
    const nextOffset = offset + items.length;
    const hasNext = items.length > 0 && nextOffset < total;

    return withRefreshedCookie(
      authJson(
        {
          items,
          total,
          has_next: hasNext,
          next_offset: nextOffset,
          paused: user.historyPaused,
        },
        200
      )
    );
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

  const ctx = await requireMemberContext(req);
  if (!ctx.ok) return ctx.response;
  const { user, db, withRefreshedCookie } = ctx;

  try {
    await db.query("DELETE FROM user_view_history WHERE user_id = $1", [
      user.id,
    ]);
    return withRefreshedCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[me/history] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
