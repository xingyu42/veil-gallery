import { FALLBACK_ASPECT_RATIO } from "./justified";

export type GalleryReadingMode = "collage" | "single";

export const GALLERY_READING_MODE_STORAGE_KEY = "veil-gallery-reading-mode";
export const DESKTOP_READING_MODE_MEDIA_QUERY = "(min-width: 768px)";

export interface ReadingModeViewportEnv {
  matchMedia?: ((query: string) => { matches: boolean }) | null;
  innerWidth?: number | null;
}

export function isDesktopReadingModeViewport(
  env?: ReadingModeViewportEnv
): boolean {
  const hasExplicitMatchMedia = env !== undefined && "matchMedia" in env;
  const matchMediaFn = hasExplicitMatchMedia
    ? env.matchMedia
    : typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : null;

  if (typeof matchMediaFn === "function") {
    try {
      const result = matchMediaFn(DESKTOP_READING_MODE_MEDIA_QUERY);
      if (result && typeof result.matches === "boolean") {
        return result.matches;
      }
    } catch {}
  }

  const width =
    env !== undefined && "innerWidth" in env
      ? env.innerWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : null;

  if (typeof width === "number" && Number.isFinite(width) && width > 0) {
    return width >= 768;
  }

  return true;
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
  } catch {
    // Switching reading mode still works when storage is blocked or full.
  }
}

/**
 * Uncropped native width / height for single-column long-scroll reading.
 * Falls back to 3/4 when dimensions are missing or non-positive.
 */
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

/**
 * Returns true once the page has scrolled past the initial viewport fold,
 * calibrated between 320px (short screens) and 560px (tall desktops).
 */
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

/**
 * Selects the primary frame currently occupying the central viewport band.
 * - Preserves a clamped previousIndex when no frame currently intersects (e.g. gap between tall photos).
 * - Prefers the frame with larger overlap height in the central band.
 * - Breaks same-row ties (within 1px subpixel rounding) in reading order (lowest index).
 */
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
