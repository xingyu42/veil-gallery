import { describe, expect, it, vi } from "vitest";
import {
  GALLERY_READING_MODE_STORAGE_KEY,
  computeScrubberTargetIndex,
  computeStreamScrollRatio,
  hasScrolledPastFirstScreen,
  nativeImageAspectRatio,
  normalizeGalleryReadingMode,
  pickPrimaryVisibleFrameIndex,
  readGalleryReadingMode,
  writeGalleryReadingMode,
} from "@/lib/gallery-reading-mode";

describe("gallery-reading-mode", () => {
  it("normalizes unknown values safely to collage and preserves single", () => {
    expect(normalizeGalleryReadingMode("single")).toBe("single");
    expect(normalizeGalleryReadingMode("collage")).toBe("collage");
    expect(normalizeGalleryReadingMode(null)).toBe("collage");
    expect(normalizeGalleryReadingMode(undefined)).toBe("collage");
    expect(normalizeGalleryReadingMode("grid")).toBe("collage");
    expect(normalizeGalleryReadingMode(123)).toBe("collage");
  });

  it("reads and writes localStorage safely across SSR, valid storage, and throwing storage", () => {
    expect(readGalleryReadingMode(null)).toBe("collage");

    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(readGalleryReadingMode(fakeStorage)).toBe("collage");
    writeGalleryReadingMode("single", fakeStorage);
    expect(store.get(GALLERY_READING_MODE_STORAGE_KEY)).toBe("single");
    expect(readGalleryReadingMode(fakeStorage)).toBe("single");

    writeGalleryReadingMode("collage", fakeStorage);
    expect(readGalleryReadingMode(fakeStorage)).toBe("collage");

    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error("SecurityError");
      }),
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
    };
    expect(readGalleryReadingMode(throwingStorage)).toBe("collage");
    expect(() =>
      writeGalleryReadingMode("single", throwingStorage)
    ).not.toThrow();
  });

  it("computes uncropped native aspect ratios and falls back to 3/4 when dimensions are missing", () => {
    expect(nativeImageAspectRatio(1200, 1800)).toBeCloseTo(2 / 3, 6);
    expect(nativeImageAspectRatio(2400, 1200)).toBeCloseTo(2, 6);
    // Tall webtoon/long strip preserves true aspect ratio without collage clamping
    expect(nativeImageAspectRatio(1000, 3200)).toBeCloseTo(1000 / 3200, 6);
    // Wide panorama preserves true aspect ratio
    expect(nativeImageAspectRatio(4000, 1000)).toBeCloseTo(4, 6);
    // Missing or invalid dimensions fall back to 3/4
    expect(nativeImageAspectRatio(null, 1200)).toBeCloseTo(3 / 4, 6);
    expect(nativeImageAspectRatio(1200, 0)).toBeCloseTo(3 / 4, 6);
    expect(nativeImageAspectRatio(-400, 600)).toBeCloseTo(3 / 4, 6);
    expect(nativeImageAspectRatio(undefined, undefined)).toBeCloseTo(3 / 4, 6);
  });

  it("detects when the page has scrolled past the first screen across mobile and desktop viewports", () => {
    // At top of page: false
    expect(hasScrolledPastFirstScreen(0, 900)).toBe(false);
    expect(hasScrolledPastFirstScreen(200, 900)).toBe(false);
    // Desktop 900px viewport: threshold = 540px
    expect(hasScrolledPastFirstScreen(539, 900)).toBe(false);
    expect(hasScrolledPastFirstScreen(540, 900)).toBe(true);
    expect(hasScrolledPastFirstScreen(600, 900)).toBe(true);
    // Large 1200px viewport: threshold capped at 560px
    expect(hasScrolledPastFirstScreen(559, 1200)).toBe(false);
    expect(hasScrolledPastFirstScreen(560, 1200)).toBe(true);
    // Mobile 700px viewport: threshold = 420px
    expect(hasScrolledPastFirstScreen(419, 700)).toBe(false);
    expect(hasScrolledPastFirstScreen(420, 700)).toBe(true);
    // Short landscape viewport: minimum floor 320px
    expect(hasScrolledPastFirstScreen(319, 400)).toBe(false);
    expect(hasScrolledPastFirstScreen(320, 400)).toBe(true);
  });

  it("picks the primary visible frame by central overlap height and breaks row ties in reading order", () => {
    // Empty observations preserve clamped previous index (avoids snapping back to 0 in gaps)
    expect(pickPrimaryVisibleFrameIndex([], 12, 40)).toBe(12);
    expect(pickPrimaryVisibleFrameIndex([], 50, 40)).toBe(39);
    expect(pickPrimaryVisibleFrameIndex([], 5, 0)).toBe(0);

    // Single-column transition: frame 17 covers more of the central band than frame 18
    expect(
      pickPrimaryVisibleFrameIndex(
        [
          { index: 17, overlapHeight: 120, intersectionRatio: 0.12 },
          { index: 18, overlapHeight: 60, intersectionRatio: 0.08 },
        ],
        16,
        40
      )
    ).toBe(17);

    // Once frame 18 dominates the central band, advances to 18
    expect(
      pickPrimaryVisibleFrameIndex(
        [
          { index: 17, overlapHeight: 50, intersectionRatio: 0.05 },
          { index: 18, overlapHeight: 130, intersectionRatio: 0.14 },
        ],
        17,
        40
      )
    ).toBe(18);

    // Collage row tie (subpixel overlap difference <= 1px): picks earliest frame in reading order
    expect(
      pickPrimaryVisibleFrameIndex(
        [
          { index: 11, overlapHeight: 179.6, intersectionRatio: 0.46 },
          { index: 9, overlapHeight: 180.0, intersectionRatio: 0.46 },
          { index: 10, overlapHeight: 180.2, intersectionRatio: 0.46 },
        ],
        4,
        40
      )
    ).toBe(9);

    // Falls back to intersectionRatio when overlapHeight is 0 on both entries
    expect(
      pickPrimaryVisibleFrameIndex(
        [
          { index: 2, overlapHeight: 0, intersectionRatio: 0.3 },
          { index: 3, overlapHeight: 0, intersectionRatio: 0.7 },
        ],
        0,
        40
      )
    ).toBe(3);

    // Ignores out-of-range indices
    expect(
      pickPrimaryVisibleFrameIndex(
        [{ index: 99, overlapHeight: 180, intersectionRatio: 1 }],
        7,
        40
      )
    ).toBe(7);
  });

  it("maps mobile edge-scrubber ratios to clamped frame indices and computes smooth stream progress", () => {
    expect(computeScrubberTargetIndex(0, 20)).toBe(0);
    expect(computeScrubberTargetIndex(0.5, 20)).toBe(10);
    expect(computeScrubberTargetIndex(1, 20)).toBe(19);
    expect(computeScrubberTargetIndex(-0.4, 20)).toBe(0);
    expect(computeScrubberTargetIndex(1.8, 20)).toBe(19);
    expect(computeScrubberTargetIndex(Number.NaN, 20)).toBe(0);
    expect(computeScrubberTargetIndex(0.5, 1)).toBe(0);
    expect(computeScrubberTargetIndex(0.5, 0)).toBe(0);

    expect(computeStreamScrollRatio(0, 800, 300, 4000)).toBe(0);
    expect(computeStreamScrollRatio(2100, 800, 300, 4000)).toBeGreaterThan(0.4);
    expect(computeStreamScrollRatio(2100, 800, 300, 4000)).toBeLessThan(0.6);
    expect(computeStreamScrollRatio(5000, 800, 300, 4000)).toBe(1);
    expect(computeStreamScrollRatio(100, 800, 0, 0)).toBe(0);
  });
});
