import { NextRequest } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import type { MeBookmarkMutationResponse } from "@/lib/account-types";
import {
  authJson,
  authUnavailableResponse,
  requireGalleryInteractionContext,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { isGalleryHidden } from "@/lib/gallery-hidden";

export const runtime = "nodejs";

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
  const { galleryId: rawId } = await params;
  const resolved = await requireGalleryInteractionContext(
    req,
    rawId,
    "图集编号无效"
  );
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

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ galleryId: string }> }
) {
  const { galleryId: rawId } = await params;
  const resolved = await requireGalleryInteractionContext(
    req,
    rawId,
    "图集编号无效"
  );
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
