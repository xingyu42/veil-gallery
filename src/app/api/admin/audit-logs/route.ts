import { NextRequest } from "next/server";
import { validateMePaging } from "@/lib/account-types";
import { listAdminAuditLogs } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import { authUnavailableResponse } from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";

export const runtime = "nodejs";

/**
 * Return paginated `admin_audit_logs` entries in reverse chronological order.
 * Stealth-404 protected for Visitors and non-admin Members.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const paging = validateMePaging(req.nextUrl.searchParams, 24, 48);
  if (!paging.ok) {
    return ctx.json({ error: paging.error }, 400);
  }
  const { limit, offset } = paging;

  try {
    const result = await listAdminAuditLogs(ctx.db, { limit, offset });
    return ctx.json(result, 200);
  } catch (error) {
    console.error("[admin/audit-logs] Query failed:", sanitizeDbErrorMessage(error));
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
