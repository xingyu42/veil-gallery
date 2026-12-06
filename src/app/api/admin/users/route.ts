import { NextRequest } from "next/server";
import {
  type AdminUsersResponse,
  normalizeAdminUserFilter,
  validateMePaging,
} from "@/lib/account-types";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { mapAdminUserSummaryRow } from "@/lib/admin-users";
import { authUnavailableResponse } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { escapeLikePattern } from "@/lib/search-sql";

export const runtime = "nodejs";

/**
 * List and search Member accounts with aggregate interaction and active-session counts.
 * Stealth-404 protected for Visitors and non-admin Members; never selects `password_hash`.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const { searchParams } = req.nextUrl;
  const rawQuery = (searchParams.get("q") ?? "").trim().slice(0, 100);
  const filter = normalizeAdminUserFilter(searchParams.get("filter"));
  const paging = validateMePaging(searchParams, 24, 48);
  if (!paging.ok) {
    return ctx.json({ error: paging.error }, 400);
  }
  const { limit, offset } = paging;

  const conditions: string[] = [];
  const filterParams: unknown[] = [];

  if (rawQuery.length > 0) {
    filterParams.push(`%${escapeLikePattern(rawQuery.toLowerCase())}%`);
    const idx = filterParams.length;
    conditions.push(
      `(u.username ILIKE $${idx} ESCAPE '\\' OR u.username_lower LIKE $${idx} ESCAPE '\\' OR COALESCE(u.email_lower, '') LIKE $${idx} ESCAPE '\\')`
    );
  }

  if (filter === "disabled") {
    conditions.push("u.disabled_at IS NOT NULL");
  } else if (filter === "verified") {
    conditions.push("u.email_lower IS NOT NULL AND u.email_verified_at IS NOT NULL");
  }

  const whereSql =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const limitParam = `$${filterParams.length + 1}`;
  const offsetParam = `$${filterParams.length + 2}`;

  try {
    const [rows, countRows] = await Promise.all([
      ctx.db.query(
        `SELECT
           u.id,
           u.username,
           u.role,
           u.must_change_password,
           u.email,
           u.email_verified_at,
           u.disabled_at,
           u.disabled_reason,
           u.history_paused,
           u.created_at,
           (SELECT COUNT(*)::int FROM user_bookmarks b WHERE b.user_id = u.id) AS bookmark_count,
           (SELECT COUNT(*)::int FROM user_likes l WHERE l.user_id = u.id) AS like_count,
           (SELECT COUNT(*)::int FROM user_sessions s WHERE s.user_id = u.id AND s.expires_at > NOW()) AS active_session_count
         FROM users u
         ${whereSql}
         ORDER BY u.created_at DESC, u.id DESC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        [...filterParams, limit, offset]
      ),
      ctx.db.query(
        `SELECT COUNT(*)::int AS total FROM users u ${whereSql}`,
        filterParams
      ),
    ]);

    const items = rows.map(mapAdminUserSummaryRow);
    const total = Math.max(0, Number(countRows[0]?.total ?? 0) || 0);
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    const payload: AdminUsersResponse = {
      items,
      total,
      has_next,
      next_offset,
    };
    return ctx.json(payload, 200);
  } catch (error) {
    console.error("[admin/users] Query failed:", sanitizeDbErrorMessage(error));
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["GET"]);
export const POST = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
