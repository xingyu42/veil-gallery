import { describe, expect, it, vi } from "vitest";
import {
  GALLERY_READING_MODE_STORAGE_KEY,
  nativeImageAspectRatio,
  normalizeGalleryReadingMode,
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
});
