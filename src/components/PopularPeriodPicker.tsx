"use client";

import * as Popover from "@radix-ui/react-popover";
import { Calendar, Check, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  buildDayCalendarMonthGrid,
  buildPopularHref,
  type DayCalendarCell,
  type TimePopularWindow,
} from "@/lib/popular-periods";

export interface PopularPeriodOption {
  period: string;
  label: string;
  shortLabel?: string;
  badge?: string;
}

interface PopularPeriodPickerProps {
  window: TimePopularWindow;
  period: string;
  currentPeriod: string;
  label: string;
  options: readonly PopularPeriodOption[];
}

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function parseYearMonthFromDay(dateStr: string): { year: number; month: number } {
  const [y, m] = dateStr.split("-");
  return {
    year: Number(y) || 2026,
    month: Number(m) || 1,
  };
}

function compareYearMonth(
  a: { year: number; month: number },
  b: { year: number; month: number }
): number {
  if (a.year !== b.year) return a.year - b.year;
  return a.month - b.month;
}

function shiftYearMonth(
  ym: { year: number; month: number },
  delta: number
): { year: number; month: number } {
  const next = new Date(Date.UTC(ym.year, ym.month - 1 + delta, 1));
  return {
    year: next.getUTCFullYear(),
    month: next.getUTCMonth() + 1,
  };
}

function dayCellToneClass(cell: DayCalendarCell, selected: boolean): string {
  if (selected) {
    return "bg-accent font-medium text-accent-foreground";
  }
  if (!cell.selectable) {
    return "cursor-not-allowed text-subtle/30";
  }
  return cell.inMonth
    ? "cursor-pointer text-foreground hover:bg-surface-hover"
    : "cursor-pointer text-muted hover:bg-surface-hover hover:text-foreground";
}

