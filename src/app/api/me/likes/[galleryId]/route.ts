import { NextRequest, type NextResponse } from "next/server";
import { scheduleMissingGalleryEnrichment } from "@/lib/account-galleries";
import type { AuthUser } from "@/lib/account-types";
import {
  authJson,
  authRateLimitResponse,
  authUnavailableResponse,
  guardSameOrigin,
} from "@/lib/auth-http";
import { applySessionCookie, getSession } from "@/lib/auth-session";
import { getDb, type DbClient } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  applyGalleryLikeScore,
  type GalleryLikeSnapshot,
  rollbackGalleryLikeScores,
} from "@/lib/gallery-views";
import { checkMeInteractRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";

const PG_INT4_MAX = 2_147_483_647;

interface RouteContext {
  params: Promise<{ galleryId: string }>;
}

interface AuthorizedLikeRequest {
  user: AuthUser;
  refreshedCookieValue: string | null;
  galleryId: number;
  db: DbClient;
}

function parsePositiveGalleryId(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0 || id > PG_INT4_MAX) {
    return null;
  }
  return id;
}

async function authorizeLikeMutation(
  req: NextRequest,
  context: RouteContext
): Promise<AuthorizedLikeRequest | NextResponse> {
  const originError = guardSameOrigin(req);
  if (originError) return originError;

  let session;
  try {
    session = await getSession(req);
  } catch {
    return authUnavailableResponse();
  }

  if (!session.user) {
    return authJson({ error: "请先登录" }, 401);
  }

  const rl = await checkMeInteractRateLimit(session.user.id);
  if (!rl.allowed) {
    return authRateLimitResponse(rl, "操作过于频繁，请稍后再试");
  }

  const { galleryId: rawId } = await context.params;
  const galleryId = parsePositiveGalleryId(rawId);
  if (!galleryId) {
    return authJson({ error: "无效的图集编号" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  return {
    user: session.user,
    refreshedCookieValue: session.refreshedCookieValue,
    galleryId,
    db,
  };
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

/**
 * Idempotently record a Member Like, boost Composite Popularity Score (+5) on first insert,
 * invalidate cached public like counts, and return the updated authoritative count.
 */
export async function PUT(req: NextRequest, context: RouteContext) {
  const auth = await authorizeLikeMutation(req, context);
  if ("status" in auth) return auth;

  const { user, refreshedCookieValue, galleryId, db } = auth;

  try {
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
      try {
        const galleryRows = await db.query(
          `SELECT title, category, image_count, cover_image_id
           FROM galleries
           WHERE id = $1
           LIMIT 1`,
          [galleryId]
        );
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
        // Snapshot lookup is best-effort; never fail a committed like.
      }

      await applyGalleryLikeScore(user.id, galleryId, snapshot);
      if (!existsInCatalog) {
        await scheduleMissingGalleryEnrichment(db, galleryId);
      }
    }

    const likeCount = await queryAuthoritativeLikeCount(db, galleryId);
    const res = authJson({ galleryId, liked: true, likeCount }, 200);
    if (refreshedCookieValue) {
      applySessionCookie(res, refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/likes] PUT failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

/**
 * Idempotently remove a Member Like, roll back Composite Popularity Score (-5)
 * aligned to its original `created_at` window, and return the updated count.
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await authorizeLikeMutation(req, context);
  if ("status" in auth) return auth;

  const { user, refreshedCookieValue, galleryId, db } = auth;

  try {
    const deletedRows = await db.query(
      `DELETE FROM user_likes
       WHERE user_id = $1 AND gallery_id = $2
       RETURNING created_at`,
      [user.id, galleryId]
    );

    if (deletedRows.length > 0) {
      await rollbackGalleryLikeScores([
        {
          userId: user.id,
          galleryId,
          createdAt: (deletedRows[0]?.created_at ?? "") as string | Date,
        },
      ]);
    }

    const likeCount = await queryAuthoritativeLikeCount(db, galleryId);
    const res = authJson({ galleryId, liked: false, likeCount }, 200);
    if (refreshedCookieValue) {
      applySessionCookie(res, refreshedCookieValue);
    }
    return res;
  } catch (error) {
    console.error("[me/likes] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
