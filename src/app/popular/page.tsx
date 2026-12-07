import Link from "next/link";
import type { Metadata } from "next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { normalizePopularWindow } from "@/lib/account-types";
import { getPopularGalleries } from "@/lib/gallery-views";
import {
  buildPopularHref,
  formatPopularPeriodLabel,
  getPopularEmptyHint,
  getRetainedPopularPeriods,
  resolvePopularPeriodOrCurrent,
  type PopularWindow,
  type TimePopularWindow,
} from "@/lib/popular-periods";
import InfinitePopular from "@/components/InfinitePopular";
import PopularPeriodPicker, {
  type PopularPeriodOption,
} from "@/components/PopularPeriodPicker";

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

interface Props {
  searchParams: Promise<{
    window?: string | string[];
    period?: string | string[];
  }>;
}

export default async function PopularPage({ searchParams }: Props) {
  const now = new Date();
  const params = await searchParams;
  const window = normalizePopularWindow(params.window, "day");
  const periodState = resolvePopularPeriodOrCurrent(window, params.period, now);

  const initial = await getPopularGalleries({
    window,
    period: periodState.period,
    limit: PAGE_SIZE,
    offset: 0,
    now,
  });

  const pinnedPeriod = periodState.period ?? undefined;
  const boardKey = `${window}:${periodState.period ?? "all"}`;

  const periodOptions: PopularPeriodOption[] =
    window !== "all"
      ? [...getRetainedPopularPeriods(window, now)]
          .reverse()
          .map((item, idx) => {
            const label = formatPopularPeriodLabel(window, item, now);
            if (window === "month") {
              const [y, m] = item.split("-");
              const shortLabel = `${y?.slice(2)}年${Number(m)}月`;
              const badge = idx === 0 ? "本月" : idx === 1 ? "上月" : undefined;
              return { period: item, label, shortLabel, badge };
            }
            return { period: item, label };
          })
      : [];

  return (
    <div className="mx-auto max-w-[1800px] px-3 pb-10 pt-0 sm:px-6 md:pt-4">
      <h1 className="sr-only">热门图集</h1>
      <div className="contents md:mb-4 md:flex md:flex-wrap md:items-center md:justify-between md:gap-x-4 md:gap-y-2.5 md:border-b md:border-border/70 md:pb-2">
        <div className="sticky top-0 z-40 -mx-3 mb-3 flex min-w-0 items-center border-b border-border/70 bg-header px-3 pb-1 pt-[calc(0.25rem+env(safe-area-inset-top))] backdrop-blur-xl sm:-mx-6 sm:px-6 md:static md:mx-0 md:mb-0 md:border-b-0 md:bg-transparent md:px-0 md:pb-0 md:pt-0 md:backdrop-blur-none">
          <nav
            aria-label="热门榜单周期"
            className="flex min-w-0 items-center gap-4 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden text-[13px] sm:gap-5"
          >
            {TABS.map((tab) => {
              const active = tab.key === window;
              return (
                <Link
                  key={tab.key}
                  href={buildPopularHref(tab.key)}
                  replace
                  aria-current={active ? "page" : undefined}
                  className={`relative shrink-0 whitespace-nowrap py-2 transition-colors duration-150 ease-[var(--ease-out)] md:py-1.5 ${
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

        {((window !== "all" && periodState.period) || initial.total > 0) && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 md:mb-0 md:justify-end md:gap-3">
          {window !== "all" && periodState.period && (
            <nav
              aria-label="历史周期切换"
              className="inline-flex items-center gap-0.5 rounded-full border border-border bg-surface p-0.5 text-xs"
            >
              {periodState.prevPeriod ? (
                <Link
                  href={buildPopularHref(
                    window,
                    periodState.prevPeriod,
                    periodState.currentPeriod
                  )}
                  replace
                  className="inline-flex min-h-7 items-center gap-0.5 rounded-full px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
                >
                  <ChevronLeft
                    className="h-3.5 w-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>上一期</span>
                </Link>
              ) : (
                <span
                  aria-disabled="true"
                  className="inline-flex min-h-7 cursor-not-allowed select-none items-center gap-0.5 rounded-full px-2.5 py-1 text-subtle/45"
                >
                  <ChevronLeft
                    className="h-3.5 w-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                  <span>上一期</span>
                </span>
              )}

              <PopularPeriodPicker
                window={window as TimePopularWindow}
                period={periodState.period}
                currentPeriod={periodState.currentPeriod ?? periodState.period}
                label={formatPopularPeriodLabel(window, periodState.period, now)}
                options={periodOptions}
              />

              {periodState.nextPeriod ? (
                <Link
                  href={buildPopularHref(
                    window,
                    periodState.nextPeriod,
                    periodState.currentPeriod
                  )}
                  replace
                  className="inline-flex min-h-7 items-center gap-0.5 rounded-full px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
                >
                  <span>下一期</span>
                  <ChevronRight
                    className="h-3.5 w-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </Link>
              ) : (
                <span
                  aria-disabled="true"
                  className="inline-flex min-h-7 cursor-not-allowed select-none items-center gap-0.5 rounded-full px-2.5 py-1 text-subtle/45"
                >
                  <span>下一期</span>
                  <ChevronRight
                    className="h-3.5 w-3.5"
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </span>
              )}
            </nav>
          )}

          {initial.total > 0 && (
            <span className="text-xs tabular-nums text-subtle">
              {initial.total.toLocaleString()} 套上榜
            </span>
          )}
          </div>
        )}
      </div>

      {initial.items.length > 0 ? (
        <InfinitePopular
          key={boardKey}
          initial={initial}
          window={window}
          period={pinnedPeriod}
          isCurrentPeriod={periodState.isCurrent}
          pageSize={PAGE_SIZE}
        />
      ) : (
        <div className="rounded-xl border border-border bg-surface px-4 py-20 text-center">
          <p className="text-sm text-muted">
            {getPopularEmptyHint(window, periodState.isCurrent, periodState.period, now)}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            {!periodState.isCurrent && (
              <Link
                href={buildPopularHref(
                  window,
                  periodState.currentPeriod,
                  periodState.currentPeriod
                )}
                replace
                className="inline-flex items-center rounded-full border border-border bg-background px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
              >
                查看本期榜单
              </Link>
            )}
            <Link
              href="/"
              className="inline-flex items-center rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95"
            >
              回到最新图流
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
