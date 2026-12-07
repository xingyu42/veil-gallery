"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAuth } from "./AuthProvider";
import GalleryCard, { type GalleryCardAction } from "./GalleryCard";
import { useInteractions } from "./InteractionsProvider";
import {
  FALLBACK_COVER_RATIO,
  clampCoverRatio,
  getExplicitCoverRatio,
} from "@/lib/cover-ratio";
import type { GalleryListItem } from "@/lib/types";

export type MasonryGridDensity = "default" | "compact";

interface Props {
  items: GalleryListItem[];
  priorityCount?: number;
  itemAction?: GalleryCardAction;
  density?: MasonryGridDensity;
  showRank?: boolean;
}

export interface GridViewportEnv {
  matchMedia?: ((query: string) => { matches: boolean }) | null;
  innerWidth?: number | null;
  clientWidth?: number | null;
  density?: MasonryGridDensity;
}

export interface GridMetrics {
  cols: number;
  colWidth: number;
}

export interface GridMetricsReadOptions extends GridViewportEnv {
  getComputedStyle?:
    | ((el: Element) => Pick<CSSStyleDeclaration, "columnGap">)
    | null;
}

const ROW_UNIT_PX = 8;
/** Columns within 24px (3 row units) of the shortest column are treated as tied, preferring left-to-right flow. */
const COL_BALANCE_TOLERANCE_ROWS = 3;

const BREAKPOINT_QUERIES_BY_DENSITY: Record<
  MasonryGridDensity,
  ReadonlyArray<{ query: string; minWidth: number; cols: number }>
> = {
  default: [
    { query: "(min-width: 1360px)", minWidth: 1360, cols: 5 },
    { query: "(min-width: 1024px)", minWidth: 1024, cols: 4 },
    { query: "(min-width: 640px)", minWidth: 640, cols: 3 },
  ],
  compact: [
    { query: "(min-width: 1360px)", minWidth: 1360, cols: 6 },
    { query: "(min-width: 1024px)", minWidth: 1024, cols: 5 },
    { query: "(min-width: 768px)", minWidth: 768, cols: 4 },
    { query: "(min-width: 640px)", minWidth: 640, cols: 3 },
  ],
};

export const MASONRY_GRID_CLASS_BY_DENSITY: Record<MasonryGridDensity, string> = {
  default:
    "grid auto-cols-[minmax(0,1fr)] grid-cols-2 items-start gap-x-2.5 sm:grid-cols-3 sm:gap-x-3.5 lg:grid-cols-4 lg:gap-x-4 min-[1360px]:grid-cols-5!",
  compact:
    "grid auto-cols-[minmax(0,1fr)] grid-cols-2 items-start gap-x-2 sm:grid-cols-3 sm:gap-x-3 md:grid-cols-4 lg:grid-cols-5 lg:gap-x-3.5 min-[1360px]:grid-cols-6!",
};

const ITEM_PADDING_CLASS_BY_DENSITY: Record<MasonryGridDensity, string> = {
  default: "min-w-0 pb-3.5 sm:pb-5",
  compact: "min-w-0 pb-3 sm:pb-4",
};

function getColumnCountFromWidth(
  width: number,
  density: MasonryGridDensity = "default"
): number {
  const breakpointQueries = BREAKPOINT_QUERIES_BY_DENSITY[density];
  for (const bp of breakpointQueries) {
    if (width >= bp.minWidth) return bp.cols;
  }
  return 2;
}

/**
 * Resolves explicit column count matching Tailwind's `@media (min-width: ...)`
 * rules for the selected density (`default`: 2/3/4/5 cols; `compact`: 2/3/4/5/6
 * cols). Never derives column count from computed CSS grid track lists, which
 * include implicit tracks created by stale `gridColumn` placements while
 * shrinking the viewport.
 */
