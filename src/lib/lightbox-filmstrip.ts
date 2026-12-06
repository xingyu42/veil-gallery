export const FILMSTRIP_VIRTUAL_OVERSCAN = 8;
export const FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX = 860;

export interface FilmstripOffsets {
  starts: number[];
  totalWidth: number;
}

export interface FilmstripVirtualRange {
  startIndex: number;
  endIndex: number;
  leftSpacerPx: number;
  rightSpacerPx: number;
}

export function computeFilmstripOffsets(
  widths: readonly number[],
  gapPx: number
): FilmstripOffsets {
  const starts: number[] = [];
  let cursor = 0;
  for (let i = 0; i < widths.length; i += 1) {
    starts.push(cursor);
    cursor += widths[i]! + (i < widths.length - 1 ? gapPx : 0);
  }
  return { starts, totalWidth: cursor };
}

export function computeFilmstripScrollLeftForIndex({
  starts,
  widths,
  totalWidth,
  index,
  viewportWidth,
}: {
  starts: readonly number[];
  widths: readonly number[];
  totalWidth: number;
  index: number;
  viewportWidth: number;
}): number {
  const n = starts.length;
  if (n === 0 || !(viewportWidth > 0)) return 0;
  const clampedIdx = Math.max(0, Math.min(n - 1, index));
  const targetCenter = starts[clampedIdx]! + widths[clampedIdx]! / 2;
  const maxScrollLeft = Math.max(0, totalWidth - viewportWidth);
  return Math.max(0, Math.min(maxScrollLeft, targetCenter - viewportWidth / 2));
}

function findFirstVisibleIndex(
  starts: readonly number[],
  widths: readonly number[],
  viewLeft: number
): number {
  const n = starts.length;
  let lo = 0;
  let hi = n - 1;
  let result = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! + widths[mid]! >= viewLeft) {
      result = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return result;
}

function findLastVisibleIndex(
  starts: readonly number[],
  viewRight: number
): number {
  const n = starts.length;
  let lo = 0;
  let hi = n - 1;
  let result = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! <= viewRight) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

/**
 * Computes the mounted thumbnail index range around the current scroll viewport
 * using O(log N) binary search over precomputed monotonic offsets.
 */
export function computeFilmstripVirtualRange({
  starts,
  widths,
  totalWidth,
  scrollLeft,
  viewportWidth,
  overscan = FILMSTRIP_VIRTUAL_OVERSCAN,
}: {
  starts: readonly number[];
  widths: readonly number[];
  totalWidth: number;
  scrollLeft: number;
  viewportWidth: number;
  overscan?: number;
}): FilmstripVirtualRange {
  const n = starts.length;
  if (n === 0) {
    return {
      startIndex: 0,
      endIndex: -1,
      leftSpacerPx: 0,
      rightSpacerPx: 0,
    };
  }

  const safeScrollLeft = Number.isFinite(scrollLeft) ? Math.max(0, scrollLeft) : 0;
  const safeViewportWidth =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX;
  const viewLeft = safeScrollLeft;
  const viewRight = safeScrollLeft + safeViewportWidth;

  const firstVisible = findFirstVisibleIndex(starts, widths, viewLeft);
  const lastVisible = Math.max(
    firstVisible,
    findLastVisibleIndex(starts, viewRight)
  );

  const safeOverscan = Math.max(0, Math.floor(overscan));
  const startIndex = Math.max(0, firstVisible - safeOverscan);
  const endIndex = Math.min(n - 1, lastVisible + safeOverscan);

  const leftSpacerPx = starts[startIndex]!;
  const mountedEndPx = starts[endIndex]! + widths[endIndex]!;
  const rightSpacerPx = Math.max(0, totalWidth - mountedEndPx);

  return {
    startIndex,
    endIndex,
    leftSpacerPx,
    rightSpacerPx,
  };
}
