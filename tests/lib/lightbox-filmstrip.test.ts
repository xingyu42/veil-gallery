import { describe, expect, it } from "vitest";
import {
  FILMSTRIP_VIRTUAL_OVERSCAN,
  computeFilmstripOffsets,
  computeFilmstripScrollLeftForIndex,
  computeFilmstripVirtualRange,
} from "@/lib/lightbox-filmstrip";

describe("lightbox virtualized filmstrip windowing", () => {
  const GAP = 8;

  it("computes monotonic offsets and exact total width", () => {
    const widths = [36, 48, 32, 60];
    const { starts, totalWidth } = computeFilmstripOffsets(widths, GAP);
    expect(starts).toEqual([0, 44, 100, 140]);
    expect(totalWidth).toBe(200);

    expect(computeFilmstripOffsets([], GAP)).toEqual({
      starts: [],
      totalWidth: 0,
    });
  });

  it("mounts only viewport items plus +/-8 overscan buffer on 200-image galleries", () => {
    // 200 portrait thumbs: width 36px, gap 8px -> 44px pitch -> totalWidth = 8792px
    const widths = Array.from({ length: 200 }, () => 36);
    const { starts, totalWidth } = computeFilmstripOffsets(widths, GAP);

    // At scrollLeft = 0 with 440px viewport (~10 visible thumbs: indices 0..10)
    const startRange = computeFilmstripVirtualRange({
      starts,
      widths,
      totalWidth,
      scrollLeft: 0,
      viewportWidth: 440,
    });
    expect(FILMSTRIP_VIRTUAL_OVERSCAN).toBe(8);
    expect(startRange.startIndex).toBe(0);
    expect(startRange.endIndex).toBe(18);
    expect(startRange.leftSpacerPx).toBe(0);
    expect(
      startRange.leftSpacerPx +
        (starts[startRange.endIndex]! + widths[startRange.endIndex]! - starts[startRange.startIndex]!) +
        startRange.rightSpacerPx
    ).toBe(totalWidth);

    // Scrolled into the middle (item 100 centered in 440px viewport)
    const midScroll = computeFilmstripScrollLeftForIndex({
      starts,
      widths,
      totalWidth,
      index: 100,
      viewportWidth: 440,
    });
    const midRange = computeFilmstripVirtualRange({
      starts,
      widths,
      totalWidth,
      scrollLeft: midScroll,
      viewportWidth: 440,
    });
    // Mounted count should be ~10 visible + 16 overscan = ~27, far below 200
    const mountedCount = midRange.endIndex - midRange.startIndex + 1;
    expect(mountedCount).toBeGreaterThanOrEqual(24);
    expect(mountedCount).toBeLessThanOrEqual(32);
    expect(midRange.startIndex).toBeLessThan(100);
    expect(midRange.endIndex).toBeGreaterThan(100);
    expect(midRange.leftSpacerPx).toBe(starts[midRange.startIndex]);
    expect(
      midRange.leftSpacerPx +
        (starts[midRange.endIndex]! + widths[midRange.endIndex]! - starts[midRange.startIndex]!) +
        midRange.rightSpacerPx
    ).toBe(totalWidth);

    // Scrolled all the way to the end
    const endRange = computeFilmstripVirtualRange({
      starts,
      widths,
      totalWidth,
      scrollLeft: totalWidth - 440,
      viewportWidth: 440,
    });
    expect(endRange.endIndex).toBe(199);
    expect(endRange.rightSpacerPx).toBe(0);
    expect(endRange.startIndex).toBeGreaterThan(170);
  });

  it("handles mixed aspect-ratio widths accurately without drifting spacer sum", () => {
    const widths = Array.from({ length: 120 }, (_, idx) =>
      idx % 3 === 0 ? 72 : idx % 2 === 0 ? 48 : 32
    );
    const { starts, totalWidth } = computeFilmstripOffsets(widths, GAP);

    const range = computeFilmstripVirtualRange({
      starts,
      widths,
      totalWidth,
      scrollLeft: 2400,
      viewportWidth: 600,
    });

    expect(range.startIndex).toBeGreaterThan(0);
    expect(range.endIndex).toBeLessThan(119);
    const mountedSpan =
      starts[range.endIndex]! + widths[range.endIndex]! - starts[range.startIndex]!;
    expect(range.leftSpacerPx + mountedSpan + range.rightSpacerPx).toBe(totalWidth);
  });

  it("handles small galleries and empty inputs cleanly", () => {
    const empty = computeFilmstripVirtualRange({
      starts: [],
      widths: [],
      totalWidth: 0,
      scrollLeft: 0,
      viewportWidth: 600,
    });
    expect(empty).toEqual({
      startIndex: 0,
      endIndex: -1,
      leftSpacerPx: 0,
      rightSpacerPx: 0,
    });

    const widths = [36, 36, 36];
    const { starts, totalWidth } = computeFilmstripOffsets(widths, GAP);
    const small = computeFilmstripVirtualRange({
      starts,
      widths,
      totalWidth,
      scrollLeft: 0,
      viewportWidth: 600,
    });
    expect(small).toEqual({
      startIndex: 0,
      endIndex: 2,
      leftSpacerPx: 0,
      rightSpacerPx: 0,
    });
  });

  it("clamps scrollLeft for out-of-range indices and short strips", () => {
    const widths = Array.from({ length: 50 }, () => 36);
    const { starts, totalWidth } = computeFilmstripOffsets(widths, GAP);

    expect(
      computeFilmstripScrollLeftForIndex({
        starts,
        widths,
        totalWidth,
        index: 0,
        viewportWidth: 440,
      })
    ).toBe(0);

    expect(
      computeFilmstripScrollLeftForIndex({
        starts,
        widths,
        totalWidth,
        index: 49,
        viewportWidth: 440,
      })
    ).toBe(totalWidth - 440);
  });
});
