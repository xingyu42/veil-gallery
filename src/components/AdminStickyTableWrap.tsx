"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

export interface HorizontalScrollMetrics {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
}

/**
 * Determine whether a horizontal scroll container still has clipped columns to the right.
 * Uses a 1px tolerance to absorb fractional DPR rounding on scaled displays.
 */
export function hasHorizontalOverflowRight(
  metrics: HorizontalScrollMetrics
): boolean {
  if (
    !Number.isFinite(metrics.scrollWidth) ||
    !Number.isFinite(metrics.clientWidth) ||
    !Number.isFinite(metrics.scrollLeft)
  ) {
    return false;
  }
  return metrics.scrollWidth - metrics.clientWidth - metrics.scrollLeft > 1;
}

export interface AdminStickyTableWrapProps {
  children: ReactNode;
  surface?: "background" | "surface";
}

export default function AdminStickyTableWrap({
  children,
  surface = "background",
}: AdminStickyTableWrapProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const update = () => {
      const next = hasHorizontalOverflowRight({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        scrollLeft: el.scrollLeft,
      });
      setCanScrollRight((prev) => (prev === next ? prev : next));
    };

    update();
    el.addEventListener("scroll", update, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(update);
      resizeObserver.observe(el);
      const firstChild = el.firstElementChild;
      if (firstChild) {
        resizeObserver.observe(firstChild);
      }
    } else if (typeof window !== "undefined") {
      window.addEventListener("resize", update);
    }

    return () => {
      el.removeEventListener("scroll", update);
      if (resizeObserver) {
        resizeObserver.disconnect();
      } else if (typeof window !== "undefined") {
        window.removeEventListener("resize", update);
      }
    };
  }, []);

  return (
    <div
      ref={wrapRef}
      data-surface={surface}
      data-scroll-right={canScrollRight ? "true" : "false"}
      className="admin-sticky-table-wrap overflow-x-auto"
    >
      {children}
    </div>
  );
}
