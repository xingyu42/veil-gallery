import { NextRequest } from "next/server";
import {
  JOINED_GALLERY_SELECT_COLUMNS,
  mapJoinedGalleryRow,
} from "@/lib/account-galleries";
import { authJson, authUnavailableResponse } from "@/lib/auth-http";
import { applySessionCookie, getSession } from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

function parseLimit(raw: string | null): number {
  if (raw === null || raw.trim() === "") return 24;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 24;
  return Math.min(48, Math.max(1, n));
}

function parseOffset(raw: string | null): number {
  if (raw === null || raw.trim() === "") return 0;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, n);
}

/**
 * Return paginated galleries liked by the signed-in Member, ordered newest-first.
 */
export async function GET(req: NextRequest) {
  let session;
  try {
    session = await getSession(req);
  } catch {
    return authUnavailableResponse();
  }

  if (!session.user) {
    return authJson({ error: "请先登录" }, 401);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  const sp = req.nextUrl.searchParams;
  const limit = parseLimit(sp.get("limit"));
  const offset = parseOffset(sp.get("offset"));

  try {
    const countRows = await db.query(
      "SELECT COUNT(*)::int AS total FROM user_likes WHERE user_id = $1",
      [session.user.id]
    );
    const total = Math.max(0, Number(countRows[0]?.total ?? 0) || 0);

    const rows =
      total > 0 && offset < total
        ? await db.query(
            `SELECT l.gallery_id, ${JOINED_GALLERY_SELECT_COLUMNS}
             FROM user_likes l
             LEFT JOIN galleries g ON g.id = l.gallery_id
             WHERE l.user_id = $1
             ORDER BY l.created_at DESC, l.gallery_id DESC
             LIMIT $2 OFFSET $3`,
            [session.user.id, limit, offset]
          )
        : [];

    const items = rows.map(mapJoinedGalleryRow);
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    const res = authJson({ items, total, has_next, next_offset }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/likes] GET failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
