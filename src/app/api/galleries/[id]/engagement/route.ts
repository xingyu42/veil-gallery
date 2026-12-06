import { NextRequest } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  requireAccountDb,
} from "@/lib/auth-http";
import { applyRefreshedSessionCookie, getSession } from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { checkGalleryVisibility } from "@/lib/gallery-hidden";
import { getGalleryLikeCount } from "@/lib/gallery-views";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const { id: rawId } = await context.params;
  const galleryId = parsePositiveIntId(rawId);
  if (!galleryId) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  let session;
  try {
    session = await getSession(req);
  } catch {
    return authUnavailableResponse();
  }

  if (!session.user) {
    const db = getDb();
    try {
      const visibility = await checkGalleryVisibility(galleryId, db);
      if (visibility === "hidden") {
        return authJson({ error: "Not Found" }, 404);
      }
      if (visibility === "unknown") {
        return authUnavailableResponse();
      }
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

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  const userId = session.user.id;
  try {
    const visibility = await checkGalleryVisibility(galleryId, db);
    if (visibility === "hidden") {
      return applyRefreshedSessionCookie(
        authJson({ error: "Not Found" }, 404),
        session.refreshedCookieValue
      );
    }
    if (visibility === "unknown") {
      return applyRefreshedSessionCookie(
        authUnavailableResponse(),
        session.refreshedCookieValue
      );
    }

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
    return applyRefreshedSessionCookie(
      authJson(
        {
          galleryId,
          likeCount,
          authenticated: true,
          bookmarked: Boolean(row?.bookmarked),
          liked: Boolean(row?.liked),
        },
        200
      ),
      session.refreshedCookieValue
    );
  } catch (error) {
    console.error(
      "[galleries/engagement] GET failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}
