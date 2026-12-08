"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { Compass, Flame, Search, User } from "lucide-react";
import {
  scrollPageToTop,
  subscribeMediaQueryChange,
} from "@/lib/dom-helpers";
import { installFeedNavigationTracker } from "@/lib/feed-scroll-cache";
import { markInAppNavigation } from "@/lib/in-app-navigation";

const MOBILE_NAV_HIDE_THRESHOLD_PX = 160;
const TOP_ALWAYS_VISIBLE_PX = 16;

export interface MobileNavScrollState {
  lastY: number;
  downDistance: number;
  visible: boolean;
}

export function computeMobileNavScrollState(
  prev: MobileNavScrollState,
  rawScrollY: number,
  thresholdPx = MOBILE_NAV_HIDE_THRESHOLD_PX
): MobileNavScrollState {
  const currentY = Number.isFinite(rawScrollY) ? Math.max(0, rawScrollY) : 0;

  if (currentY <= TOP_ALWAYS_VISIBLE_PX) {
    return { lastY: currentY, downDistance: 0, visible: true };
  }

  const delta = currentY - prev.lastY;
  if (delta < 0) {
    return { lastY: currentY, downDistance: 0, visible: true };
  }

  if (delta > 0) {
    const nextDownDistance = prev.downDistance + delta;
    const shouldHide =
      currentY > thresholdPx && nextDownDistance >= thresholdPx;
    return {
      lastY: currentY,
      downDistance: nextDownDistance,
      visible: shouldHide ? false : prev.visible,
    };
  }

  return prev;
}

const STATIC_TABS = [
  { href: "/", label: "发现", icon: Compass },
  { href: "/popular", label: "热门", icon: Flame },
  { href: "/search", label: "搜索", icon: Search },
  { href: "/me", label: "我的", icon: User },
] as const;

