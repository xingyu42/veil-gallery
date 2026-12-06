import { useEffect } from "react";

export const TOUCH_DIRECTION_LOCK_PX = 6;

export type TouchLockAxis = "pending" | "horizontal" | "vertical";
export type LockedTouchAxis = "horizontal" | "vertical";

export interface ScrollableMetrics {
  overflowX: string;
  overflowY: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  scrollLeft: number;
  scrollTop: number;
}

const SCROLLABLE_OVERFLOW_VALUES = new Set(["auto", "scroll", "overlay"]);
const SCROLL_EPSILON_PX = 1;

export function resolveTouchDirectionLock(
  dx: number,
  dy: number,
  thresholdPx: number = TOUCH_DIRECTION_LOCK_PX
): TouchLockAxis {
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < thresholdPx && absY < thresholdPx) {
    return "pending";
  }
  return absX > absY ? "horizontal" : "vertical";
}

function canScrollAxis(
  scrollPos: number,
  maxScrollPos: number,
  touchDelta: number
): boolean {
  if (maxScrollPos <= SCROLL_EPSILON_PX) return false;
  if (touchDelta === 0) return true;
  const scrollsForward = touchDelta < 0;
  return scrollsForward
    ? scrollPos < maxScrollPos - SCROLL_EPSILON_PX
    : scrollPos > SCROLL_EPSILON_PX;
}

export function canElementScrollInDirection(
  metrics: ScrollableMetrics,
  axis: LockedTouchAxis,
  touchDelta: number
): boolean {
  if (axis === "vertical") {
    if (!SCROLLABLE_OVERFLOW_VALUES.has(metrics.overflowY)) return false;
    return canScrollAxis(
      metrics.scrollTop,
      metrics.scrollHeight - metrics.clientHeight,
      touchDelta
    );
  }

  if (!SCROLLABLE_OVERFLOW_VALUES.has(metrics.overflowX)) return false;
  return canScrollAxis(
    metrics.scrollLeft,
    metrics.scrollWidth - metrics.clientWidth,
    touchDelta
  );
}

export function shouldPreventLightboxTouchMove({
  axis,
  hasScrollableAncestor,
}: {
  axis: TouchLockAxis;
  hasScrollableAncestor: boolean;
}): boolean {
  if (axis === "pending") return false;
  return !hasScrollableAncestor;
}

interface TouchContainmentOptions {
  getComputedStyle?: (el: Element) => Pick<CSSStyleDeclaration, "overflowX" | "overflowY">;
  lockThresholdPx?: number;
}

function resolveStartElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  if ("scrollWidth" in target && "clientWidth" in target) {
    return target as Element;
  }
  if ("parentElement" in target) {
    return (target as Node).parentElement;
  }
  return null;
}

function hasScrollableAncestorForAxis(
  target: EventTarget | null,
  boundary: Element,
  axis: LockedTouchAxis,
  touchDelta: number,
  getStyle: (el: Element) => Pick<CSSStyleDeclaration, "overflowX" | "overflowY">
): boolean {
  let current = resolveStartElement(target);
  while (current && current !== boundary) {
    const style = getStyle(current);
    const overflow =
      axis === "vertical"
        ? (style.overflowY ?? "visible")
        : (style.overflowX ?? "visible");
    if (SCROLLABLE_OVERFLOW_VALUES.has(overflow)) {
      const canScroll =
        axis === "vertical"
          ? canScrollAxis(
              current.scrollTop,
              current.scrollHeight - current.clientHeight,
              touchDelta
            )
          : canScrollAxis(
              current.scrollLeft,
              current.scrollWidth - current.clientWidth,
              touchDelta
            );
      if (canScroll) {
        return true;
      }
    }
    current = current.parentElement;
  }
  return false;
}

export function attachLightboxTouchContainment(
  rootEl: HTMLElement,
  options?: TouchContainmentOptions
): () => void {
  const getStyle =
    options?.getComputedStyle ??
    ((el: Element) =>
      typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(el)
        : ({ overflowX: "visible", overflowY: "visible" } as CSSStyleDeclaration));
  const thresholdPx = options?.lockThresholdPx ?? TOUCH_DIRECTION_LOCK_PX;

  let active = false;
  let startX = 0;
  let startY = 0;
  let lockedAxis: TouchLockAxis = "pending";

  const onTouchStart = (event: TouchEvent) => {
    const touch = event.touches?.[0];
    if (!touch || event.touches.length !== 1) {
      active = false;
      lockedAxis = "pending";
      return;
    }
    active = true;
    startX = touch.clientX;
    startY = touch.clientY;
    lockedAxis = "pending";
  };

  const onTouchMove = (event: TouchEvent) => {
    if (!event.touches) return;
    if (event.touches.length > 1) {
      event.preventDefault();
      return;
    }
    const touch = event.touches[0];
    if (!active || !touch) return;

    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;

    if (lockedAxis === "pending") {
      lockedAxis = resolveTouchDirectionLock(dx, dy, thresholdPx);
    }
    if (lockedAxis === "pending") return;

    const delta = lockedAxis === "horizontal" ? dx : dy;
    const canScroll = hasScrollableAncestorForAxis(
      event.target,
      rootEl,
      lockedAxis,
      delta,
      getStyle
    );

    if (
      shouldPreventLightboxTouchMove({
        axis: lockedAxis,
        hasScrollableAncestor: canScroll,
      })
    ) {
      event.preventDefault();
    }
  };

  const onTouchEnd = () => {
    active = false;
    lockedAxis = "pending";
  };

  const onGestureEvent = (event: Event) => {
    event.preventDefault();
  };

  rootEl.addEventListener("touchstart", onTouchStart as EventListener, {
    passive: true,
  });
  rootEl.addEventListener("touchmove", onTouchMove as EventListener, {
    passive: false,
  });
  rootEl.addEventListener("touchend", onTouchEnd as EventListener, {
    passive: true,
  });
  rootEl.addEventListener("touchcancel", onTouchEnd as EventListener, {
    passive: true,
  });
  rootEl.addEventListener("gesturestart", onGestureEvent, { passive: false });
  rootEl.addEventListener("gesturechange", onGestureEvent, { passive: false });

  return () => {
    rootEl.removeEventListener("touchstart", onTouchStart as EventListener);
    rootEl.removeEventListener("touchmove", onTouchMove as EventListener);
    rootEl.removeEventListener("touchend", onTouchEnd as EventListener);
    rootEl.removeEventListener("touchcancel", onTouchEnd as EventListener);
    rootEl.removeEventListener("gesturestart", onGestureEvent);
    rootEl.removeEventListener("gesturechange", onGestureEvent);
  };
}

export function useLightboxTouchContainment(
  rootEl: Element | null,
  enabled: boolean
): void {
  useEffect(() => {
    if (!enabled || !rootEl) return;
    return attachLightboxTouchContainment(rootEl as HTMLElement);
  }, [rootEl, enabled]);
}
