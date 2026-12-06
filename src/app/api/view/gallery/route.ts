import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/auth-csrf";
import { isGalleryHidden } from "@/lib/gallery-hidden";
import { recordGalleryView } from "@/lib/gallery-views";
import {
  checkGalleryViewIpRateLimit,
  checkGalleryViewRateLimit,
} from "@/lib/rate-limit";
import { getRedis } from "@/lib/redis";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };

function asString(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.slice(0, max);
}

function asNonNegInt(v: unknown): number {
  const n = typeof v === "number" ? v : parseInt(String(v ?? ""), 10);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Fire-and-forget gallery detail view beacon.
 * Always 204 on valid shape (including rate-limit skip / Redis fail-open).
 * 400 only for malformed body / invalid id.
 * Rate-limits BEFORE hidden-status DB lookups to shield Neon from beacon spam.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }

  if (!body || typeof body !== "object") {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }

  const raw = body as Record<string, unknown>;
  const id = asNonNegInt(raw.id);
  if (!id || id <= 0) {
    return new NextResponse(null, { status: 400, headers: NO_STORE });
  }

  if (!getRedis()) {
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  }

  const ip = getClientIp(req);
  const ipLimit = await checkGalleryViewIpRateLimit(ip);
  if (!ipLimit.allowed || ipLimit.remaining < 0) {
    console.info(`[gallery-views] skip:ip-rate ip=${ip} id=${id}`);
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  }

  const limit = await checkGalleryViewRateLimit(ip, id);
  if (!limit.allowed || limit.remaining < 0) {
    console.info(`[gallery-views] skip:rate ip=${ip} id=${id}`);
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  }

  if (await isGalleryHidden(id)) {
    return new NextResponse(null, { status: 204, headers: NO_STORE });
  }

  const title = asString(raw.title, 200);
  const category = asString(raw.category, 100) || null;
  const coverId = asNonNegInt(raw.coverId ?? raw.cover_id);
  const imageCount = asNonNegInt(raw.imageCount ?? raw.image_count);

  await recordGalleryView({
    id,
    title,
    coverId,
    category,
    imageCount,
  });

  return new NextResponse(null, { status: 204, headers: NO_STORE });
}
