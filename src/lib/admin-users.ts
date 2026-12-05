import {
  type AdminUserSummary,
  type UserRole,
  parsePositiveIntId,
} from "./account-types";
import type { AdminContext } from "./admin-auth";
import { formatEmailMasked } from "./auth-crypto";
import type { DbClient, DbRow } from "./db";
import type { LikeRollbackEntry } from "./gallery-views";
import type { NextResponse } from "next/server";

export interface AdminTargetUser {
  id: number;
  username: string;
  role: UserRole;
  disabledAt: string | null;
}

export function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
    return value;
  }
  return new Date(0).toISOString();
}

export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, "\\$&");
}

export function mapAdminUserSummaryRow(row: DbRow): AdminUserSummary {
  const hasEmail = Boolean(row.email && row.email_verified_at);
  const emailMasked =
    hasEmail && typeof row.email === "string"
      ? formatEmailMasked(row.email)
      : null;

  return {
    id: Number(row.id),
    username: String(row.username ?? ""),
    role: row.role === "admin" ? "admin" : "member",
    mustChangePassword: Boolean(row.must_change_password),
    hasEmail,
    emailMasked,
    disabledAt:
      row.disabled_at === null || row.disabled_at === undefined
        ? null
        : toIsoString(row.disabled_at),
    disabledReason:
      typeof row.disabled_reason === "string" && row.disabled_reason.length > 0
        ? row.disabled_reason
        : null,
    historyPaused: Boolean(row.history_paused),
    createdAt: toIsoString(row.created_at),
    bookmarkCount: Math.max(0, Number(row.bookmark_count ?? 0) || 0),
    likeCount: Math.max(0, Number(row.like_count ?? 0) || 0),
    activeSessionCount: Math.max(0, Number(row.active_session_count ?? 0) || 0),
  };
}

/**
 * Fetch minimal non-sensitive target user fields for Administrator member actions.
 */
export async function findAdminTargetUser(
  db: DbClient,
  userId: number
): Promise<AdminTargetUser | null> {
  const rows = await db.query(
    `SELECT id, username, role, disabled_at
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );
  const row = rows[0];
  if (!row) return null;

  return {
    id: Number(row.id),
    username: String(row.username ?? ""),
    role: row.role === "admin" ? "admin" : "member",
    disabledAt:
      row.disabled_at === null || row.disabled_at === undefined
        ? null
        : toIsoString(row.disabled_at),
  };
}

/**
 * Validate route `id`, enforce self/admin protection, and verify the target Member exists.
 */
export async function resolveAdminUserActionTarget(
  ctx: AdminContext,
  rawId: string,
  options: {
    allowOtherAdmins?: boolean;
    selfError: string;
    adminError?: string;
  }
): Promise<
  | { ok: true; target: AdminTargetUser }
  | { ok: false; response: NextResponse }
> {
  const targetId = parsePositiveIntId(rawId);
  if (targetId === null) {
    return { ok: false, response: ctx.json({ error: "无效的成员编号" }, 400) };
  }

  if (targetId === ctx.user.id) {
    return {
      ok: false,
      response: ctx.json({ error: options.selfError }, 400),
    };
  }

  const target = await findAdminTargetUser(ctx.db, targetId);
  if (!target) {
    return { ok: false, response: ctx.json({ error: "用户不存在" }, 404) };
  }

  if (!options.allowOtherAdmins && target.role === "admin") {
    return {
      ok: false,
      response: ctx.json(
        { error: options.adminError ?? options.selfError },
        400
      ),
    };
  }

  return { ok: true, target };
}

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

/**
 * Extract `LikeRollbackEntry[]` from CTE `json_agg(json_build_object('gallery_id', ..., 'created_at', ...))`.
 */
export function extractRollbackLikes(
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
    if (typeof createdAt !== "string" && !(createdAt instanceof Date)) {
      continue;
    }
    entries.push({ userId, galleryId, createdAt });
  }
  return entries;
}

/**
 * Extract unique non-empty session `token_hash` values from CTE `json_agg(token_hash)`.
 */
export function extractSessionHashes(rawHashes: unknown): string[] {
  const hashes = new Set<string>();
  for (const item of parseJsonArray(rawHashes)) {
    if (typeof item === "string" && item.length > 0) {
      hashes.add(item);
    }
  }
  return Array.from(hashes);
}
