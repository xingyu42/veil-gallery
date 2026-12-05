import { NextRequest } from "next/server";
import { authJson, authUnavailableResponse } from "@/lib/auth-http";
import { applySessionCookie, getSession } from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { getGalleryLikeCount } from "@/lib/gallery-views";

export const runtime = "nodejs";

const PG_INT4_MAX = 2_147_483_647;

interface RouteContext {
  params: Promise<{ id: string }>;
}

function parsePositiveId(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || id > PG_INT4_MAX) {
    return null;
  }
  return id;
}

/**
 * Return public like count (cached in Redis for Visitors) plus personal
 * bookmark/like status when authenticated.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  const { id: rawId } = await context.params;
  const galleryId = parsePositiveId(rawId);
  if (!galleryId) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  let session;
  try {
    session = await getSession(req);
  } catch {
    return authUnavailableResponse();
  }

  const db = getDb();

  if (!session.user) {
    try {
      const likeCount = await getGalleryLikeCount(db, galleryId);
      return authJson(
        {
          galleryId,
          likeCount,
          authenticated: false,
          bookmarked: false,
          liked: false,
        },
        200
      );
    } catch {
      return authUnavailableResponse();
    }
  }

  if (!db) {
    return authUnavailableResponse();
  }

  const userId = session.user.id;
  try {
    const [likeCount, statusRows] = await Promise.all([
      getGalleryLikeCount(db, galleryId),
      db.query(
        `SELECT
           EXISTS(
             SELECT 1 FROM user_bookmarks WHERE user_id = $1 AND gallery_id = $2
           ) AS bookmarked,
           EXISTS(
             SELECT 1 FROM user_likes WHERE user_id = $1 AND gallery_id = $2
           ) AS liked`,
        [userId, galleryId]
      ),
    ]);

    const row = statusRows[0];
    const res = authJson(
      {
        galleryId,
        likeCount,
        authenticated: true,
        bookmarked: Boolean(row?.bookmarked),
        liked: Boolean(row?.liked),
      },
      200
    );
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error(
      "[galleries/engagement] GET failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}
