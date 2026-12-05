import { NextRequest } from "next/server";
import {
  JOINED_GALLERY_SELECT_COLUMNS,
  mapJoinedGalleryRow,
} from "@/lib/account-galleries";
import type { MeBookmarksResponse } from "@/lib/account-types";
import { authJson, authUnavailableResponse } from "@/lib/auth-http";
import { applySessionCookie, getSession } from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { validatePagingParams } from "@/lib/search-sql";

export const runtime = "nodejs";

const DEFAULT_BOOKMARKS_LIMIT = 24;
const MAX_BOOKMARKS_LIMIT = 48;

/**
 * Return paginated private Bookmarks for the authenticated Member (`created_at DESC`).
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

  const paging = validatePagingParams(
    req.nextUrl.searchParams,
    DEFAULT_BOOKMARKS_LIMIT,
    MAX_BOOKMARKS_LIMIT
  );
  if (!paging.ok) {
    return authJson({ error: "请求参数无效" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  const { limit, offset } = paging;

  try {
    const [rows, countRows] = await Promise.all([
      db.query(
        `SELECT
           b.gallery_id,
           ${JOINED_GALLERY_SELECT_COLUMNS}
         FROM user_bookmarks b
         LEFT JOIN galleries g ON g.id = b.gallery_id
         WHERE b.user_id = $1
         ORDER BY b.created_at DESC, b.gallery_id DESC
         LIMIT $2 OFFSET $3`,
        [session.user.id, limit, offset]
      ),
      db.query(
        `SELECT COUNT(*)::int AS total
         FROM user_bookmarks
         WHERE user_id = $1`,
        [session.user.id]
      ),
    ]);

    const items = rows.map(mapJoinedGalleryRow);
    const total = Number(countRows[0]?.total ?? 0);
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    const payload: MeBookmarksResponse = {
      items,
      total,
      has_next,
      next_offset,
    };

    const res = authJson(payload, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/bookmarks] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
