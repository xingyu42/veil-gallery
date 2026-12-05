import { NextRequest } from "next/server";
import {
  authJson,
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import {
  AccountDbUnavailableError,
  clearSessionCookie,
  evictSessionCaches,
  getSession,
} from "@/lib/auth-session";
import { checkCurrentPasswordMatch } from "@/lib/auth-verification";
import { getDb } from "@/lib/db";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  type LikeRollbackEntry,
  rollbackGalleryLikeScores,
} from "@/lib/gallery-views";

export const runtime = "nodejs";

function parseJsonArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function extractRollbackLikes(
  userId: number,
  rawLikes: unknown
): LikeRollbackEntry[] {
  const entries: LikeRollbackEntry[] = [];
  for (const item of parseJsonArray(rawLikes)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const galleryId = Number(rec.gallery_id);
    if (!Number.isSafeInteger(galleryId) || galleryId <= 0) continue;
    const createdAt = rec.created_at;
    if (
      typeof createdAt !== "string" &&
      !(createdAt instanceof Date)
    ) {
      continue;
    }
    entries.push({ userId, galleryId, createdAt });
  }
  return entries;
}

function extractSessionHashes(
  rawHashes: unknown,
  currentTokenHash: string | null
): string[] {
  const hashes = new Set<string>();
  for (const item of parseJsonArray(rawHashes)) {
    if (typeof item === "string" && item.length > 0) {
      hashes.add(item);
    }
  }
  if (currentTokenHash) {
    hashes.add(currentTokenHash);
  }
  return Array.from(hashes);
}

/**
 * Permanently delete the signed-in Member's account after verifying `currentPassword`.
 * Executes a single atomic CTE to collect deleted likes & session hashes while cascading
 * bookmarks/view history/verification codes, then rolls back Composite Popularity Scores,
 * clears cached like counts, evicts Redis session caches, and clears `vg_session`.
 */
export async function DELETE(req: NextRequest) {
  const guardError = guardJsonMutation(req);
  if (guardError) return guardError;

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

  const body = await parseJsonObject(req);
  if (!body) {
    return authJson({ error: "请求格式错误" }, 400);
  }

  if (typeof body.currentPassword !== "string" || body.currentPassword.length === 0) {
    return authJson({ error: "请输入当前密码" }, 400);
  }

  const db = getDb();
  if (!db) {
    return authUnavailableResponse();
  }

  try {
    const authRows = await db.query(
      `SELECT password_hash
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [session.user.id]
    );
    const currentUser = authRows[0];
    if (!currentUser) {
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const passwordErr = await checkCurrentPasswordMatch(
      body.currentPassword,
      typeof currentUser.password_hash === "string"
        ? currentUser.password_hash
        : null
    );
    if (passwordErr) {
      return passwordErr;
    }

    const deletedRows = await db.query(
      `WITH deleted_likes AS (
         DELETE FROM user_likes WHERE user_id = $1 RETURNING gallery_id, created_at
       ),
       deleted_sessions AS (
         DELETE FROM user_sessions WHERE user_id = $1 RETURNING token_hash
       ),
       deleted_user AS (
         DELETE FROM users WHERE id = $1 RETURNING id
       )
       SELECT
         (SELECT json_agg(json_build_object('gallery_id', gallery_id, 'created_at', created_at)) FROM deleted_likes) AS likes,
         (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes,
         EXISTS (SELECT 1 FROM deleted_user) AS user_deleted`,
      [session.user.id]
    );

    const row = deletedRows[0];
    if (row && row.user_deleted === false) {
      await evictSessionCaches(
        extractSessionHashes(row.token_hashes, session.tokenHash)
      );
      return clearSessionCookie(authJson({ error: "请先登录" }, 401));
    }

    const likeEntries = extractRollbackLikes(session.user.id, row?.likes);
    const tokenHashes = extractSessionHashes(
      row?.token_hashes,
      session.tokenHash
    );

    await rollbackGalleryLikeScores(likeEntries, { recordWindowLock: false });
    await evictSessionCaches(tokenHashes);

    return clearSessionCookie(authJson({ ok: true }, 200));
  } catch (error) {
    console.error("[me/account] DELETE failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}
