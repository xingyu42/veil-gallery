import { parseGalleryTitle, type ParsedGalleryTitle } from "@/lib/gallery-title";
import { cleanDisplayTags } from "@/lib/search-tag-utils";
import type { GalleryImage, ImageMeta } from "@/lib/types";

export const LIGHTBOX_DESKTOP_SIDEBAR_WIDTH_PX = 320;
export const LIGHTBOX_PULL_DISMISS_DISTANCE_PX = 180;
export const LIGHTBOX_PULL_MIN_SCALE = 0.88;
export const LIGHTBOX_PULL_MIN_BACKDROP_OPACITY = 0.08;
export const LIGHTBOX_ZOOM_ACTIVE_THRESHOLD = 1.01;

export interface PullDismissVisualState {
  active: boolean;
  progress: number;
  photoScale: number;
  backdropOpacity: number;
  hudOpacity: number;
}

export interface LightboxHudState {
  isZoomed: boolean;
  desktopDocked: boolean;
  dockInsetPx: number;
  sheetOccludesStrip: boolean;
  stripHidden: boolean;
  stripInert: boolean;
  mobileTopHudHidden: boolean;
}

export interface ImageMetadataSections {
  isStaleMeta: boolean;
  hideStaleMeta: boolean;
  sizeLabel: string | null;
  orientationLabel: string | null;
  releaseDateLabel: string | null;
  models: string[];
  galleryParsed: ParsedGalleryTitle | null;
  galleryCategory: string | null;
  cleanedTags: string[];
  hasBasicsSection: boolean;
  hasGallerySection: boolean;
  hasTagsSection: boolean;
  showEmptyFallback: boolean;
}

export function parsePullOffsetPx(rawValue: string | null | undefined): number {
  if (!rawValue) return 0;
  const parsed = Number.parseFloat(rawValue);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return parsed;
}

export function computePullDismissState(
  pullOffsetPx: number,
  options?: { reducedMotion?: boolean }
): PullDismissVisualState {
  const clampedOffset = Number.isFinite(pullOffsetPx)
    ? Math.max(0, pullOffsetPx)
    : 0;
  if (clampedOffset <= 0) {
    return {
      active: false,
      progress: 0,
      photoScale: 1,
      backdropOpacity: 1,
      hudOpacity: 1,
    };
  }

  const progress = Math.min(1, clampedOffset / LIGHTBOX_PULL_DISMISS_DISTANCE_PX);
  const reducedMotion = Boolean(options?.reducedMotion);
  const photoScale = reducedMotion
    ? 1
    : Number(
        (1 - (1 - LIGHTBOX_PULL_MIN_SCALE) * progress).toFixed(4)
      );
  const backdropOpacity = Number(
    (1 - (1 - LIGHTBOX_PULL_MIN_BACKDROP_OPACITY) * progress).toFixed(4)
  );
  const hudOpacity = Number(Math.max(0, 1 - progress * 2).toFixed(4));

  return {
    active: true,
    progress: Number(progress.toFixed(4)),
    photoScale,
    backdropOpacity,
    hudOpacity,
  };
}

export function resolveLightboxHudState({
  isDesktop,
  metaOpen,
  stripOpen,
  zoomLevel,
}: {
  isDesktop: boolean;
  metaOpen: boolean;
  stripOpen: boolean;
  zoomLevel: number;
}): LightboxHudState {
  const isZoomed = zoomLevel > LIGHTBOX_ZOOM_ACTIVE_THRESHOLD;
  const desktopDocked = isDesktop && metaOpen;
  const dockInsetPx = desktopDocked ? LIGHTBOX_DESKTOP_SIDEBAR_WIDTH_PX : 0;
  const sheetOccludesStrip = !isDesktop && metaOpen;
  const stripInert = sheetOccludesStrip || isZoomed;
  const stripHidden = !stripOpen || stripInert;
  const mobileTopHudHidden = !isDesktop && isZoomed;

  return {
    isZoomed,
    desktopDocked,
    dockInsetPx,
    sheetOccludesStrip,
    stripHidden,
    stripInert,
    mobileTopHudHidden,
  };
}

