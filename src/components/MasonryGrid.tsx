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
import type { GalleryListItem } from "@/lib/types";

interface Props {
  items: GalleryListItem[];
  priorityCount?: number;
  itemAction?: GalleryCardAction;
}

const MIN_COVER_RATIO = 0.52;
const MAX_COVER_RATIO = 1.85;
const FALLBACK_COVER_RATIO = 0.75;
const ROW_UNIT_PX = 8;

function getColumnCount(width: number): number {
  if (width >= 1360) return 5;
  if (width >= 1024) return 4;
  if (width >= 640) return 3;
  return 2;
}

function readGridMetrics(el: HTMLDivElement): {
  cols: number;
  colWidth: number;
} {
  const style = getComputedStyle(el);
  const tracks = style.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
  const cols =
    tracks.length >= 2
      ? tracks.length
      : getColumnCount(el.clientWidth || window.innerWidth);
  const gap = Number.parseFloat(style.columnGap) || 12;
  const colWidth =
    el.clientWidth > 0 ? Math.max(0, (el.clientWidth - gap * (cols - 1)) / cols) : 0;
  return { cols, colWidth };
}

function clampRatio(raw: number): number {
  return Math.min(MAX_COVER_RATIO, Math.max(MIN_COVER_RATIO, raw));
}

function hasExplicitSize(item: GalleryListItem): boolean {
  const w = item.cover?.width;
  const h = item.cover?.height;
  return typeof w === "number" && typeof h === "number" && w > 0 && h > 0;
}

function getNormalizedRatio(
  item: GalleryListItem,
  measuredRatios: Record<number, number>
): number {
  if (hasExplicitSize(item)) {
    return clampRatio(item.cover!.width! / item.cover!.height!);
  }
  const measured = measuredRatios[item.id];
  if (typeof measured === "number" && Number.isFinite(measured) && measured > 0) {
    return clampRatio(measured);
  }
  return FALLBACK_COVER_RATIO;
}

/**
 * Shortest-column responsive masonry grid (2 / 3 / 4 / 5 columns) using a
 * single flat CSS Grid parent so SSR renders exact breakpoint column counts and
 * decode-time ratio refinements never move cards across DOM parents or remount.
 */
export default function MasonryGrid({
  items,
  priorityCount = 8,
  itemAction,
}: Props) {
  const { authenticated } = useAuth();
  const { hydrateIds } = useInteractions();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [metrics, setMetrics] = useState<{ cols: number; colWidth: number } | null>(
    null
  );
  const [measuredRatios, setMeasuredRatios] = useState<Record<number, number>>(
    {}
  );
  const [measuredHeights, setMeasuredHeights] = useState<Record<number, number>>(
    {}
  );
  const lockedColsRef = useRef<Map<number, number>>(new Map());
  const prevColsRef = useRef<number | null>(null);
  const itemObserverRef = useRef<ResizeObserver | null>(null);
  const observedElsRef = useRef<Set<HTMLElement>>(new Set());
  const pendingHeightsRef = useRef<Map<number, number>>(new Map());
  const flushRafRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const next = readGridMetrics(el);
      setMetrics((prev) => {
        if (
          prev &&
          prev.cols === next.cols &&
          Math.abs(prev.colWidth - next.colWidth) < 1
        ) {
          return prev;
        }
        if (
          prev &&
          (prev.cols !== next.cols || Math.abs(prev.colWidth - next.colWidth) >= 2)
        ) {
          setMeasuredHeights({});
        }
        return next;
      });
    };

    update();
    window.addEventListener("resize", update);
    if (typeof ResizeObserver === "undefined") {
      return () => window.removeEventListener("resize", update);
    }

    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      window.removeEventListener("resize", update);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!authenticated || items.length === 0) return;
    void hydrateIds(items.map((item) => item.id));
  }, [authenticated, items, hydrateIds]);

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;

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
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const rawId = target.dataset.masonryItem;
        if (!rawId) continue;
        const id = Number.parseInt(rawId, 10);
        if (!Number.isFinite(id)) continue;
        const height = Math.round(target.getBoundingClientRect().height);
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
  }, []);

  useLayoutEffect(() => {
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
  }, [items, metrics?.cols]);

  const handleRatioDetected = useCallback((id: number, ratio: number) => {
    const clamped = clampRatio(ratio);
    setMeasuredRatios((prev) => {
      const existing = prev[id];
      if (existing !== undefined && Math.abs(existing - clamped) < 0.01) {
        return prev;
      }
      return { ...prev, [id]: clamped };
    });
  }, []);

  const masonryReady = Boolean(metrics && metrics.colWidth > 0);

  const placements = useMemo(() => {
    if (!metrics || metrics.colWidth <= 0) {
      return items.map((item, index) => ({
        item,
        index,
        ratio: getNormalizedRatio(item, measuredRatios),
        col: 0,
        span: 1,
      }));
    }

    const { cols, colWidth } = metrics;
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
        col = 0;
        for (let c = 1; c < cols; c++) {
          if (colHeights[c] < colHeights[col]) col = c;
        }
        lockedColsRef.current.set(item.id, col);
      }

      colHeights[col] += span;
      return { item, index, ratio, col, span };
    });
  }, [items, metrics, measuredRatios, measuredHeights]);

  return (
    <div
      ref={containerRef}
      style={masonryReady ? { gridAutoRows: `${ROW_UNIT_PX}px` } : undefined}
      className="grid grid-cols-2 items-start gap-x-2.5 sm:grid-cols-3 sm:gap-x-3.5 lg:grid-cols-4 lg:gap-x-4 min-[1360px]:grid-cols-5"
    >
      {placements.map(({ item, index, ratio, col, span }) => (
        <div
          key={item.id}
          style={
            masonryReady
              ? { gridColumn: col + 1, gridRowEnd: `span ${span}` }
              : undefined
          }
          className="min-w-0"
        >
          <div data-masonry-item={item.id} className="min-w-0 pb-3.5 sm:pb-5">
            <GalleryCard
              gallery={item}
              priority={index < priorityCount}
              ratioOverride={ratio}
              onRatioDetected={
                hasExplicitSize(item) ? undefined : handleRatioDetected
              }
              itemAction={itemAction}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
