import { NextRequest, NextResponse } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import {
  type AuthUser,
  type MeBookmarkMutationResponse,
  parsePositiveIntId,
} from "@/lib/account-types";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardSameOrigin,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";
import type { DbClient } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { isGalleryHidden } from "@/lib/gallery-hidden";
import { checkMeInteractRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

type ResolvedBookmarkTarget =
  | { ok: false; response: NextResponse }
  | {
      ok: true;
      db: DbClient;
      galleryId: number;
      user: AuthUser;
      withRefreshedCookie: <T extends NextResponse>(res: T) => T;
    };

async function resolveBookmarkTarget(
  req: NextRequest,
  params: Promise<{ galleryId: string }>
): Promise<ResolvedBookmarkTarget> {
  const originError = guardSameOrigin(req);
  if (originError) return { ok: false, response: originError };

  const ctx = await requireMemberContext(req, { requireDb: false });
  if (!ctx.ok) return { ok: false, response: ctx.response };

  const rl = await checkMeInteractRateLimit(ctx.user.id);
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

  const dbResult = requireAccountDb();
  if (!dbResult.ok) return { ok: false, response: dbResult.response };

  return {
    ok: true,
    db: dbResult.db,
    galleryId,
    user: ctx.user,
    withRefreshedCookie: ctx.withRefreshedCookie,
  };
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

  const { db, galleryId, user, withRefreshedCookie } = resolved;

  try {
    if (await isGalleryHidden(galleryId, db)) {
      return withRefreshedCookie(authJson({ error: "图集不存在" }, 404));
    }

    await db.query(
      `INSERT INTO user_bookmarks (user_id, gallery_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, gallery_id) DO NOTHING`,
      [user.id, galleryId]
    );
    await scheduleMissingGalleryEnrichment(db, galleryId);
    const payload: MeBookmarkMutationResponse = { galleryId, bookmarked: true };
    return withRefreshedCookie(authJson(payload, 200));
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

  const { db, galleryId, user, withRefreshedCookie } = resolved;

  try {
    await db.query(
      `DELETE FROM user_bookmarks
       WHERE user_id = $1 AND gallery_id = $2`,
      [user.id, galleryId]
    );
    const payload: MeBookmarkMutationResponse = { galleryId, bookmarked: false };
    return withRefreshedCookie(authJson(payload, 200));
  } catch (error) {
    console.error("[me/bookmarks] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
