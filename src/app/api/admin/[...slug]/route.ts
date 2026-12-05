import { adminNotFoundResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";

function handleAdminCatchAll(req: Request) {
  return adminNotFoundResponse(req);
}

export const GET = handleAdminCatchAll;
export const POST = handleAdminCatchAll;
export const PUT = handleAdminCatchAll;
export const PATCH = handleAdminCatchAll;
export const DELETE = handleAdminCatchAll;
export const HEAD = handleAdminCatchAll;
export const OPTIONS = handleAdminCatchAll;