export function resolveGridColumns(env?: GridViewportEnv): number {
  const density: MasonryGridDensity = env?.density ?? "default";
  const breakpointQueries = BREAKPOINT_QUERIES_BY_DENSITY[density];
  const hasExplicitMatchMedia = env !== undefined && "matchMedia" in env;
  const matchMediaFn = hasExplicitMatchMedia
    ? env.matchMedia
    : typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : null;

  if (typeof matchMediaFn === "function") {
    try {
      let validMediaResult = true;
      for (const bp of breakpointQueries) {
        const result = matchMediaFn(bp.query);
        if (!result || typeof result.matches !== "boolean") {
          validMediaResult = false;
          break;
        }
        if (result.matches) {
          return bp.cols;
        }
      }
      if (validMediaResult) {
        return 2;
      }
    } catch {}
  }

  const rawInnerWidth =
    env !== undefined && "innerWidth" in env
      ? env.innerWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : null;
  const rawClientWidth = env?.clientWidth ?? null;

  const width =
    typeof rawInnerWidth === "number" &&
    Number.isFinite(rawInnerWidth) &&
    rawInnerWidth > 0
      ? rawInnerWidth
      : typeof rawClientWidth === "number" &&
          Number.isFinite(rawClientWidth) &&
          rawClientWidth > 0
        ? rawClientWidth
        : 0;

  return getColumnCountFromWidth(width, density);
}

export function readGridMetrics(
  el: Pick<HTMLDivElement, "clientWidth">,
  options?: GridMetricsReadOptions
): GridMetrics {
  const cols = resolveGridColumns({
    ...(options && "matchMedia" in options
      ? { matchMedia: options.matchMedia }
      : {}),
    ...(options && "innerWidth" in options
      ? { innerWidth: options.innerWidth }
      : {}),
    ...(options && "density" in options ? { density: options.density } : {}),
    clientWidth: el.clientWidth,
  });

  const getStyle =
    options && "getComputedStyle" in options
      ? options.getComputedStyle
      : typeof getComputedStyle === "function"
        ? (node: Element) => getComputedStyle(node)
        : null;

  let gap = 12;
  if (typeof getStyle === "function") {
    const style = getStyle(el as Element);
    const parsedGap = Number.parseFloat(style?.columnGap ?? "");
    if (Number.isFinite(parsedGap) && parsedGap >= 0) {
      gap = parsedGap;
    }
  }

  const colWidth =
    el.clientWidth > 0
      ? Math.max(0, (el.clientWidth - gap * (cols - 1)) / cols)
      : 0;
  return { cols, colWidth };
}

function getNormalizedRatio(
  item: GalleryListItem,
  measuredRatios: Record<number, number>
): number {
  const explicit = getExplicitCoverRatio(item);
  if (explicit !== null) {
    return explicit;
  }
  const measured = measuredRatios[item.id];
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return clampCoverRatio(measured);
  }
  return FALLBACK_COVER_RATIO;
}

/**
 * Shortest-column responsive masonry grid (`default`: 2 / 3 / 4 / 5 columns;
 * `compact`: 2 / 3 / 4 / 5 / 6 columns) using a single flat CSS Grid parent so
 * SSR renders exact breakpoint column counts and decode-time ratio refinements
 * never move cards across DOM parents or remount.
 */
