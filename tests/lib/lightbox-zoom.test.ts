import { describe, expect, it } from "vitest";
import {
  LIGHTBOX_ZOOM_PILL_HIDE_MS,
  computeSmartZoomStops,
  formatZoomPercent,
  resolveNextSmartZoom,
} from "@/lib/lightbox-zoom";

describe("lightbox 3-stage smart double-click zoom", () => {
  it("computes fit -> fill -> 1:1 stops for high-res portrait image in desktop viewport", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 2400,
      naturalHeight: 3600,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 8,
    });

    expect(stops.map((s) => s.stage)).toEqual(["fit", "fill", "native"]);
    expect(stops[0]?.zoom).toBe(1);
    expect(stops[1]?.zoom).toBeCloseTo(2, 2);
    expect(stops[2]?.zoom).toBeCloseTo(4, 2);

    expect(resolveNextSmartZoom(1, stops)).toBeCloseTo(2, 2);
    expect(resolveNextSmartZoom(2, stops)).toBeCloseTo(4, 2);
    expect(resolveNextSmartZoom(4, stops)).toBe(1);
  });

  it("computes 3 distinct stops for portrait photo in tall mobile viewport", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 1000,
      naturalHeight: 1500,
      viewportWidth: 390,
      viewportHeight: 844,
      maxZoom: 8,
    });

    expect(stops.map((s) => s.stage)).toEqual(["fit", "fill", "native"]);
    expect(stops[0]?.zoom).toBe(1);
    expect(stops[1]?.zoom).toBeCloseTo(844 / 585, 2);
    expect(stops[2]?.zoom).toBeCloseTo(1000 / 390, 2);
  });

  it("skips fill stage when image aspect ratio already matches viewport", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 3840,
      naturalHeight: 2160,
      viewportWidth: 1280,
      viewportHeight: 720,
      maxZoom: 8,
    });

    expect(stops.map((s) => s.stage)).toEqual(["fit", "native"]);
    expect(stops[0]?.zoom).toBe(1);
    expect(stops[1]?.zoom).toBeCloseTo(3, 2);
    expect(resolveNextSmartZoom(1, stops)).toBeCloseTo(3, 2);
    expect(resolveNextSmartZoom(3, stops)).toBe(1);
  });

  it("skips fill stage when gap from fit is negligibly small", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 1000,
      naturalHeight: 1500,
      viewportWidth: 400,
      viewportHeight: 620,
      maxZoom: 8,
    });

    expect(stops.map((s) => s.stage)).toEqual(["fit", "native"]);
    expect(stops[1]?.zoom).toBeCloseTo(2.5, 2);
  });

  it("deduplicates fill and native stops when both resolve to the same zoom", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 1200,
      naturalHeight: 1800,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 8,
    });

    expect(stops).toHaveLength(2);
    expect(stops[0]?.zoom).toBe(1);
    expect(stops[1]?.zoom).toBeCloseTo(2, 2);
    expect(resolveNextSmartZoom(1, stops)).toBeCloseTo(2, 2);
    expect(resolveNextSmartZoom(2, stops)).toBe(1);
  });

  it("skips meaningless upscale stages when natural dimensions fit within viewport", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 400,
      naturalHeight: 600,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 4,
    });

    expect(stops).toEqual([{ stage: "fit", zoom: 1 }]);
    expect(resolveNextSmartZoom(1, stops)).toBe(1);
    // Still resets back to fit if user zoomed in via wheel/pinch
    expect(resolveNextSmartZoom(1.8, stops)).toBe(1);
  });

  it("does not upscale fill beyond 1:1 native pixels on ultra-narrow photos", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 900,
      naturalHeight: 1800,
      viewportWidth: 1800,
      viewportHeight: 900,
      maxZoom: 8,
    });

    expect(stops).toHaveLength(2);
    expect(stops[0]?.zoom).toBe(1);
    expect(stops[1]?.zoom).toBeCloseTo(2, 2);
  });

  it("caps computed stops at maxZoom and falls back gracefully when image dimensions are missing", () => {
    const capped = computeSmartZoomStops({
      naturalWidth: 2400,
      naturalHeight: 3600,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 2.5,
    });
    expect(capped[capped.length - 1]?.zoom).toBeLessThanOrEqual(2.5);

    const unknownDims = computeSmartZoomStops({
      naturalWidth: null,
      naturalHeight: null,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 4,
    });
    expect(unknownDims.map((s) => s.zoom)).toEqual([1, 2]);
    expect(resolveNextSmartZoom(1, unknownDims)).toBe(2);
    expect(resolveNextSmartZoom(2, unknownDims)).toBe(1);
  });

  it("advances cleanly from intermediate manual zoom levels and formats zoom percent", () => {
    const stops = computeSmartZoomStops({
      naturalWidth: 2400,
      naturalHeight: 3600,
      viewportWidth: 1200,
      viewportHeight: 900,
      maxZoom: 8,
    });

    expect(resolveNextSmartZoom(1.3, stops)).toBeCloseTo(2, 2);
    expect(resolveNextSmartZoom(1.98, stops)).toBeCloseTo(4, 2);
    expect(resolveNextSmartZoom(4.2, stops)).toBe(1);
    expect(LIGHTBOX_ZOOM_PILL_HIDE_MS).toBe(2000);
    expect(formatZoomPercent(1)).toBe("100%");
    expect(formatZoomPercent(1.444)).toBe("144%");
  });
});
