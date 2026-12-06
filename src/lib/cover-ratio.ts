import type { GalleryListItem } from "./types";

export const MIN_COVER_RATIO = 0.52;
export const MAX_COVER_RATIO = 1.85;
export const FALLBACK_COVER_RATIO = 0.75;

export function clampCoverRatio(raw: number): number {
  return Math.min(MAX_COVER_RATIO, Math.max(MIN_COVER_RATIO, raw));
}

export function getExplicitCoverRatio(gallery: GalleryListItem): number | null {
  const w = gallery.cover?.width;
  const h = gallery.cover?.height;
  if (typeof w === "number" && typeof h === "number" && w > 0 && h > 0) {
    return clampCoverRatio(w / h);
  }
  return null;
}