export default function MasonryGrid({
  items,
  priorityCount = 8,
  itemAction,
  density = "default",
  showRank = false,
}: Props) {
  const { authenticated } = useAuth();
  const { hydrateIds } = useInteractions();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [metrics, setMetrics] = useState<GridMetrics | null>(null);
  const [measuredRatios, setMeasuredRatios] = useState<Record<number, number>>(
    {}
  );
  const [measuredHeights, setMeasuredHeights] = useState<Record<number, number>>(
    {}
  );
  const metricsRef = useRef<GridMetrics | null>(null);
  const lockedColsRef = useRef<Map<number, number>>(new Map());
  const prevColsRef = useRef<number | null>(null);
  const itemObserverRef = useRef<ResizeObserver | null>(null);
  const observedElsRef = useRef<Set<HTMLElement>>(new Set());
  const pendingHeightsRef = useRef<Map<number, number>>(new Map());
  const flushRafRef = useRef<number | null>(null);

  const clearPendingHeights = useCallback(() => {
    pendingHeightsRef.current.clear();
    if (flushRafRef.current !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(flushRafRef.current);
      flushRafRef.current = null;
    }
  }, []);

  const isRankedGrid = showRank;

  useLayoutEffect(() => {
    if (isRankedGrid) return;
    const el = containerRef.current;
    if (!el) return;

    const breakpointQueries = BREAKPOINT_QUERIES_BY_DENSITY[density];

    const update = () => {
      const next = readGridMetrics(el, { density });
      const prev = metricsRef.current;
      if (
        prev &&
        prev.cols === next.cols &&
        Math.abs(prev.colWidth - next.colWidth) < 1
      ) {
        return;
      }

      const shouldResetHeights =
        prev !== null &&
        (prev.cols !== next.cols || Math.abs(prev.colWidth - next.colWidth) >= 2);

      metricsRef.current = next;
      if (shouldResetHeights) {
        clearPendingHeights();
        setMeasuredHeights((prevHeights) =>
          Object.keys(prevHeights).length === 0 ? prevHeights : {}
        );
      }
      setMetrics((prevState) =>
        prevState &&
        prevState.cols === next.cols &&
        Math.abs(prevState.colWidth - next.colWidth) < 1
          ? prevState
          : next
      );
    };

    update();
    window.addEventListener("resize", update);

    const mqls: MediaQueryList[] = [];
    if (typeof window.matchMedia === "function") {
      for (const bp of breakpointQueries) {
        const mql = window.matchMedia(bp.query);
        if (mql && typeof mql.addEventListener === "function") {
          mql.addEventListener("change", update);
          mqls.push(mql);
        }
      }
    }

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(el);

    return () => {
      metricsRef.current = null;
      window.removeEventListener("resize", update);
      for (const mql of mqls) {
        mql.removeEventListener?.("change", update);
      }
      observer?.disconnect();
    };
  }, [clearPendingHeights, density, isRankedGrid]);

  useEffect(() => {
    if (!authenticated || items.length === 0) return;
    void hydrateIds(items.map((item) => item.id));
  }, [authenticated, items, hydrateIds]);

  useLayoutEffect(() => {
    if (isRankedGrid || typeof ResizeObserver === "undefined") return;

    const flush = () => {
      flushRafRef.current = null;
      if (pendingHeightsRef.current.size === 0) return;
      const batch = new Map(pendingHeightsRef.current);
      pendingHeightsRef.current.clear();
      setMeasuredHeights((prev) => {
        let changed = false;
        const next = { ...prev };
        batch.forEach((h, id) => {
          const existing = next[id];
          if (existing === undefined || Math.abs(existing - h) >= 1) {
            next[id] = h;
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    };

    const observer = new ResizeObserver((entries) => {
      const currentColWidth = metricsRef.current?.colWidth ?? 0;
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const rawId = target.dataset.masonryItem;
        if (!rawId) continue;
        const id = Number.parseInt(rawId, 10);
        if (!Number.isFinite(id)) continue;
        const rect = target.getBoundingClientRect();
        if (
          rect.width > 0 &&
          currentColWidth > 0 &&
          Math.abs(rect.width - currentColWidth) > 8
        ) {
          continue;
        }
        const height = Math.round(rect.height);
        if (height > 0) {
          pendingHeightsRef.current.set(id, height);
        }
      }
      if (pendingHeightsRef.current.size > 0 && flushRafRef.current === null) {
        flushRafRef.current = window.requestAnimationFrame(flush);
      }
    });

    itemObserverRef.current = observer;
    const observed = observedElsRef.current;
    const pending = pendingHeightsRef.current;

    return () => {
      if (flushRafRef.current !== null) {
        window.cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
      pending.clear();
      observed.clear();
      observer.disconnect();
      itemObserverRef.current = null;
    };
  }, [isRankedGrid]);

  useLayoutEffect(() => {
    if (isRankedGrid) return;
    const container = containerRef.current;
    const observer = itemObserverRef.current;
    if (!container || !observer) return;

    const observed = observedElsRef.current;
    for (const el of Array.from(observed)) {
      if (!el.isConnected) {
        observer.unobserve(el);
        observed.delete(el);
      }
    }

    const itemNodes = container.querySelectorAll<HTMLElement>("[data-masonry-item]");
    itemNodes.forEach((node) => {
      if (!observed.has(node)) {
        observed.add(node);
        observer.observe(node);
      }
    });
  }, [isRankedGrid, items, metrics?.cols]);

  const handleRatioDetected = useCallback((id: number, ratio: number) => {
    const clamped = clampCoverRatio(ratio);
    setMeasuredRatios((prev) => {
      const existing = prev[id];
      if (existing !== undefined && Math.abs(existing - clamped) < 0.01) {
        return prev;
      }
      return { ...prev, [id]: clamped };
    });
  }, []);

  const masonryReady = !isRankedGrid && Boolean(metrics && metrics.colWidth > 0);
  const activeCols = metrics ? Math.max(1, Math.floor(metrics.cols)) : 2;

  const placements = useMemo(() => {
    if (isRankedGrid || !metrics || metrics.colWidth <= 0) {
      return items.map((item, index) => ({
        item,
        index,
        ratio: isRankedGrid
          ? FALLBACK_COVER_RATIO
          : getNormalizedRatio(item, measuredRatios),
        col: 0,
        rowStart: 1,
        span: 1,
      }));
    }

    const cols = Math.max(1, Math.floor(metrics.cols));
    const { colWidth } = metrics;
    if (prevColsRef.current !== cols) {
      lockedColsRef.current.clear();
      prevColsRef.current = cols;
    }
    const currentIds = new Set(items.map((item) => item.id));
    for (const id of lockedColsRef.current.keys()) {
      if (!currentIds.has(id)) {
        lockedColsRef.current.delete(id);
      }
    }

    const colHeights = new Array<number>(cols).fill(0);
    const estimatedChromePx = cols <= 2 ? 54 : 44;

    return items.map((item, index) => {
      const ratio = getNormalizedRatio(item, measuredRatios);
      const measuredH = measuredHeights[item.id];
      const heightPx =
        typeof measuredH === "number" && measuredH > 0
          ? measuredH
          : colWidth / ratio + estimatedChromePx;
      const span = Math.max(1, Math.ceil(heightPx / ROW_UNIT_PX));

      const locked = lockedColsRef.current.get(item.id);
      let col: number;
      if (locked !== undefined && locked >= 0 && locked < cols) {
        col = locked;
      } else {
        let minHeight = colHeights[0]!;
        for (let c = 1; c < cols; c++) {
          if (colHeights[c]! < minHeight) minHeight = colHeights[c]!;
        }
        col = 0;
        for (let c = 0; c < cols; c++) {
          if (colHeights[c]! <= minHeight + COL_BALANCE_TOLERANCE_ROWS) {
            col = c;
            break;
          }
        }
        lockedColsRef.current.set(item.id, col);
      }

      const safeCol = Math.min(Math.max(0, col), cols - 1);
      const rowStart = colHeights[safeCol]! + 1;
      colHeights[safeCol] += span;
      return { item, index, ratio, col: safeCol, rowStart, span };
    });
  }, [isRankedGrid, items, metrics, measuredRatios, measuredHeights]);

  if (isRankedGrid) {
    return (
      <div
        ref={containerRef}
        className={`${MASONRY_GRID_CLASS_BY_DENSITY[density]} gap-y-3.5 sm:gap-y-5`}
      >
        {items.map((item, index) => (
          <div key={item.id} className="min-w-0">
            <GalleryCard
              gallery={item}
              priority={index < priorityCount}
              fixedRatio={FALLBACK_COVER_RATIO}
              itemAction={itemAction}
              rank={index + 1}
            />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      style={
        masonryReady
          ? {
              gridAutoRows: `${ROW_UNIT_PX}px`,
              gridAutoColumns: "minmax(0, 1fr)",
            }
          : undefined
      }
      className={MASONRY_GRID_CLASS_BY_DENSITY[density]}
    >
      {placements.map(({ item, index, ratio, col, rowStart, span }) => {
        const safeCol = Math.min(Math.max(0, col), activeCols - 1);
        return (
          <div
            key={item.id}
            style={
              masonryReady
                ? {
                    gridColumn: safeCol + 1,
                    gridRowStart: rowStart,
                    gridRowEnd: `span ${span}`,
                  }
                : undefined
            }
            className="min-w-0"
          >
            <div
              data-masonry-item={item.id}
              className={ITEM_PADDING_CLASS_BY_DENSITY[density]}
            >
              <GalleryCard
                gallery={item}
                priority={index < priorityCount}
                ratioOverride={ratio}
                onRatioDetected={
                  getExplicitCoverRatio(item) !== null
                    ? undefined
                    : handleRatioDetected
                }
                itemAction={itemAction}
                rank={showRank ? index + 1 : undefined}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