export default function MobileBottomNav() {
  const pathname = usePathname() ?? "/";
  const isAdmin = pathname.startsWith("/admin");
  const [visible, setVisible] = useState(true);
  const scrollStateRef = useRef<MobileNavScrollState>({
    lastY: 0,
    downDistance: 0,
    visible: true,
  });

  const isTabActive = (href: string): boolean => {
    if (href === "/") return pathname === "/";
    if (href === "/search") {
      return pathname.startsWith("/search") || pathname.startsWith("/tags");
    }
    return pathname.startsWith(href);
  };

  const activeIndex = STATIC_TABS.findIndex(({ href }) => isTabActive(href));
  const [lastActiveIndex, setLastActiveIndex] = useState(() =>
    activeIndex >= 0 ? activeIndex : 0
  );

  useEffect(() => {
    if (activeIndex >= 0) {
      setLastActiveIndex(activeIndex);
    }
  }, [activeIndex]);

  useEffect(() => {
    if (!isAdmin) {
      installFeedNavigationTracker();
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isAdmin) return;
    const initialY =
      typeof window !== "undefined" ? Math.max(0, window.scrollY || 0) : 0;
    scrollStateRef.current = {
      lastY: initialY,
      downDistance: 0,
      visible: true,
    };
    setVisible(true);
  }, [pathname, isAdmin]);

  useEffect(() => {
    if (typeof window === "undefined" || isAdmin) return;

    let rafId: number | null = null;
    let listening = false;

    const cancelPendingRaf = () => {
      if (
        rafId !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const syncScroll = () => {
      rafId = null;
      const next = computeMobileNavScrollState(
        scrollStateRef.current,
        window.scrollY
      );
      scrollStateRef.current = next;
      setVisible((prev) => (prev === next.visible ? prev : next.visible));
    };

    const handleScroll = () => {
      if (rafId !== null) return;
      if (typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(syncScroll);
      } else {
        syncScroll();
      }
    };

    const attachScroll = () => {
      if (listening) return;
      listening = true;
      window.addEventListener("scroll", handleScroll, { passive: true });
    };

    const detachScroll = () => {
      if (!listening) return;
      listening = false;
      window.removeEventListener("scroll", handleScroll);
      cancelPendingRaf();
    };

    const syncViewportBinding = () => {
      const isDesktop = Boolean(
        typeof window.matchMedia === "function" &&
          window.matchMedia("(min-width: 768px)").matches
      );
      if (!isDesktop) {
        attachScroll();
      } else {
        detachScroll();
        scrollStateRef.current = {
          lastY: Math.max(0, window.scrollY || 0),
          downDistance: 0,
          visible: true,
        };
        setVisible(true);
      }
    };

    syncViewportBinding();
    const unsubscribe = subscribeMediaQueryChange(
      "(min-width: 768px)",
      syncViewportBinding
    );

    return () => {
      unsubscribe();
      detachScroll();
    };
  }, [isAdmin]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (isAdmin) {
      root.style.setProperty("--mobile-nav-offset", "0px");
      return;
    }
    root.style.setProperty("--mobile-nav-offset", visible ? "3.125rem" : "0px");
    return () => {
      root.style.removeProperty("--mobile-nav-offset");
    };
  }, [isAdmin, visible]);

  if (isAdmin) {
    return null;
  }

  const displayLensIndex = activeIndex >= 0 ? activeIndex : lastActiveIndex;

  const handleLinkClick = (
    event: MouseEvent<HTMLAnchorElement>,
    href: string,
    active: boolean
  ) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    if (active && pathname === href) {
      event.preventDefault();
      scrollPageToTop();
      return;
    }
    markInAppNavigation();
  };

  return (
    <nav
      data-mobile-bottom-nav="true"
      data-hidden={visible ? "false" : "true"}
      aria-label="底部导航"
      aria-hidden={!visible || undefined}
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 pb-[max(0.625rem,env(safe-area-inset-bottom))] pl-[calc(env(safe-area-inset-left)+1rem)] pr-[calc(env(safe-area-inset-right)+1rem)] transition-[transform,opacity] motion-reduce:transition-none md:hidden ${
        visible
          ? "translate-y-0 scale-100 opacity-100 duration-[280ms] ease-[var(--ease-dock-in)]"
          : "translate-y-[calc(100%+1.25rem)] scale-[0.95] opacity-0 duration-200 ease-[var(--ease-out)]"
      }`}
    >
      <div
        data-mobile-dock-pill="true"
        className={`veil-liquid-glass relative mx-auto grid h-[50px] w-full max-w-[296px] grid-cols-4 rounded-full p-[3px] ${
          visible ? "pointer-events-auto" : "pointer-events-none"
        }`}
      >
        <span
          aria-hidden="true"
          data-mobile-dock-lens="true"
          style={{
            transform: `translate3d(${displayLensIndex * 100}%, 0, 0)`,
          }}
          className={`veil-liquid-lens pointer-events-none absolute top-[3px] bottom-[3px] left-[3px] w-[calc((100%-6px)/4)] rounded-full transition-[transform,opacity] duration-[260ms] ease-[var(--ease-dock-pill)] motion-reduce:transition-none ${
            activeIndex >= 0 ? "opacity-100" : "opacity-0"
          }`}
        />

        {STATIC_TABS.map(({ href, label, icon: Icon }) => {
          const active = isTabActive(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              tabIndex={visible ? undefined : -1}
              onClick={(event) => handleLinkClick(event, href, active)}
              className={`relative z-10 flex h-full min-h-[44px] select-none flex-col items-center justify-center gap-[2px] rounded-full text-[10px] leading-none tracking-[0.01em] [-webkit-tap-highlight-color:transparent] transition-[color,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.93] motion-reduce:transition-none motion-reduce:active:scale-100 touch-manipulation ${
                active
                  ? "font-medium text-foreground"
                  : "font-normal text-[var(--dock-item-muted)] hover:text-foreground"
              }`}
            >
              <Icon
                className="h-[17px] w-[17px]"
                strokeWidth={active ? 2.1 : 1.7}
                fill={active ? "currentColor" : "none"}
                fillOpacity={active ? 0.18 : 0}
                aria-hidden="true"
              />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
