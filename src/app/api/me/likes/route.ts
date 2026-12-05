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
  requireMemberContext,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Return paginated galleries liked by the signed-in Member, ordered newest-first.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireMemberContext(req);
  if (!ctx.ok) return ctx.response;
  const { user, db, withRefreshedCookie } = ctx;

  const paging = validateMePaging(req.nextUrl.searchParams);
  if (!paging.ok) {
    return withRefreshedCookie(authJson({ error: paging.error }, 400));
  }
  const { limit, offset } = paging;

  try {
    const countRows = await db.query(
      `SELECT COUNT(*)::int AS total
       FROM user_likes l
       LEFT JOIN galleries g ON g.id = l.gallery_id
       WHERE l.user_id = $1
         AND (g.id IS NULL OR g.hidden_at IS NULL)`,
      [user.id]
    );
    const total = Math.max(0, Number(countRows[0]?.total ?? 0) || 0);

    const rows =
      total > 0 && offset < total
        ? await db.query(
            `SELECT l.gallery_id, ${JOINED_GALLERY_SELECT_COLUMNS}
             FROM user_likes l
             LEFT JOIN galleries g ON g.id = l.gallery_id
             WHERE l.user_id = $1
               AND (g.id IS NULL OR g.hidden_at IS NULL)
             ORDER BY l.created_at DESC, l.gallery_id DESC
             LIMIT $2 OFFSET $3`,
            [user.id, limit, offset]
          )
        : [];

    const items = rows.map(mapJoinedGalleryRow);
    if (rows.some((row) => row.id == null)) {
      scheduleMissingGalleriesEnrichment(db, rows);
    }
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    return withRefreshedCookie(
      authJson({ items, total, has_next, next_offset }, 200)
    );
  } catch (error) {
    console.error("[me/likes] GET failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
