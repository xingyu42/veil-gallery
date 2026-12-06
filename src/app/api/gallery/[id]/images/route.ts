import { NextRequest, NextResponse } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { getGalleryImages } from "@/lib/api";
import { isGalleryHidden } from "@/lib/gallery-hidden";
import { upstreamJsonError } from "@/lib/upstream-error";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const galleryId = parsePositiveIntId(id);
  if (galleryId === null) {
    return NextResponse.json(
      { error: "Not Found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (await isGalleryHidden(galleryId)) {
    return NextResponse.json(
      { error: "Not Found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const offset = Math.max(
    0,
    Number.parseInt(request.nextUrl.searchParams.get("offset") || "0", 10) || 0
  );
  const limit = Math.min(
    40,
    Math.max(
      1,
      Number.parseInt(request.nextUrl.searchParams.get("limit") || "20", 10) ||
        20
    )
  );

  const total = Math.max(
    0,
    Number.parseInt(request.nextUrl.searchParams.get("total") || "0", 10) || 0
  );
  const after = Math.max(
    0,
    Number.parseInt(request.nextUrl.searchParams.get("after") || String(offset), 10) ||
      offset
  );

  try {
    const data = await getGalleryImages(String(galleryId), offset, limit, total, after);
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60",
      },
    });
  } catch (error) {
    return upstreamJsonError(error, 502, "加载失败");
  }
}
