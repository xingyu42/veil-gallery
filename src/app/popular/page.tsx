import Link from "next/link";
import type { Metadata } from "next";
import {
  getPopularGalleries,
  POPULAR_WINDOWS,
  type PopularWindow,
} from "@/lib/gallery-views";
import InfinitePopular from "@/components/InfinitePopular";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "热门图集",
};

const PAGE_SIZE = 24;

const TABS: { key: PopularWindow; label: string }[] = [
  { key: "day", label: "今日" },
  { key: "week", label: "本周" },
  { key: "month", label: "本月" },
  { key: "all", label: "总榜" },
];

const EMPTY_HINT: Record<PopularWindow, string> = {
  day: "今日还没有浏览数据，逛逛图集点亮榜单",
  week: "本周还没有浏览数据",
  month: "本月还没有浏览数据",
  all: "暂无热门数据，浏览图集详情后会陆续出现",
};

interface Props {
  searchParams: Promise<{ window?: string }>;
}

export default async function PopularPage({ searchParams }: Props) {
  const raw = (await searchParams).window ?? "day";
  const window: PopularWindow = POPULAR_WINDOWS.includes(
    raw as PopularWindow
  )
    ? (raw as PopularWindow)
    : "day";

  const initial = await getPopularGalleries({
    window,
    limit: PAGE_SIZE,
    offset: 0,
  });

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-3 sm:px-6 sm:pt-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4 border-b border-border/70 pb-1.5">
        <div className="flex items-center gap-5">
          <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            热门
          </h1>
          <nav
            aria-label="热门榜单周期"
            className="flex items-center gap-4 text-[13px] sm:gap-5"
          >
            {TABS.map((tab) => {
              const active = tab.key === window;
              return (
                <Link
                  key={tab.key}
                  href={tab.key === "day" ? "/popular" : `/popular?window=${tab.key}`}
                  aria-current={active ? "page" : undefined}
                  className={`relative py-1.5 transition-colors duration-150 ease-[var(--ease-out)] ${
                    active
                      ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </Link>
              );
            })}
          </nav>
        </div>

        {initial.total > 0 && (
          <span className="text-xs tabular-nums text-subtle">
            {initial.total.toLocaleString()} 套上榜
          </span>
        )}
      </div>

      {initial.items.length > 0 ? (
        <InfinitePopular
          key={window}
          initial={initial}
          window={window}
          pageSize={PAGE_SIZE}
        />
      ) : (
        <div className="rounded-xl border border-border bg-surface px-4 py-20 text-center">
          <p className="text-sm text-muted">{EMPTY_HINT[window]}</p>
          <Link
            href="/"
            className="mt-5 inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
          >
            回到最新图流
          </Link>
        </div>
      )}
    </div>
  );
}
