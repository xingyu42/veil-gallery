import { describe, expect, it, vi } from "vitest";
import {
  TOUCH_DIRECTION_LOCK_PX,
  attachLightboxTouchContainment,
  canElementScrollInDirection,
  resolveTouchDirectionLock,
  shouldPreventLightboxTouchMove,
} from "@/lib/lightbox-touch-containment";

interface MockEl {
  parentElement: MockEl | null;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  scrollLeft: number;
  scrollTop: number;
  computedOverflowX: string;
  computedOverflowY: string;
  listeners: Map<string, Set<EventListener>>;
  addEventListener: (
    type: string,
    listener: EventListener,
    options?: AddEventListenerOptions | boolean
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListener,
    options?: EventListenerOptions | boolean
  ) => void;
  dispatch: (type: string, event: Record<string, unknown>) => boolean;
}

function createMockEl(
  overrides: Partial<{
    parentElement: MockEl | null;
    scrollWidth: number;
    clientWidth: number;
    scrollHeight: number;
    clientHeight: number;
    scrollLeft: number;
    scrollTop: number;
    computedOverflowX: string;
    computedOverflowY: string;
  }> = {}
): MockEl {
  const listeners = new Map<string, Set<EventListener>>();
  const el: MockEl = {
    parentElement: overrides.parentElement ?? null,
    scrollWidth: overrides.scrollWidth ?? 300,
    clientWidth: overrides.clientWidth ?? 300,
    scrollHeight: overrides.scrollHeight ?? 300,
    clientHeight: overrides.clientHeight ?? 300,
    scrollLeft: overrides.scrollLeft ?? 0,
    scrollTop: overrides.scrollTop ?? 0,
    computedOverflowX: overrides.computedOverflowX ?? "visible",
    computedOverflowY: overrides.computedOverflowY ?? "visible",
    listeners,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type, event) {
      let prevented = false;
      const synthetic = {
        ...event,
        preventDefault() {
          prevented = true;
        },
      };
      for (const listener of Array.from(listeners.get(type) ?? [])) {
        listener(synthetic as unknown as Event);
      }
      return prevented;
    },
  };
  return el;
}

