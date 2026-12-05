import { NextRequest, NextResponse } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import {
  type MeBookmarkMutationResponse,
  parsePositiveIntId,
} from "@/lib/account-types";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardSameOrigin,
} from "@/lib/auth-http";
import {
  applySessionCookie,
  getSession,
  type SessionResolution,
} from "@/lib/auth-session";
import { getDb, type DbClient } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { checkMeInteractRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

type ResolvedBookmarkTarget =
  | { ok: false; response: NextResponse }
  | { ok: true; db: DbClient; galleryId: number; session: SessionResolution };

async function resolveBookmarkTarget(
  req: NextRequest,
  params: Promise<{ galleryId: string }>
): Promise<ResolvedBookmarkTarget> {
  const originError = guardSameOrigin(req);
  if (originError) return { ok: false, response: originError };

  let session: SessionResolution;
  try {
    session = await getSession(req);
  } catch {
    return { ok: false, response: authUnavailableResponse() };
  }

  if (!session.user) {
    return { ok: false, response: authJson({ error: "请先登录" }, 401) };
  }

  const rl = await checkMeInteractRateLimit(session.user.id);
  if (!rl.allowed) {
    return {
      ok: false,
      response: authRateLimitResponse(rl, "操作过于频繁，请稍后再试"),
    };
  }

  const { galleryId: rawGalleryId } = await params;
  const galleryId = parsePositiveIntId(rawGalleryId);
  if (galleryId === null) {
    return { ok: false, response: authJson({ error: "图集编号无效" }, 400) };
  }

  const db = getDb();
  if (!db) {
    return { ok: false, response: authUnavailableResponse() };
  }

  return { ok: true, db, galleryId, session };
}

function buildBookmarkResponse(
  payload: MeBookmarkMutationResponse,
  refreshedCookieValue: string | null
): NextResponse {
  const res = authJson(payload, 200);
  if (refreshedCookieValue) {
    applySessionCookie(res, refreshedCookieValue);
  }
  return res;
}

/**
 * Idempotently bookmark a gallery privately for the authenticated Member.
 * Never trusts request body metadata and never alters `/popular` popularity scores.
 */
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
  const resolved = await resolveBookmarkTarget(req, params);
  if (!resolved.ok) return resolved.response;

  const { db, galleryId, session } = resolved;

  try {
    await db.query(
      `INSERT INTO user_bookmarks (user_id, gallery_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, gallery_id) DO NOTHING`,
      [session.user!.id, galleryId]
    );
    await scheduleMissingGalleryEnrichment(db, galleryId);
    return buildBookmarkResponse(
      { galleryId, bookmarked: true },
      session.refreshedCookieValue
    );
  } catch (error) {
    console.error("[me/bookmarks] PUT failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

/**
 * Idempotently remove a private bookmark for the authenticated Member.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
  const resolved = await resolveBookmarkTarget(req, params);
  if (!resolved.ok) return resolved.response;

  const { db, galleryId, session } = resolved;

  try {
    await db.query(
      `DELETE FROM user_bookmarks
       WHERE user_id = $1 AND gallery_id = $2`,
      [session.user!.id, galleryId]
    );
    return buildBookmarkResponse(
      { galleryId, bookmarked: false },
      session.refreshedCookieValue
    );
  } catch (error) {
    console.error("[me/bookmarks] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