function formatOrientationLabel(
  orientation?: string | null,
  width?: number | null,
  height?: number | null
): string | null {
  const raw = orientation?.trim().toLowerCase();
  if (raw === "portrait") return "竖构图";
  if (raw === "landscape") return "横构图";
  if (raw === "square") return "方构图";
  if (width && height && width > 0 && height > 0) {
    if (height > width) return "竖构图";
    if (width > height) return "横构图";
    return "方构图";
  }
  return null;
}

function formatReleaseDateLabel(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const datePrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  if (datePrefix) return datePrefix;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

function collectUniqueModels(meta: ImageMeta | null): string[] {
  if (!meta) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  const candidates = [
    meta.model_name_cn,
    meta.model_name,
    meta.gallery?.model_name_cn,
    meta.gallery?.model_name,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    models.push(trimmed);
  }
  return models;
}

export function resolveImageMetadataSections({
  current,
  meta,
  metaLoading,
  metaError,
  galleryId,
  seriesNumber,
  title,
}: {
  current: GalleryImage | null;
  meta: ImageMeta | null;
  metaLoading: boolean;
  metaError: string | null;
  galleryId?: number;
  seriesNumber?: string | null;
  title: string;
}): ImageMetadataSections {
  const isStaleMeta = Boolean(meta && current && meta.id !== current.id);
  const hideStaleMeta = Boolean(metaError && isStaleMeta && !metaLoading);
  const activeMeta = meta && !isStaleMeta ? meta : null;
  const resolvedWidth = activeMeta?.width ?? current?.width ?? null;
  const resolvedHeight = activeMeta?.height ?? current?.height ?? null;
  const sizeLabel =
    resolvedWidth && resolvedHeight && resolvedWidth > 0 && resolvedHeight > 0
      ? `${resolvedWidth} × ${resolvedHeight}`
      : null;
  const orientationLabel = formatOrientationLabel(
    activeMeta?.orientation ?? current?.orientation,
    resolvedWidth,
    resolvedHeight
  );
  const releaseDateLabel = hideStaleMeta
    ? null
    : formatReleaseDateLabel(meta?.release_time ?? meta?.gallery?.release_time);
  const models = hideStaleMeta ? [] : collectUniqueModels(meta);
  const galleryParsed =
    meta?.gallery && !hideStaleMeta
      ? parseGalleryTitle(
          meta.gallery.title,
          meta.gallery.id === galleryId
            ? (meta.gallery.series_number ?? seriesNumber)
            : meta.gallery.series_number
        )
      : null;
  const galleryCategory =
    !hideStaleMeta && meta?.gallery?.category?.trim()
      ? meta.gallery.category.trim()
      : null;
  const cleanedTags = hideStaleMeta
    ? []
    : cleanDisplayTags(meta?.tags, meta?.gallery?.title ?? title);

  const hasBasicsSection = Boolean(
    sizeLabel || orientationLabel || releaseDateLabel || models.length > 0
  );
  const hasGallerySection = Boolean(
    meta?.gallery &&
      galleryParsed &&
      (galleryParsed.primaryTitle.trim().length > 0 || Boolean(galleryCategory))
  );
  const hasTagsSection = cleanedTags.length > 0;
  const showEmptyFallback =
    !metaLoading &&
    !metaError &&
    !hasBasicsSection &&
    !hasGallerySection &&
    !hasTagsSection;

  return {
    isStaleMeta,
    hideStaleMeta,
    sizeLabel,
    orientationLabel,
    releaseDateLabel,
    models,
    galleryParsed,
    galleryCategory,
    cleanedTags,
    hasBasicsSection,
    hasGallerySection,
    hasTagsSection,
    showEmptyFallback,
  };
}