describe("lightbox 6px directional-lock touch scroll containment", () => {
  it("stays pending under 6px displacement and locks to dominant axis at >= 6px", () => {
    expect(TOUCH_DIRECTION_LOCK_PX).toBe(6);
    expect(resolveTouchDirectionLock(0, 0)).toBe("pending");
    expect(resolveTouchDirectionLock(5.9, 5.9)).toBe("pending");
    expect(resolveTouchDirectionLock(-5.5, 4)).toBe("pending");
    expect(resolveTouchDirectionLock(6, 2)).toBe("horizontal");
    expect(resolveTouchDirectionLock(-8, 6)).toBe("horizontal");
    expect(resolveTouchDirectionLock(2, 6)).toBe("vertical");
    expect(resolveTouchDirectionLock(6, -6)).toBe("vertical");
  });

  it("checks whether an element can scroll further along the requested axis and direction", () => {
    const verticalDrawer = {
      overflowX: "hidden",
      overflowY: "auto",
      scrollWidth: 360,
      clientWidth: 360,
      scrollHeight: 600,
      clientHeight: 300,
      scrollLeft: 0,
      scrollTop: 50,
    };
    // Finger moving up (delta < 0) scrolls content down -> allowed
    expect(canElementScrollInDirection(verticalDrawer, "vertical", -20)).toBe(true);
    // Finger moving down (delta > 0) scrolls content up -> allowed since scrollTop = 50 > 0
    expect(canElementScrollInDirection(verticalDrawer, "vertical", 20)).toBe(true);
    // At top boundary, pulling down cannot scroll further up
    expect(
      canElementScrollInDirection({ ...verticalDrawer, scrollTop: 0 }, "vertical", 20)
    ).toBe(false);
    // At bottom boundary, pulling up cannot scroll further down
    expect(
      canElementScrollInDirection(
        { ...verticalDrawer, scrollTop: 300 },
        "vertical",
        -20
      )
    ).toBe(false);
    // Horizontal move on vertical-only drawer is not scrollable
    expect(canElementScrollInDirection(verticalDrawer, "horizontal", -20)).toBe(
      false
    );

    const horizontalStrip = {
      overflowX: "auto",
      overflowY: "hidden",
      scrollWidth: 1200,
      clientWidth: 360,
      scrollHeight: 48,
      clientHeight: 48,
      scrollLeft: 100,
      scrollTop: 0,
    };
    expect(canElementScrollInDirection(horizontalStrip, "horizontal", -25)).toBe(
      true
    );
    expect(canElementScrollInDirection(horizontalStrip, "horizontal", 25)).toBe(
      true
    );
    expect(canElementScrollInDirection(horizontalStrip, "vertical", 25)).toBe(
      false
    );
  });

  it("prevents touchmove only once locked and when no scrollable ancestor handles that direction", () => {
    expect(
      shouldPreventLightboxTouchMove({
        axis: "pending",
        hasScrollableAncestor: false,
      })
    ).toBe(false);
    expect(
      shouldPreventLightboxTouchMove({
        axis: "vertical",
        hasScrollableAncestor: false,
      })
    ).toBe(true);
    expect(
      shouldPreventLightboxTouchMove({
        axis: "vertical",
        hasScrollableAncestor: true,
      })
    ).toBe(false);
    expect(
      shouldPreventLightboxTouchMove({
        axis: "horizontal",
        hasScrollableAncestor: true,
      })
    ).toBe(false);
    expect(
      shouldPreventLightboxTouchMove({
        axis: "horizontal",
        hasScrollableAncestor: false,
      })
    ).toBe(true);
  });

  it("isolates non-scrollable HUD vertical drags and Safari gesturestart while allowing drawer vertical scroll and filmstrip horizontal scroll", () => {
    const portal = createMockEl();
    const nonScrollHud = createMockEl({ parentElement: portal });
    const metaDrawerBody = createMockEl({
      parentElement: portal,
      computedOverflowX: "hidden",
      computedOverflowY: "auto",
      scrollHeight: 700,
      clientHeight: 320,
      scrollTop: 40,
    });
    const drawerChild = createMockEl({ parentElement: metaDrawerBody });
    const filmstrip = createMockEl({
      parentElement: portal,
      computedOverflowX: "auto",
      computedOverflowY: "hidden",
      scrollWidth: 1600,
      clientWidth: 360,
      scrollLeft: 120,
      scrollHeight: 48,
      clientHeight: 48,
    });
    const thumbBtn = createMockEl({ parentElement: filmstrip });

    const getStyle = vi.fn((node: Element) => {
      const mock = node as unknown as MockEl;
      return {
        overflowX: mock.computedOverflowX,
        overflowY: mock.computedOverflowY,
      } as CSSStyleDeclaration;
    });

    const detach = attachLightboxTouchContainment(
      portal as unknown as HTMLElement,
      { getComputedStyle: getStyle }
    );

    // 1. Non-scrollable HUD: < 6px stays pending (not prevented), >= 6px vertical IS prevented
    portal.dispatch("touchstart", {
      target: nonScrollHud,
      touches: [{ clientX: 100, clientY: 100 }],
    });
    expect(
      portal.dispatch("touchmove", {
        target: nonScrollHud,
        touches: [{ clientX: 100, clientY: 104 }],
      })
    ).toBe(false);
    expect(
      portal.dispatch("touchmove", {
        target: nonScrollHud,
        touches: [{ clientX: 100, clientY: 112 }],
      })
    ).toBe(true);
    portal.dispatch("touchend", { touches: [] });

    // 2. Mobile metadata drawer: vertical drag inside scrollable body is ALLOWED
    portal.dispatch("touchstart", {
      target: drawerChild,
      touches: [{ clientX: 100, clientY: 200 }],
    });
    expect(
      portal.dispatch("touchmove", {
        target: drawerChild,
        touches: [{ clientX: 101, clientY: 180 }],
      })
    ).toBe(false);
    portal.dispatch("touchend", { touches: [] });

    // 3. Filmstrip: horizontal drag is ALLOWED, vertical drag is PREVENTED
    portal.dispatch("touchstart", {
      target: thumbBtn,
      touches: [{ clientX: 200, clientY: 500 }],
    });
    expect(
      portal.dispatch("touchmove", {
        target: thumbBtn,
        touches: [{ clientX: 175, clientY: 502 }],
      })
    ).toBe(false);
    portal.dispatch("touchend", { touches: [] });

    portal.dispatch("touchstart", {
      target: thumbBtn,
      touches: [{ clientX: 200, clientY: 500 }],
    });
    expect(
      portal.dispatch("touchmove", {
        target: thumbBtn,
        touches: [{ clientX: 201, clientY: 488 }],
      })
    ).toBe(true);
    portal.dispatch("touchend", { touches: [] });

    // 4. Safari gesturestart / gesturechange & multi-touch page zoom are PREVENTED
    expect(portal.dispatch("gesturestart", { target: portal })).toBe(true);
    expect(portal.dispatch("gesturechange", { target: portal })).toBe(true);
    expect(
      portal.dispatch("touchmove", {
        target: nonScrollHud,
        touches: [
          { clientX: 100, clientY: 100 },
          { clientX: 200, clientY: 200 },
        ],
      })
    ).toBe(true);

    detach();
    // Listeners removed after cleanup
    expect(portal.dispatch("gesturestart", { target: portal })).toBe(false);
  });
});
