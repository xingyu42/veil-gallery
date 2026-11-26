"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useTheme } from "./ThemeProvider";

export default function Header() {
  const { toggle } = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState("");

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
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
        <Link
          href="/"
          className="group flex items-center gap-2 font-serif text-xl tracking-widest text-foreground"
        >
          <span className="text-accent transition group-hover:text-accent">
            VEIL
          </span>
          <span className="hidden text-xs font-sans font-light tracking-normal text-muted sm:inline">
            GALLERY
          </span>
        </Link>

        <nav className="flex items-center gap-4 text-sm font-medium text-muted sm:gap-5">
          <Link href="/" className="transition hover:text-accent">
            首页
          </Link>
          <Link href="/galleries" className="transition hover:text-accent">
            图集
          </Link>
          <Link href="/popular" className="transition hover:text-accent">
            热门
          </Link>
          <Link href="/tags" className="transition hover:text-accent">
            标签
          </Link>

          <form
            onSubmit={handleSearchSubmit}
            role="search"
            className="hidden items-center md:flex"
          >
            <div className="relative flex items-center">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索图集、期号..."
                aria-label="搜索图集"
                className="h-8 w-44 rounded-full border border-border bg-card pl-3 pr-8 text-xs text-foreground placeholder:text-subtle transition focus:w-56 focus:border-accent/60 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="执行搜索"
                title="搜索"
                className="absolute right-2 flex h-5 w-5 items-center justify-center text-muted transition hover:text-accent"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
              </button>
            </div>
          </form>

          <Link
            href="/search"
            aria-label="搜索"
            title="搜索"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted transition hover:border-accent/50 hover:text-accent md:hidden"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          </Link>

          <button
            type="button"
            onClick={toggle}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted transition hover:border-accent/50 hover:text-accent"
            aria-label="切换主题"
            title="切换主题"
          >
            <svg className="theme-icon-dark" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
            </svg>
            <svg className="theme-icon-light" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          </button>
        </nav>
      </div>
    </header>
  );
}
