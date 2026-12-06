import { NextRequest } from "next/server";
import {
  enqueueGalleryEnrichment,
  scheduleMissingGalleryEnrichment,
} from "@/lib/account-galleries";
import {
  authJson,
  authUnavailableResponse,
  requireGalleryInteractionContext,
} from "@/lib/auth-http";
import type { DbClient } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { isGalleryHidden } from "@/lib/gallery-hidden";
import {
  applyGalleryLikeScore,
  type GalleryLikeSnapshot,
  rollbackGalleryLikeScores,
} from "@/lib/gallery-views";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ galleryId: string }>;
}

async function queryAuthoritativeLikeCount(
  db: DbClient,
  galleryId: number
): Promise<number> {
  const rows = await db.query(
    "SELECT COUNT(*)::int AS like_count FROM user_likes WHERE gallery_id = $1",
    [galleryId]
  );
  const count = Number(rows[0]?.like_count ?? 0);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const { galleryId: rawId } = await context.params;
  const resolved = await requireGalleryInteractionContext(
    req,
    rawId,
    "无效的图集编号"
  );
  if (!resolved.ok) return resolved.response;

  const { user, withRefreshedCookie, galleryId, db } = resolved;

  try {
    if (await isGalleryHidden(galleryId, db)) {
      return withRefreshedCookie(authJson({ error: "图集不存在" }, 404));
    }

    const insertedRows = await db.query(
      `INSERT INTO user_likes (user_id, gallery_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, gallery_id) DO NOTHING
       RETURNING created_at`,
      [user.id, galleryId]
    );

    if (insertedRows.length > 0) {
      let snapshot: GalleryLikeSnapshot | undefined;
      let existsInCatalog = false;
      let catalogLookupSucceeded = false;
      try {
        const galleryRows = await db.query(
          `SELECT title, category, image_count, cover_image_id
           FROM galleries
           WHERE id = $1
           LIMIT 1`,
          [galleryId]
        );
        catalogLookupSucceeded = true;
        if (galleryRows.length > 0) {
          existsInCatalog = true;
          const row = galleryRows[0]!;
          snapshot = {
            title: typeof row.title === "string" ? row.title : null,
            category: typeof row.category === "string" ? row.category : null,
            imageCount:
              row.image_count != null ? Number(row.image_count) : null,
            coverId:
              row.cover_image_id != null ? Number(row.cover_image_id) : null,
          };
        }
      } catch {
      }

      const createdAt = insertedRows[0]?.created_at as string | Date | undefined;
      const sideEffects: Promise<unknown>[] = [
        applyGalleryLikeScore(user.id, galleryId, snapshot, { createdAt }),
      ];
      if (!existsInCatalog) {
        if (catalogLookupSucceeded) {
          enqueueGalleryEnrichment(db, galleryId);
        } else {
          sideEffects.push(scheduleMissingGalleryEnrichment(db, galleryId));
        }
      }

      const [likeCount] = await Promise.all([
        queryAuthoritativeLikeCount(db, galleryId),
        ...sideEffects,
      ]);
      return withRefreshedCookie(
        authJson({ galleryId, liked: true, likeCount }, 200)
      );
    }

    const likeCount = await queryAuthoritativeLikeCount(db, galleryId);
    return withRefreshedCookie(
      authJson({ galleryId, liked: true, likeCount }, 200)
    );
  } catch (error) {
    console.error("[me/likes] PUT failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

export async function DELETE(req: NextRequest, context: RouteContext) {
  const { galleryId: rawId } = await context.params;
  const resolved = await requireGalleryInteractionContext(
    req,
    rawId,
    "无效的图集编号"
  );
  if (!resolved.ok) return resolved.response;

  const { user, withRefreshedCookie, galleryId, db } = resolved;

  try {
    const deletedRows = await db.query(
      `DELETE FROM user_likes
       WHERE user_id = $1 AND gallery_id = $2
       RETURNING created_at`,
      [user.id, galleryId]
    );

    const [likeCount] = await Promise.all([
      queryAuthoritativeLikeCount(db, galleryId),
      deletedRows.length > 0
        ? rollbackGalleryLikeScores([
            {
              userId: user.id,
              galleryId,
              createdAt: (deletedRows[0]?.created_at ?? "") as string | Date,
            },
          ])
        : Promise.resolve(),
    ]);

    return withRefreshedCookie(
      authJson({ galleryId, liked: false, likeCount }, 200)
    );
  } catch (error) {
    console.error("[me/likes] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
