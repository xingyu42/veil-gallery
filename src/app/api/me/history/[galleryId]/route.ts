import { NextRequest, NextResponse } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import { parsePositiveIntId } from "@/lib/account-types";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardSameOrigin,
  PRIVATE_NO_STORE_HEADERS,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { isGalleryHidden } from "@/lib/gallery-hidden";
import { checkMeInteractRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const HISTORY_MAX_ENTRIES = 500;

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

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return ctx.response;

  const { galleryId: rawGalleryId } = await params;
  const galleryId = parsePositiveIntId(rawGalleryId);
  if (galleryId === null) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  if (ctx.user.historyPaused) {
    return ctx.withRefreshedCookie(
      new NextResponse(null, { status: 204, headers: PRIVATE_NO_STORE_HEADERS })
    );
  }

  const rl = await checkMeInteractRateLimit(ctx.user.id);
  if (!rl.allowed) {
    return authRateLimitResponse(rl, "操作过于频繁，请稍后再试");
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  if (await isGalleryHidden(galleryId, db)) {
    return ctx.withRefreshedCookie(authJson({ error: "图集不存在" }, 404));
  }

  try {
    await db.query(
      `INSERT INTO user_view_history (user_id, gallery_id, last_viewed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id, gallery_id)
       DO UPDATE SET last_viewed_at = NOW()`,
      [ctx.user.id, galleryId]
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
      [ctx.user.id]
    );
  } catch (error) {
    console.warn("[me/history] Trim beyond cap failed:", sanitizeDbErrorMessage(error));
  }

  await scheduleMissingGalleryEnrichment(db, galleryId);
  return ctx.withRefreshedCookie(
    new NextResponse(null, { status: 204, headers: PRIVATE_NO_STORE_HEADERS })
  );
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

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return ctx.response;

  const { galleryId: rawGalleryId } = await params;
  const galleryId = parsePositiveIntId(rawGalleryId);
  if (galleryId === null) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return dbResult.response;
  const { db } = dbResult;

  try {
    await db.query(
      "DELETE FROM user_view_history WHERE user_id = $1 AND gallery_id = $2",
      [ctx.user.id, galleryId]
    );
    return ctx.withRefreshedCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[me/history] DELETE item failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
