import { NextResponse } from "next/server";
import { parsePositiveIntId } from "@/lib/account-types";
import { getImageMeta } from "@/lib/api";
import { checkGalleryVisibility } from "@/lib/gallery-hidden";
import {
  scheduleGalleryEnrichment,
  upsertGalleryEnrichmentFromImageMeta,
} from "@/lib/search-enrichment";
import { upstreamJsonError } from "@/lib/upstream-error";

export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!id || !/^\d+$/.test(id)) {
    return NextResponse.json(
      { error: "invalid id" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const meta = await getImageMeta(id);
    const galleryId = parsePositiveIntId(meta.gallery?.id);
    const headers = { "Cache-Control": "private, no-store" };
    if (galleryId === null) {
      const { id, width, height, orientation, sort_order } = meta;
      return NextResponse.json({ id, width, height, orientation, sort_order }, { headers });
    }
    if (await checkGalleryVisibility(galleryId) !== "visible") {
      return NextResponse.json({ error: "Not Found" }, { status: 404, headers });
    }

    scheduleGalleryEnrichment(() => upsertGalleryEnrichmentFromImageMeta(meta));
    return NextResponse.json(meta, { headers });
  } catch (e) {
    return upstreamJsonError(e, 500);
  }
}
