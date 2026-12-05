import { NextRequest } from "next/server";
import { recordAdminAuditLog } from "@/lib/admin-audit";
import { createAdminMethodGuard, requireAdminContext } from "@/lib/admin-auth";
import {
  authUnavailableResponse,
  guardJsonMutation,
  parseJsonObject,
} from "@/lib/auth-http";
import { sanitizeDbErrorMessage } from "@/lib/db-error";
import {
  isRegistrationPaused,
  setRegistrationPaused,
} from "@/lib/site-controls";

export const runtime = "nodejs";

/**
 * Read current open-registration pause status for `/admin` members tab.
 * Stealth-404 protected for Visitors and non-admin Members.
 */
export async function GET(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const registrationPaused = await isRegistrationPaused(ctx.db);
  return ctx.json({ registrationPaused }, 200);
}

/**
 * Toggle site-wide open-registration switch (`registrationPaused`),
 * refreshing Redis `site:controls` and appending an Audit Log entry.
 * Stealth-404 protected for Visitors and non-admin Members.
 */
export async function PATCH(req: NextRequest) {
  const ctx = await requireAdminContext(req);
  if (!ctx.ok) return ctx.response;

  const guardError = guardJsonMutation(req);
  if (guardError) return ctx.withRefreshedCookie(guardError);

  const body = await parseJsonObject(req);
  if (!body || typeof body.paused !== "boolean") {
    return ctx.json({ error: "请求参数错误" }, 400);
  }

  try {
    const controls = await setRegistrationPaused(ctx.db, body.paused);
    await recordAdminAuditLog(ctx.db, {
      actorUserId: ctx.user.id,
      actorUsername: ctx.user.username,
      action: "registration.toggle",
      targetType: "site_controls",
      targetId: "site_controls",
      summary: controls.registrationPaused
        ? "暂停新用户注册"
        : "恢复开放新用户注册",
      metadata: { registrationPaused: controls.registrationPaused },
    });
    return ctx.json(
      { ok: true, registrationPaused: controls.registrationPaused },
      200
    );
  } catch (error) {
    console.error(
      "[admin/settings/registration] Failed:",
      sanitizeDbErrorMessage(error)
    );
    return authUnavailableResponse();
  }
}

const unsupportedMethod = createAdminMethodGuard(["GET", "PATCH"]);
export const POST = unsupportedMethod;
export const PUT = unsupportedMethod;
export const DELETE = unsupportedMethod;
export const HEAD = unsupportedMethod;
export const OPTIONS = unsupportedMethod;
