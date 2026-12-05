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
import { applySessionCookie, getSession } from "@/lib/auth-session";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Batch-hydrate Bookmark and Like status for up to 50 gallery IDs.
 * Visitors (no session cookie / unauthenticated) incur zero Neon queries.
 */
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
    const res = authJson(emptyPayload, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    const [bookmarkRows, likeRows] = await Promise.all([
      db.query(
        `SELECT gallery_id
         FROM user_bookmarks
         WHERE user_id = $1 AND gallery_id = ANY($2::int[])`,
        [session.user.id, ids]
      ),
      db.query(
        `SELECT gallery_id
         FROM user_likes
         WHERE user_id = $1 AND gallery_id = ANY($2::int[])`,
        [session.user.id, ids]
      ),
    ]);

    const payload: MeInteractionsResponse = {
      authenticated: true,
      bookmarks: bookmarkRows.map((row) => Number(row.gallery_id)),
      likes: likeRows.map((row) => Number(row.gallery_id)),
    };
    const res = authJson(payload, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/interactions] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
