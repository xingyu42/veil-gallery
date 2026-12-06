import { adminNotFoundResponse, requireAdminContext } from "@/lib/admin-auth";
import { readSessionTokenFromRequest } from "@/lib/auth-session";

export const runtime = "nodejs";

async function handleAdminCatchAll(req: Request) {
  if (readSessionTokenFromRequest(req)) {
    const ctx = await requireAdminContext(req);
    if (!ctx.ok) {
      return ctx.response;
    }
  }
  return adminNotFoundResponse(req);
}

export const GET = handleAdminCatchAll;
export const POST = handleAdminCatchAll;
export const PUT = handleAdminCatchAll;
export const PATCH = handleAdminCatchAll;
export const DELETE = handleAdminCatchAll;
export const HEAD = handleAdminCatchAll;
export const OPTIONS = handleAdminCatchAll;
