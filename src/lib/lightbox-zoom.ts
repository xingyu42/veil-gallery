export const LIGHTBOX_ZOOM_PILL_HIDE_MS = 2000;
const MIN_ZOOM_STAGE_DELTA = 0.15;
const MIN_ZOOM_STAGE_RATIO = 1.15;
const ZOOM_MATCH_EPSILON = 0.05;
const FALLBACK_ZOOM_STOP = 2;

export type SmartZoomStage = "fit" | "fill" | "native";

export interface SmartZoomStop {
  stage: SmartZoomStage;
  zoom: number;
}

export interface SmartZoomInput {
  naturalWidth: number | null | undefined;
  naturalHeight: number | null | undefined;
  viewportWidth: number;
  viewportHeight: number;
  maxZoom?: number;
}

function roundZoom(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function isMeaningfullyHigher(candidate: number, prev: number): boolean {
  return (
    candidate - prev >= MIN_ZOOM_STAGE_DELTA &&
    candidate / prev >= MIN_ZOOM_STAGE_RATIO
  );
}

export function computeSmartZoomStops({
  naturalWidth,
  naturalHeight,
  viewportWidth,
  viewportHeight,
  maxZoom = 4,
}: SmartZoomInput): SmartZoomStop[] {
  const safeMaxZoom =
    Number.isFinite(maxZoom) && maxZoom > 1 ? maxZoom : 1;
  const stops: SmartZoomStop[] = [{ stage: "fit", zoom: 1 }];

  if (!(viewportWidth > 0) || !(viewportHeight > 0) || safeMaxZoom <= 1) {
    return stops;
  }

  const hasDimensions =
    typeof naturalWidth === "number" &&
    typeof naturalHeight === "number" &&
    Number.isFinite(naturalWidth) &&
    Number.isFinite(naturalHeight) &&
    naturalWidth > 0 &&
    naturalHeight > 0;

  if (!hasDimensions) {
    const fallback = roundZoom(Math.min(FALLBACK_ZOOM_STOP, safeMaxZoom));
    if (isMeaningfullyHigher(fallback, 1)) {
      stops.push({ stage: "fill", zoom: fallback });
    }
    return stops;
  }

  // YARL renders contain images without upscaling beyond natural dimensions.
  const fitScale = Math.min(
    viewportWidth / naturalWidth,
    viewportHeight / naturalHeight,
    1
  );
  const fitWidth = naturalWidth * fitScale;
  const fitHeight = naturalHeight * fitScale;

  if (!(fitWidth > 0) || !(fitHeight > 0)) {
    return stops;
  }

  const rawNativeZoom = Math.min(1 / fitScale, safeMaxZoom);

  if (!isMeaningfullyHigher(rawNativeZoom, 1)) {
    return stops;
  }

  const rawFillZoom = Math.max(
    viewportWidth / fitWidth,
    viewportHeight / fitHeight
  );
  const fillZoom = roundZoom(Math.min(rawFillZoom, rawNativeZoom, safeMaxZoom));
  const nativeZoom = roundZoom(rawNativeZoom);

  if (isMeaningfullyHigher(fillZoom, stops[stops.length - 1]!.zoom)) {
    const stage: SmartZoomStage = isMeaningfullyHigher(nativeZoom, fillZoom)
      ? "fill"
      : "native";
    stops.push({ stage, zoom: fillZoom });
  }

  if (isMeaningfullyHigher(nativeZoom, stops[stops.length - 1]!.zoom)) {
    stops.push({ stage: "native", zoom: nativeZoom });
  }

  return stops;
}

export function resolveNextSmartZoom(
  currentZoom: number,
  stops: readonly SmartZoomStop[]
): number {
  const safeZoom = Number.isFinite(currentZoom) && currentZoom > 0 ? currentZoom : 1;
  const threshold = safeZoom + ZOOM_MATCH_EPSILON;
  for (const stop of stops) {
    if (stop.zoom > threshold) {
      return stop.zoom;
    }
  }
  return stops[0]?.zoom ?? 1;
}

export function formatZoomPercent(zoom: number): string {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return `${Math.round(safeZoom * 100)}%`;
}
