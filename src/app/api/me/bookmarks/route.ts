import { NextRequest } from "next/server";
import {
  JOINED_GALLERY_SELECT_COLUMNS,
  mapJoinedGalleryRow,
  scheduleMissingGalleriesEnrichment,
} from "@/lib/account-galleries";
import type { MeBookmarksResponse } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { validatePagingParams } from "@/lib/search-sql";

export const runtime = "nodejs";

const DEFAULT_BOOKMARKS_LIMIT = 24;
const MAX_BOOKMARKS_LIMIT = 48;

/**
 * Return paginated private Bookmarks for the authenticated Member (`created_at DESC`).
 */
export async function GET(req: NextRequest) {
  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return ctx.response;

  const paging = validatePagingParams(
    req.nextUrl.searchParams,
    DEFAULT_BOOKMARKS_LIMIT,
    MAX_BOOKMARKS_LIMIT
  );
  if (!paging.ok) {
    return authJson({ error: "请求参数无效" }, 400);
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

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
           AND (g.id IS NULL OR g.hidden_at IS NULL)
         ORDER BY b.created_at DESC, b.gallery_id DESC
         LIMIT $2 OFFSET $3`,
        [ctx.user.id, limit, offset]
      ),
      db.query(
        `SELECT COUNT(*)::int AS total
         FROM user_bookmarks b
         LEFT JOIN galleries g ON g.id = b.gallery_id
         WHERE b.user_id = $1
           AND (g.id IS NULL OR g.hidden_at IS NULL)`,
        [ctx.user.id]
      ),
    ]);

    const items = rows.map(mapJoinedGalleryRow);
    if (rows.some((row) => row.id == null)) {
      scheduleMissingGalleriesEnrichment(db, rows);
    }
    const total = Number(countRows[0]?.total ?? 0);
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    const payload: MeBookmarksResponse = {
      items,
      total,
      has_next,
      next_offset,
    };

    return ctx.withRefreshedCookie(authJson(payload, 200));
  } catch (error) {
    console.error("[me/bookmarks] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
