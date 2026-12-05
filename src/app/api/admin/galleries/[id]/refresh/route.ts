import { revalidatePath } from "next/cache";
import { NextRequest } from "next/server";
import {
  type AdminGallerySummary,
  parsePositiveIntId,
} from "@/lib/account-types";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  ADMIN_GALLERY_SELECT_COLUMNS,
  mapAdminGalleryRow,
} from "@/lib/admin-catalog";
import { getGallery } from "@/lib/api";
import { authUnavailableResponse, guardSameOrigin } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
} from "@/lib/search-enrichment";
import type { GalleryDetail } from "@/lib/types";
import { describeUpstreamError, getErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function isUpstreamNotFound(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === 404
  ) {
    return true;
  }
  return error instanceof Error && /^API\s+404\b/i.test(error.message);
}

function buildFallbackSummary(detail: GalleryDetail): AdminGallerySummary {
  const coverId = detail.cover?.image_id ?? detail.cover_image_id ?? null;
  return {
    id: detail.id,
    title: detail.title,
    category: detail.category?.trim() || null,
    imageCount: Math.max(0, detail.image_count ?? 0),
    uploadedImages: Math.max(0, detail.uploaded_images ?? 0),
    coverImageId: coverId && coverId > 0 ? coverId : null,
    likeCount: 0,
    hiddenAt: null,
    enrichedAt: null,
    updatedAt: detail.updated_at || new Date(0).toISOString(),
  };
}

/**
 * Re-fetch a single gallery from upstream and refresh its metadata in `galleries`
 * without altering `hidden_at`, then revalidate `/gallery/[id]` and record an audit log.
 */
export async function POST(req: NextRequest, context: RouteContext) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const originError = guardSameOrigin(req);
  if (originError) return ctx.withRefreshedCookie(originError);

  const { id: rawId } = await context.params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return ctx.json({ error: "无效的图集编号" }, 400);
  }

  let detail: GalleryDetail;
  try {
    detail = await getGallery(String(id));
  } catch (error) {
    if (isUpstreamNotFound(error)) {
      return ctx.json({ error: "未找到对应图集" }, 404);
    }
    const safeMsg = describeUpstreamError(
      getErrorMessage(error, "图集信息获取失败，请稍后重试"),
      "图集信息获取失败，请稍后重试"
    );
    return ctx.json({ error: safeMsg }, 502);
  }

  try {
    const saved = await upsertGalleryEnrichmentFromDetail(detail, ctx.db, {
      throwOnDbError: true,
    });
    if (
      !saved &&
      !(
        typeof detail.uploaded_images === "number" &&
        Number.isFinite(detail.uploaded_images) &&
        detail.uploaded_images <= 0
      )
    ) {
      await updateExistingEnrichmentFromDetail(detail, ctx.db);
    }

    const rows = await ctx.db.query(
      `SELECT ${ADMIN_GALLERY_SELECT_COLUMNS}
       FROM galleries g
       WHERE g.id = $1
       LIMIT 1`,
      [id]
    );
    const gallery =
      rows.length > 0 ? mapAdminGalleryRow(rows[0]!) : buildFallbackSummary(detail);

    try {
      revalidatePath(`/gallery/${id}`);
    } catch {
      // Ignore outside Next.js request contexts.
    }

    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "gallery.refresh",
      targetType: "gallery",
      targetId: String(id),
      summary: `刷新图集 #${id} 元数据`,
      metadata: { title: gallery.title },
    });

    return ctx.json({ ok: true, gallery }, 200);
  } catch (error) {
    console.error(
      "[admin/galleries/refresh] Failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["POST"]);
export const GET = unsupportedMethod;
export const PUT = unsupportedMethod;
export const PATCH = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
