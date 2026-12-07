import { matchesMediaQueryOrMinWidth, type ViewportQueryEnv } from "./dom-helpers";
import { FALLBACK_ASPECT_RATIO } from "./justified";

export type GalleryReadingMode = "collage" | "single";

export const GALLERY_READING_MODE_STORAGE_KEY = "veil-gallery-reading-mode";
export const DESKTOP_READING_MODE_MEDIA_QUERY = "(min-width: 768px)";

export type ReadingModeViewportEnv = ViewportQueryEnv;

export function isDesktopReadingModeViewport(
  env?: ReadingModeViewportEnv
): boolean {
  return matchesMediaQueryOrMinWidth(DESKTOP_READING_MODE_MEDIA_QUERY, 768, env);
}

export function resolveEffectiveGalleryReadingMode(
  preferredMode: GalleryReadingMode,
  isDesktopViewport: boolean
): GalleryReadingMode {
  return isDesktopViewport ? preferredMode : "collage";
}

export function normalizeGalleryReadingMode(value: unknown): GalleryReadingMode {
  return value === "single" ? "single" : "collage";
}

function resolveBrowserStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readGalleryReadingMode(
  storage?: Pick<Storage, "getItem"> | null
): GalleryReadingMode {
  const target = storage === undefined ? resolveBrowserStorage() : storage;
  if (!target) return "collage";
  try {
    return normalizeGalleryReadingMode(
      target.getItem(GALLERY_READING_MODE_STORAGE_KEY)
    );
  } catch {
    return "collage";
  }
}

export function writeGalleryReadingMode(
  mode: GalleryReadingMode,
  storage?: Pick<Storage, "setItem"> | null
): void {
  const target = storage === undefined ? resolveBrowserStorage() : storage;
  if (!target) return;
  try {
    target.setItem(GALLERY_READING_MODE_STORAGE_KEY, mode);
  } catch {}
}

export function nativeImageAspectRatio(
  width: number | null | undefined,
  height: number | null | undefined
): number {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !(width > 0) ||
    !(height > 0)
  ) {
    return FALLBACK_ASPECT_RATIO;
  }
  const ratio = width / height;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : FALLBACK_ASPECT_RATIO;
}
