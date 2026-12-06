import { NextRequest } from "next/server";
import {
  ME_INTERACTIONS_MAX_IDS,
  type MeInteractionsResponse,
  parsePositiveIntIdList,
} from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  requireAccountDb,
} from "@/lib/auth-http";
import { applyRefreshedSessionCookie, getSession } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  let session;
  try {
    session = await getSession(req);
  } catch {
    return authUnavailableResponse();
  }

  if (!session.user) {
    const visitorPayload: MeInteractionsResponse = {
      authenticated: false,
      bookmarks: [],
      likes: [],
    };
    return authJson(visitorPayload, 200);
  }

  const ids = parsePositiveIntIdList(
    req.nextUrl.searchParams.get("ids"),
    ME_INTERACTIONS_MAX_IDS
  );

  if (ids.length === 0) {
    const emptyPayload: MeInteractionsResponse = {
      authenticated: true,
      bookmarks: [],
      likes: [],
    };
    return applyRefreshedSessionCookie(
      authJson(emptyPayload, 200),
      session.refreshedCookieValue
    );
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const [bookmarkRows, likeRows] = await Promise.all([
      db.query(
        `SELECT gallery_id
         FROM user_bookmarks
         WHERE user_id = $1
           AND gallery_id = ANY($2::int[])
           AND NOT EXISTS (
             SELECT 1
             FROM galleries g
             WHERE g.id = user_bookmarks.gallery_id
               AND g.hidden_at IS NOT NULL
           )`,
        [session.user.id, ids]
      ),
      db.query(
        `SELECT gallery_id
         FROM user_likes
         WHERE user_id = $1
           AND gallery_id = ANY($2::int[])
           AND NOT EXISTS (
             SELECT 1
             FROM galleries g
             WHERE g.id = user_likes.gallery_id
               AND g.hidden_at IS NOT NULL
           )`,
        [session.user.id, ids]
      ),
    ]);

    const payload: MeInteractionsResponse = {
      authenticated: true,
      bookmarks: bookmarkRows.map((row) => Number(row.gallery_id)),
      likes: likeRows.map((row) => Number(row.gallery_id)),
    };
    return applyRefreshedSessionCookie(
      authJson(payload, 200),
      session.refreshedCookieValue
    );
  } catch (error) {
    console.error("[me/interactions] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
