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

const FIRST_SCREEN_MIN_PX = 320;
const FIRST_SCREEN_MAX_PX = 560;
const FIRST_SCREEN_VIEWPORT_RATIO = 0.6;
const OVERLAP_TIE_TOLERANCE_PX = 1;

export interface VisibleFrameObservation {
  index: number;
  overlapHeight: number;
  intersectionRatio: number;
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

export function hasScrolledPastFirstScreen(
  scrollY: number,
  viewportHeight: number
): boolean {
  const safeViewport =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const threshold = Math.min(
    FIRST_SCREEN_MAX_PX,
    Math.max(
      FIRST_SCREEN_MIN_PX,
      Math.round(safeViewport * FIRST_SCREEN_VIEWPORT_RATIO)
    )
  );
  return scrollY >= threshold;
}

export function pickPrimaryVisibleFrameIndex(
  observations: Iterable<VisibleFrameObservation>,
  previousIndex: number,
  itemCount: number
): number {
  if (itemCount <= 0) return 0;
  const clamp = (idx: number) => Math.max(0, Math.min(itemCount - 1, idx));

  let best: VisibleFrameObservation | null = null;
  for (const obs of observations) {
    if (!Number.isInteger(obs.index) || obs.index < 0 || obs.index >= itemCount) {
      continue;
    }
    if (!best) {
      best = obs;
      continue;
    }

    const overlapDiff = obs.overlapHeight - best.overlapHeight;
    if (Math.abs(overlapDiff) > OVERLAP_TIE_TOLERANCE_PX) {
      if (overlapDiff > 0) best = obs;
      continue;
    }

    if (obs.overlapHeight === 0 && best.overlapHeight === 0) {
      const ratioDiff = obs.intersectionRatio - best.intersectionRatio;
      if (Math.abs(ratioDiff) > 0.001) {
        if (ratioDiff > 0) best = obs;
        continue;
      }
    }

    if (obs.index < best.index) {
      best = obs;
    }
  }

  return best ? best.index : clamp(previousIndex);
}

export function computeScrubberTargetIndex(
  rawRatio: number,
  loadedCount: number
): number {
  if (!Number.isInteger(loadedCount) || loadedCount <= 1) return 0;
  const clamped = Number.isFinite(rawRatio)
    ? Math.min(1, Math.max(0, rawRatio))
    : 0;
  return Math.min(
    loadedCount - 1,
    Math.max(0, Math.round(clamped * (loadedCount - 1)))
  );
}

export function computeStreamScrollRatio(
  scrollY: number,
  viewportHeight: number,
  streamTop: number,
  streamHeight: number,
  headerOffsetPx = 72
): number {
  if (!Number.isFinite(streamHeight) || streamHeight <= 0) return 0;
  const safeViewport =
    Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 0;
  const startScrollY = Math.max(0, streamTop - headerOffsetPx);
  const endScrollY = Math.max(
    startScrollY + 1,
    streamTop + streamHeight - safeViewport * 0.65
  );
  const progress = (scrollY - startScrollY) / (endScrollY - startScrollY);
  if (!Number.isFinite(progress)) return 0;
  return Math.min(1, Math.max(0, progress));
}
