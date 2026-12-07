"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { Compass, Flame, Search, User } from "lucide-react";
import { scrollPageToTop } from "@/lib/dom-helpers";
import { installFeedNavigationTracker } from "@/lib/feed-scroll-cache";
import { markInAppNavigation } from "@/lib/in-app-navigation";
import { useAuth } from "./AuthProvider";

export const MOBILE_NAV_HIDE_THRESHOLD_PX = 160;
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
] as const;

export default function MobileBottomNav() {
  const pathname = usePathname() ?? "/";
  const { authenticated, openAuthModal } = useAuth();
  const [visible, setVisible] = useState(true);
  const scrollStateRef = useRef<MobileNavScrollState>({
    lastY: 0,
    downDistance: 0,
    visible: true,
  });

  useEffect(() => {
    installFeedNavigationTracker();
    const initialY =
      typeof window !== "undefined" ? Math.max(0, window.scrollY || 0) : 0;
    scrollStateRef.current = {
      lastY: initialY,
      downDistance: 0,
      visible: true,
    };
    setVisible(true);
  }, [pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (pathname.startsWith("/admin")) return;

    const desktopMq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(min-width: 768px)")
        : null;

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
      const isDesktop = Boolean(desktopMq?.matches);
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
    desktopMq?.addEventListener?.("change", syncViewportBinding);

    return () => {
      desktopMq?.removeEventListener?.("change", syncViewportBinding);
      detachScroll();
    };
  }, [pathname]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    if (pathname.startsWith("/admin")) {
      root.style.setProperty("--mobile-nav-offset", "0px");
      return;
    }
    root.style.setProperty("--mobile-nav-offset", visible ? "3.5rem" : "0px");
    return () => {
      root.style.removeProperty("--mobile-nav-offset");
    };
  }, [pathname, visible]);

  if (pathname.startsWith("/admin")) {
    return null;
  }

  const isTabActive = (href: string): boolean =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  const handleLinkClick = (
    event: MouseEvent<HTMLAnchorElement>,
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
    if (active) {
      event.preventDefault();
      scrollPageToTop();
      return;
    }
    markInAppNavigation();
  };

  const meActive = pathname.startsWith("/me");
  const itemBaseClass =
    "relative flex h-14 min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] leading-tight transition-colors duration-150 ease-[var(--ease-out)] touch-manipulation";

  return (
    <nav
      data-mobile-bottom-nav="true"
      data-hidden={visible ? "false" : "true"}
      aria-label="底部导航"
      aria-hidden={!visible || undefined}
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-header pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur-xl transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none md:hidden ${
        visible ? "translate-y-0" : "pointer-events-none translate-y-full"
      }`}
    >
      <div className="mx-auto grid max-w-lg grid-cols-4">
        {STATIC_TABS.map(({ href, label, icon: Icon }) => {
          const active = isTabActive(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              tabIndex={visible ? undefined : -1}
              onClick={(event) => handleLinkClick(event, active)}
              className={`${itemBaseClass} ${
                active
                  ? "font-medium text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              <Icon
                className="h-[18px] w-[18px]"
                strokeWidth={active ? 2.1 : 1.75}
                aria-hidden="true"
              />
              <span>{label}</span>
            </Link>
          );
        })}

        {authenticated ? (
          <Link
            href="/me"
            aria-current={meActive ? "page" : undefined}
            tabIndex={visible ? undefined : -1}
            onClick={(event) => handleLinkClick(event, meActive)}
            className={`${itemBaseClass} ${
              meActive
                ? "font-medium text-foreground"
                : "text-muted hover:text-foreground"
            }`}
          >
            <User
              className="h-[18px] w-[18px]"
              strokeWidth={meActive ? 2.1 : 1.75}
              aria-hidden="true"
            />
            <span>我的</span>
          </Link>
        ) : (
          <button
            type="button"
            tabIndex={visible ? undefined : -1}
            onClick={() => openAuthModal("login")}
            aria-label="我的，点击登录"
            className={`${itemBaseClass} text-muted hover:text-foreground`}
          >
            <User
              className="h-[18px] w-[18px]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>我的</span>
          </button>
        )}
      </div>
    </nav>
  );
}