export default function PopularPeriodPicker({
  window,
  period,
  currentPeriod,
  label,
  options,
}: PopularPeriodPickerProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const oldestPeriod = options[options.length - 1]?.period ?? period;
  const minYm = useMemo(() => parseYearMonthFromDay(oldestPeriod), [oldestPeriod]);
  const maxYm = useMemo(() => parseYearMonthFromDay(currentPeriod), [currentPeriod]);

  const [viewYm, setViewYm] = useState(() => parseYearMonthFromDay(period));

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && window === "day") {
      setViewYm(parseYearMonthFromDay(period));
    }
    setOpen(nextOpen);
  };

  const handleSelect = (nextPeriod: string) => {
    setOpen(false);
    if (nextPeriod === period) return;
    router.replace(buildPopularHref(window, nextPeriod, currentPeriod));
  };

  const dayCells = useMemo(() => {
    if (window !== "day") return [];
    return buildDayCalendarMonthGrid(
      viewYm.year,
      viewYm.month,
      oldestPeriod,
      currentPeriod
    );
  }, [currentPeriod, oldestPeriod, viewYm.month, viewYm.year, window]);

  const canPrevMonth = window === "day" && compareYearMonth(viewYm, minYm) > 0;
  const canNextMonth = window === "day" && compareYearMonth(viewYm, maxYm) < 0;

  return (
    <Popover.Root modal={false} open={open} onOpenChange={handleOpenChange}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={
            window === "day"
              ? `选择日期，当前为${label}`
              : window === "week"
                ? `选择周次，当前为${label}`
                : `选择月份，当前为${label}`
          }
          className="group inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 font-medium tabular-nums text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover data-[state=open]:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-foreground"
        >
          <Calendar
            className="h-3.5 w-3.5 shrink-0 text-muted transition-colors duration-150 group-hover:text-foreground group-data-[state=open]:text-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{label}</span>
          <ChevronDown
            className="h-3 w-3 shrink-0 text-muted transition-transform duration-150 ease-[var(--ease-out)] group-data-[state=open]:rotate-180 group-data-[state=open]:text-foreground"
            strokeWidth={1.8}
            aria-hidden="true"
          />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="center"
          side="bottom"
          sideOffset={8}
          collisionPadding={12}
          className="veil-dropdown-content z-50 rounded-xl border border-border bg-surface p-3 text-xs text-foreground outline-none"
        >
          {window === "day" && (
            <div className="w-64">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!canPrevMonth}
                    onClick={() => setViewYm((prev) => shiftYearMonth(prev, -1))}
                    aria-label="上个月"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                  </button>
                  <span className="min-w-[5.25rem] text-center text-xs font-medium tabular-nums text-foreground">
                    {viewYm.year}年{viewYm.month}月
                  </span>
                  <button
                    type="button"
                    disabled={!canNextMonth}
                    onClick={() => setViewYm((prev) => shiftYearMonth(prev, 1))}
                    aria-label="下个月"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                  </button>
                </div>

                {period !== currentPeriod && (
                  <button
                    type="button"
                    onClick={() => handleSelect(currentPeriod)}
                    className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground"
                  >
                    回今日
                  </button>
                )}
              </div>

              <div className="mb-1 grid grid-cols-7 text-center text-[11px] text-subtle">
                {WEEKDAY_LABELS.map((wd) => (
                  <span key={wd} className="py-1">
                    {wd}
                  </span>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-0.5" role="grid" aria-label="日榜可选日期">
                {dayCells.map((cell) => {
                  const selected = cell.dateStr === period;
                  return (
                    <button
                      key={cell.dateStr}
                      type="button"
                      disabled={!cell.selectable}
                      aria-label={cell.dateStr}
                      aria-pressed={selected}
                      onClick={() => handleSelect(cell.dateStr)}
                      className={`relative flex h-8 w-full items-center justify-center rounded-lg text-xs tabular-nums transition-colors duration-100 ${dayCellToneClass(cell, selected)}`}
                    >
                      <span>{cell.day}</span>
                      {cell.isToday && !selected && (
                        <span
                          aria-hidden="true"
                          className="absolute bottom-1 h-1 w-1 rounded-full bg-foreground/70"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <p className="mt-2 border-t border-border/60 pt-2 text-[11px] tabular-nums text-subtle">
                可回溯近 30 天日榜（{oldestPeriod.slice(5)} 至 {currentPeriod.slice(5)}）
              </p>
            </div>
          )}

          {window === "week" && (
            <div className="w-60">
              <div className="mb-1.5 flex items-center justify-between px-1.5">
                <span className="text-[11px] font-medium text-subtle">选择周榜周期</span>
                {period !== currentPeriod && (
                  <button
                    type="button"
                    onClick={() => handleSelect(currentPeriod)}
                    className="text-[11px] text-muted transition-colors duration-150 hover:text-foreground"
                  >
                    回本周
                  </button>
                )}
              </div>
              <ul
                role="listbox"
                aria-label="周榜可选周期"
                className="max-h-64 space-y-0.5 overflow-y-auto pr-0.5"
              >
                {options.map((opt) => {
                  const selected = opt.period === period;
                  return (
                    <li key={opt.period}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => handleSelect(opt.period)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left tabular-nums transition-colors duration-100 ${
                          selected
                            ? "bg-surface-hover font-medium text-foreground"
                            : "text-muted hover:bg-surface-hover hover:text-foreground"
                        }`}
                      >
                        <span className="min-w-0 truncate">{opt.label}</span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[11px] text-subtle">
                            {opt.period.split("-")[1]}
                          </span>
                          {selected && (
                            <Check className="h-3.5 w-3.5 text-foreground" strokeWidth={2} aria-hidden="true" />
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {window === "month" && (
            <div className="w-64">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-[11px] font-medium text-subtle">选择月榜月份</span>
                {period !== currentPeriod && (
                  <button
                    type="button"
                    onClick={() => handleSelect(currentPeriod)}
                    className="text-[11px] text-muted transition-colors duration-150 hover:text-foreground"
                  >
                    回本月
                  </button>
                )}
              </div>
              <div
                role="listbox"
                aria-label="月榜可选月份"
                className="grid grid-cols-3 gap-1"
              >
                {options.map((opt) => {
                  const selected = opt.period === period;
                  return (
                    <button
                      key={opt.period}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelect(opt.period)}
                      className={`flex cursor-pointer flex-col items-center justify-center rounded-lg px-2 py-2 text-center tabular-nums transition-colors duration-100 ${
                        selected
                          ? "bg-accent font-medium text-accent-foreground"
                          : "text-muted hover:bg-surface-hover hover:text-foreground"
                      }`}
                    >
                      <span className="text-xs">{opt.shortLabel ?? opt.label}</span>
                      {opt.badge && (
                        <span
                          className={`mt-0.5 text-[10px] ${
                            selected ? "text-accent-foreground/80" : "text-subtle"
                          }`}
                        >
                          {opt.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
