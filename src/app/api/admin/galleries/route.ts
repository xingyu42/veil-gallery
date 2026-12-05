import { NextRequest } from "next/server";
import {
  type AdminGalleriesResponse,
  normalizeAdminGalleryFilter,
  parsePositiveIntId,
  validateMePaging,
} from "@/lib/account-types";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  ADMIN_GALLERY_SELECT_COLUMNS,
  mapAdminGalleryRow,
} from "@/lib/admin-catalog";
import { authUnavailableResponse } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import { DISPLAYABLE_GALLERY_SQL, escapeLikePattern } from "@/lib/search-sql";

export const runtime = "nodejs";

/**
 * Search and filter catalog galleries for Administrators (`all | hidden | unenriched`).
 * Prioritizes exact numeric `id` match when `q` is a positive integer.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const sp = req.nextUrl.searchParams;
  const q = sp.get("q")?.trim() ?? "";
  const filter = normalizeAdminGalleryFilter(sp.get("filter"));
  const paging = validateMePaging(sp, 24, 48);
  if (!paging.ok) {
    return ctx.json({ error: paging.error }, 400);
  }
  const { limit, offset } = paging;

  const whereParts: string[] = [];
  const params: unknown[] = [];

  if (filter === "hidden") {
    whereParts.push("g.hidden_at IS NOT NULL");
  } else if (filter === "unenriched") {
    whereParts.push(`g.enriched_at IS NULL AND ${DISPLAYABLE_GALLERY_SQL}`);
  }

  let orderBy = "ORDER BY g.updated_at DESC, g.id DESC";

  if (q) {
    const numericId = /^\d+$/.test(q) ? parsePositiveIntId(q) : null;
    const likePattern = `%${escapeLikePattern(q)}%`;
    if (numericId !== null) {
      params.push(numericId);
      const idParam = `$${params.length}`;
      params.push(likePattern);
      const likeParam = `$${params.length}`;
      whereParts.push(
        `(g.id = ${idParam}
          OR g.title ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.model_name, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.model_name_cn, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.series_number, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.category, '') ILIKE ${likeParam} ESCAPE '\\')`
      );
      orderBy = `ORDER BY (CASE WHEN g.id = ${idParam} THEN 0 ELSE 1 END) ASC, g.updated_at DESC, g.id DESC`;
    } else {
      params.push(likePattern);
      const likeParam = `$${params.length}`;
      whereParts.push(
        `(g.title ILIKE ${likeParam} ESCAPE '\\'
          OR g.search_title ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.model_name, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.model_name_cn, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.series_number, '') ILIKE ${likeParam} ESCAPE '\\'
          OR COALESCE(g.category, '') ILIKE ${likeParam} ESCAPE '\\')`
      );
    }
  }

  const whereClause =
    whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
  const limitParam = `$${params.length + 1}`;
  const offsetParam = `$${params.length + 2}`;

  try {
    const [rows, countRows] = await Promise.all([
      ctx.db.query(
        `SELECT ${ADMIN_GALLERY_SELECT_COLUMNS}
         FROM galleries g
         ${whereClause}
         ${orderBy}
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        [...params, limit, offset]
      ),
      ctx.db.query(
        `SELECT COUNT(*)::int AS total
         FROM galleries g
         ${whereClause}`,
        params
      ),
    ]);

    const items = rows.map(mapAdminGalleryRow);
    const total = Math.max(0, Number(countRows[0]?.total ?? 0) || 0);
    const next_offset = offset + items.length;
    const has_next = next_offset < total;

    const payload: AdminGalleriesResponse = {
      items,
      total,
      has_next,
      next_offset,
    };
    return ctx.json(payload, 200);
  } catch (error) {
    console.error("[admin/galleries] GET failed:", sanitizeDbErrorMessage(error));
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
