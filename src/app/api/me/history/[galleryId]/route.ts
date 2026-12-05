import { NextRequest, NextResponse } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardSameOrigin,
  PRIVATE_NO_STORE_HEADERS,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  applySessionCookie,
  getSession,
} from "@/lib/auth-session";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { checkMeInteractRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const HISTORY_MAX_ENTRIES = 500;
const MAX_PG_INT = 2_147_483_647;

function parseGalleryId(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const id = Number(trimmed);
  if (!Number.isSafeInteger(id) || id <= 0 || id > MAX_PG_INT) {
    return null;
  }
  return id;
}

function emptyNoStore204(refreshedCookieValue: string | null): NextResponse {
  const res = new NextResponse(null, {
    status: 204,
    headers: PRIVATE_NO_STORE_HEADERS,
  });
  if (refreshedCookieValue) {
    applySessionCookie(res, refreshedCookieValue);
  }
  return res;
}

/**
 * Record a gallery-level View History entry for the authenticated Member.
 * Skips quietly with 204 when `historyPaused` is enabled, caps entries at 500,
 * and triggers server-side missing gallery enrichment without trusting client metadata.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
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

  if (session.user.historyPaused) {
    return emptyNoStore204(session.refreshedCookieValue);
  }

  const rl = await checkMeInteractRateLimit(session.user.id);
  if (!rl.allowed) {
    return authRateLimitResponse(rl, "操作过于频繁，请稍后再试");
  }

  const { galleryId: rawGalleryId } = await params;
  const galleryId = parseGalleryId(rawGalleryId);
  if (galleryId === null) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    await db.query(
      `INSERT INTO user_view_history (user_id, gallery_id, last_viewed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id, gallery_id)
       DO UPDATE SET last_viewed_at = NOW()`,
      [session.user.id, galleryId]
    );
  } catch (error) {
    console.error("[me/history] POST upsert failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }

  try {
    await db.query(
      `DELETE FROM user_view_history
       WHERE user_id = $1
         AND gallery_id IN (
           SELECT gallery_id
           FROM user_view_history
           WHERE user_id = $1
           ORDER BY last_viewed_at DESC, gallery_id DESC
           OFFSET ${HISTORY_MAX_ENTRIES}
         )`,
      [session.user.id]
    );
  } catch (error) {
    console.warn("[me/history] Trim beyond cap failed:", sanitizeDbErrorMessage(error));
  }

  await scheduleMissingGalleryEnrichment(db, galleryId);
  return emptyNoStore204(session.refreshedCookieValue);
}

/**
 * Remove a single gallery from the authenticated Member's View History.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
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

  const { galleryId: rawGalleryId } = await params;
  const galleryId = parseGalleryId(rawGalleryId);
  if (galleryId === null) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    await db.query(
      "DELETE FROM user_view_history WHERE user_id = $1 AND gallery_id = $2",
      [session.user.id, galleryId]
    );
    const res = authJson({ ok: true }, 200);
    if (session.refreshedCookieValue) {
      applySessionCookie(res, session.refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/history] DELETE item failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
