"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  Bookmark,
  ChevronDown,
  Heart,
  History,
  LogOut,
  Moon,
  Search,
  Settings,
  Shield,
  Sun,
  User,
  X,
} from "lucide-react";
import { saveAdminReturnPath } from "@/lib/admin-client";
import { notifyBeforeFeedLeave } from "@/lib/feed-scroll-cache";
import { markInAppNavigation } from "@/lib/in-app-navigation";
import { useSearchHistory } from "@/lib/search-history";
import {
  parseDirectGalleryJump,
  shouldHandleSearchShortcut,
} from "@/lib/search-jump";
import { useAuth } from "./AuthProvider";
import SearchHistoryDropdown, {
  useSearchHistoryListbox,
} from "./SearchHistoryDropdown";
import { useTheme } from "./ThemeProvider";

const HEADER_SCROLL_THRESHOLD_PX = 8;

const NAV_ITEMS = [
  { href: "/", label: "发现" },
  { href: "/popular", label: "热门" },
] as const;

export default function Header() {
  const { toggle } = useTheme();
  const { authenticated, user, authModalOpen, openAuthModal, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const queryRef = useRef("");
  const [scrolled, setScrolled] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const { history, addTerm, removeTerm, clearAll } = useSearchHistory();

  useEffect(() => {
    if (typeof window === "undefined") return;
    let pending = false;
    let rafId: number | null = null;
    const syncScroll = () => {
      pending = false;
      rafId = null;
      const next = window.scrollY > HEADER_SCROLL_THRESHOLD_PX;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    const onScroll = () => {
      if (pending) return;
      pending = true;
      if (typeof window.requestAnimationFrame === "function") {
        const id = window.requestAnimationFrame(syncScroll);
        if (pending) rafId = id;
      } else {
        syncScroll();
      }
    };
    syncScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (
        rafId !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromUrl = () => {
      if (window.location.pathname === "/search") {
        const next = new URLSearchParams(window.location.search).get("q") ?? "";
        queryRef.current = next;
        setQuery(next);
      } else {
        queryRef.current = "";
        setQuery("");
      }
    };
    const onQuerySync = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail;
      const synced = detail?.q ?? "";
      if (
        synced !== "" &&
        searchInputRef.current &&
        document.activeElement === searchInputRef.current &&
        queryRef.current.trim() === synced
      ) {
        return;
      }
      queryRef.current = synced;
      setQuery(synced);
    };
    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    window.addEventListener("veil:search-query-sync", onQuerySync);
    return () => {
      window.removeEventListener("popstate", syncFromUrl);
      window.removeEventListener("veil:search-query-sync", onQuerySync);
    };
  }, [pathname]);

  useEffect(() => {
    if (user?.role === "admin") {
      saveAdminReturnPath();
    }
  }, [pathname, user?.role]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      const input = searchInputRef.current;
      if (!input || input.offsetParent === null) return;
      const hasOpenOverlay =
        authModalOpen ||
        Boolean(
          document.querySelector(
            '[role="dialog"], [aria-modal="true"], .yarl__root, [data-admin-shell]'
          )
        );
      if (
        !shouldHandleSearchShortcut(event, {
          activeElement: document.activeElement,
          hasOpenOverlay,
        })
      ) {
        return;
      }
      event.preventDefault();
      input.focus();
      if (input.value) {
        input.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [authModalOpen]);

  const navigateSearch = (rawTerm: string) => {
    const trimmed = rawTerm.trim();
    const directJump = parseDirectGalleryJump(trimmed, {
      currentOrigin:
        typeof window !== "undefined" ? window.location.origin : undefined,
    });
    setSearchFocused(false);
    if (directJump) {
      notifyBeforeFeedLeave();
      markInAppNavigation();
      router.push(`/gallery/${directJump.galleryId}`);
      return;
    }
    if (trimmed) {
      addTerm(trimmed);
    }
    if (pathname === "/search" && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("veil:search-navigate", { detail: { q: trimmed } })
      );
      return;
    }
    const target = trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search";
    router.push(target);
  };

  const handleQueryChange = (next: string) => {
    queryRef.current = next;
    setQuery(next);
    if (pathname === "/search" && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("veil:search-input", { detail: { q: next } })
      );
    }
  };

  const handleHeaderClear = () => {
    queryRef.current = "";
    setQuery("");
    if (pathname === "/search" && typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("veil:search-navigate", { detail: { q: "" } })
      );
    } else {
      searchInputRef.current?.focus();
    }
  };

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    navigateSearch(query);
  };

  const historyOpen = searchFocused && !query.trim() && history.length > 0;
  const historyListbox = useSearchHistoryListbox({
    open: historyOpen,
    items: history,
    onSelect: (term) => {
      setQuery(term);
      navigateSearch(term);
    },
    onRemove: removeTerm,
    onClose: () => setSearchFocused(false),
    onOpen: () => {
      if (!query.trim() && history.length > 0) {
        setSearchFocused(true);
      }
    },
  });

  const isSearchPage =
    pathname === "/search" || Boolean(pathname?.startsWith("/tags"));

  return (
    <header
      data-scrolled={scrolled ? "true" : "false"}
      className={`sticky top-0 z-50 hidden border-b bg-header backdrop-blur-xl transition-colors duration-150 ease-[var(--ease-out)] md:block ${
        scrolled ? "border-border" : "border-transparent"
      }`}
    >
      <div className="mx-auto flex min-h-14 max-w-[1800px] flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:flex-nowrap sm:gap-5 sm:px-6 sm:py-0 md:grid md:grid-cols-[1fr_minmax(0,28rem)_1fr]">
        <div className="flex shrink-0 items-center gap-x-3.5 sm:gap-5">
          <Link
            href="/"
            className="shrink-0 py-1 text-base font-semibold tracking-tight text-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-80"
          >
            Veil
          </Link>

          <nav
            aria-label="主导航"
            className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1 text-sm sm:flex-nowrap sm:gap-5"
          >
            {NAV_ITEMS.map((item) => {
              const active =
                item.href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-block py-2 transition-colors duration-150 ease-[var(--ease-out)] sm:py-1 ${
                    active
                      ? "font-medium text-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {isSearchPage ? (
          <div className="hidden md:block" aria-hidden="true" />
        ) : (
          <form
            onSubmit={handleSearchSubmit}
            role="search"
            className="hidden w-full min-w-0 justify-center md:flex"
          >
            <SearchHistoryDropdown
              open={historyOpen}
              onOpenChange={(nextOpen) => {
                if (!nextOpen) setSearchFocused(false);
              }}
              anchorClassName="relative flex w-full max-w-md items-center"
              items={history}
              listboxId={historyListbox.listboxId}
              activeIndex={historyListbox.activeIndex}
              onActiveIndexChange={historyListbox.setActiveIndex}
              onSelect={(term) => {
                queryRef.current = term;
                setQuery(term);
                navigateSearch(term);
              }}
              onRemove={removeTerm}
              onClearAll={clearAll}
            >
              <Search
                className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-subtle"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="search"
                {...historyListbox.inputAriaProps}
                value={query}
                onChange={(e) => handleQueryChange(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                onKeyDown={historyListbox.handleKeyDown}
                placeholder="搜索模特、厂牌、期号..."
                aria-label="搜索图集"
                aria-keyshortcuts="/ Control+K Meta+K"
                className="h-9 w-full rounded-full bg-surface pl-9 pr-10 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover"
              />
              {query ? (
                <button
                  type="button"
                  onClick={handleHeaderClear}
                  aria-label="清空搜索"
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </button>
              ) : (
                <kbd
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2.5 inline-flex h-5 items-center rounded border border-border bg-background/70 px-1.5 font-mono text-[10px] leading-none text-subtle"
                >
                  /
                </kbd>
              )}
            </SearchHistoryDropdown>
          </form>
        )}

        <div className="ml-auto flex shrink-0 items-center justify-end gap-1 sm:gap-2 md:ml-0 md:justify-self-end">
          {authenticated && user ? (
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  aria-label="账号菜单"
                  className="group inline-flex h-10 items-center gap-1.5 rounded-full bg-surface px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover data-[state=open]:bg-surface-hover sm:h-8 sm:px-2.5"
                >
                  <User
                    className="h-3.5 w-3.5 shrink-0 text-muted"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="max-w-[96px] truncate sm:max-w-[128px]">
                    {user.username}
                  </span>
                  <ChevronDown
                    className="h-3 w-3 shrink-0 text-muted transition-transform duration-150 ease-[var(--ease-out)] group-data-[state=open]:rotate-180 group-data-[state=open]:text-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </button>
              </DropdownMenu.Trigger>

              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  collisionPadding={12}
                  className="veil-dropdown-content z-50 min-w-[168px] overflow-hidden rounded-xl border border-border bg-surface p-1.5 text-foreground"
                >
                  <DropdownMenu.Item asChild>
                    <Link
                      href="/me?tab=bookmarks"
                      className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-surface-hover"
                    >
                      <Bookmark
                        className="h-3.5 w-3.5 text-muted"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>我的收藏</span>
                    </Link>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item asChild>
                    <Link
                      href="/me?tab=likes"
                      className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-surface-hover"
                    >
                      <Heart
                        className="h-3.5 w-3.5 text-muted"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>赞过的图集</span>
                    </Link>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item asChild>
                    <Link
                      href="/me?tab=history"
                      className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-surface-hover"
                    >
                      <History
                        className="h-3.5 w-3.5 text-muted"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>观看历史</span>
                    </Link>
                  </DropdownMenu.Item>

                  <DropdownMenu.Item asChild>
                    <Link
                      href="/me?tab=settings"
                      className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-surface-hover"
                    >
                      <Settings
                        className="h-3.5 w-3.5 text-muted"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>账号设置</span>
                    </Link>
                  </DropdownMenu.Item>

                  {user.role === "admin" && (
                    <DropdownMenu.Item asChild>
                      <Link
                        href="/admin"
                        onClick={() => saveAdminReturnPath()}
                        className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-foreground outline-none transition-colors data-[highlighted]:bg-surface-hover"
                      >
                        <Shield
                          className="h-3.5 w-3.5 text-muted"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>管理后台</span>
                        {user.mustChangePassword && (
                          <span
                            aria-label="需修改初始密码"
                            title="需修改初始密码"
                            className="ml-auto h-1.5 w-1.5 rounded-full bg-status-warning"
                          />
                        )}
                      </Link>
                    </DropdownMenu.Item>
                  )}

                  <DropdownMenu.Separator className="my-1 h-px bg-border" />

                  <DropdownMenu.Item
                    onSelect={() => {
                      void logout();
                    }}
                    className="flex cursor-pointer select-none items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-muted outline-none transition-colors data-[highlighted]:bg-surface-hover data-[highlighted]:text-foreground"
                  >
                    <LogOut
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>退出登录</span>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : (
            <button
              type="button"
              onClick={() => openAuthModal("login")}
              className="auth-login-fallback inline-flex h-10 shrink-0 items-center rounded-full bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 sm:h-8"
            >
              登录
            </button>
          )}

          <button
            type="button"
            onClick={toggle}
            className="flex h-10 w-10 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground active:scale-95 sm:h-8 sm:w-8"
            aria-label="切换明暗主题"
            title="切换明暗主题"
          >
            <Sun className="theme-icon-dark h-4 w-4" strokeWidth={1.75} />
            <Moon className="theme-icon-light h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </header>
  );
}
