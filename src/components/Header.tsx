"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Bookmark, Moon, Search, Sun } from "lucide-react";
import { useTheme } from "./ThemeProvider";
import { useSavedGalleries } from "@/lib/saved-galleries";

const NAV_ITEMS = [
  { href: "/", label: "发现" },
  { href: "/popular", label: "热门" },
  { href: "/tags", label: "标签" },
] as const;

export default function Header() {
  const { toggle } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const { count } = useSavedGalleries();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncFromUrl = () => {
      if (window.location.pathname === "/search") {
        setQuery(new URLSearchParams(window.location.search).get("q") ?? "");
      } else {
        setQuery("");
      }
    };
    const onQuerySync = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string }>).detail;
      setQuery(detail?.q ?? "");
    };
    syncFromUrl();
    window.addEventListener("popstate", syncFromUrl);
    window.addEventListener("veil:search-query-sync", onQuerySync);
    return () => {
      window.removeEventListener("popstate", syncFromUrl);
      window.removeEventListener("veil:search-query-sync", onQuerySync);
    };
  }, [pathname]);

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = query.trim();
    const target = trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search";
    if (pathname === "/search" && typeof window !== "undefined") {
      if (window.location.pathname + window.location.search !== target) {
        window.history.pushState(null, "", target);
      }
      window.dispatchEvent(
        new CustomEvent("veil:search-navigate", { detail: { q: trimmed } })
      );
      return;
    }
    router.push(target);
  };

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-header backdrop-blur-xl">
      <div className="mx-auto flex min-h-14 max-w-[1800px] flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:flex-nowrap sm:gap-5 sm:px-6 sm:py-0">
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
                className={`py-2 transition-colors duration-150 ease-[var(--ease-out)] sm:py-1 ${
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

        <form
          onSubmit={handleSearchSubmit}
          role="search"
          className="hidden min-w-0 flex-1 justify-center md:flex"
        >
          <div className="relative flex w-full max-w-md items-center">
            <Search
              className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-subtle"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模特、厂牌、期号..."
              aria-label="搜索图集"
              className="h-9 w-full rounded-full bg-surface pl-9 pr-4 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover"
            />
          </div>
        </form>

        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <Link
            href="/search"
            aria-label="搜索"
            title="搜索"
            className="flex h-10 w-10 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground sm:h-8 sm:w-8 md:hidden"
          >
            <Search className="h-4 w-4" strokeWidth={1.75} />
          </Link>

          <Link
            href="/?tab=saved"
            aria-label={count > 0 ? `已收藏 ${count} 套` : "已收藏"}
            title="已收藏"
            className="inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground active:scale-95 sm:h-8 sm:px-2.5"
          >
            <Bookmark
              className={`h-3.5 w-3.5 ${count > 0 ? "fill-saved text-saved" : ""}`}
              strokeWidth={1.75}
            />
            {count > 0 && (
              <span className="tabular-nums font-medium text-foreground">
                {count}
              </span>
            )}
          </Link>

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
