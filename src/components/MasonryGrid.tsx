"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import GalleryCard from "./GalleryCard";
import type { GalleryListItem } from "@/lib/types";

interface Props {
  items: GalleryListItem[];
  priorityCount?: number;
}

const MIN_COVER_RATIO = 0.52;
const MAX_COVER_RATIO = 1.85;
const FALLBACK_COVER_RATIO = 0.75;
const CAPTION_ALLOWANCE = 0.14;

function getColumnCount(width: number): number {
  if (width >= 1360) return 5;
  if (width >= 1024) return 4;
  if (width >= 640) return 3;
  return 2;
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
 * Shortest-column responsive masonry grid (2 / 3 / 4 / 5 columns).
 * Uses explicit cover dimensions when present, and refines from decoded
 * naturalWidth/naturalHeight when cover dimensions are missing.
 */
export default function MasonryGrid({ items, priorityCount = 8 }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [cols, setCols] = useState(4);
  const [measuredRatios, setMeasuredRatios] = useState<Record<number, number>>(
    {}
  );

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const update = () => {
      const next = getColumnCount(el.clientWidth || window.innerWidth);
      setCols((prev) => (prev === next ? prev : next));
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

  const columns = useMemo(() => {
    const colBuckets: Array<{
      item: GalleryListItem;
      index: number;
      ratio: number;
    }[]> = Array.from({ length: cols }, () => []);
    const heights = new Array<number>(cols).fill(0);

    items.forEach((item, index) => {
      let shortest = 0;
      for (let c = 1; c < cols; c++) {
        if (heights[c] < heights[shortest]) shortest = c;
      }
      const ratio = getNormalizedRatio(item, measuredRatios);
      colBuckets[shortest].push({ item, index, ratio });
      heights[shortest] += 1 / ratio + CAPTION_ALLOWANCE;
    });

    return colBuckets;
  }, [items, cols, measuredRatios]);

  return (
    <div
      ref={containerRef}
      className="flex w-full items-start gap-2.5 sm:gap-3.5 lg:gap-4"
    >
      {columns.map((colItems, colIdx) => (
        <div
          key={colIdx}
          className="flex min-w-0 flex-1 flex-col gap-3.5 sm:gap-5"
        >
          {colItems.map(({ item, index, ratio }) => (
            <GalleryCard
              key={item.id}
              gallery={item}
              priority={index < priorityCount}
              ratioOverride={ratio}
              onRatioDetected={
                hasExplicitSize(item) ? undefined : handleRatioDetected
              }
            />
          ))}
        </div>
      ))}
    </div>
  );
}
