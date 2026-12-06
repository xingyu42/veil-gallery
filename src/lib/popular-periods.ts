import type { AdminPopularWindow } from "./account-types";
import { firstQueryParam } from "./search-sql";

export type PopularWindow = AdminPopularWindow;
export type TimePopularWindow = Exclude<PopularWindow, "all">;

const POPULAR_UTC8_OFFSET_MS = 8 * 3_600_000;
const ISO_WEEK_THURSDAY_OFFSET = 3;

export const POPULAR_WINDOW_RETENTION_DAYS: Record<TimePopularWindow, number> = {
  day: 31,
  week: 91,
  month: 366,
};

export const POPULAR_MAX_HISTORY_STEPS: Record<TimePopularWindow, number> = {
  day: 30,
  week: 12,
  month: 11,
};

export type PopularPeriodErrorReason =
  | "unsupported_window"
  | "invalid_format"
  | "future_period"
  | "out_of_retention";

export interface ResolvedPopularPeriod {
  ok: true;
  window: PopularWindow;
  period: string | null;
  currentPeriod: string | null;
  isCurrent: boolean;
  prevPeriod: string | null;
  nextPeriod: string | null;
}

export interface InvalidPopularPeriod {
  ok: false;
  window: PopularWindow;
  reason: PopularPeriodErrorReason;
  error: string;
}

export type PopularPeriodResolution =
  | ResolvedPopularPeriod
  | InvalidPopularPeriod;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEK_RE = /^(\d{4})-W(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function toCstDate(now: Date): Date {
  return new Date(now.getTime() + POPULAR_UTC8_OFFSET_MS);
}

function mondayFirstWeekday(date: Date): number {
  return (date.getUTCDay() + 6) % 7;
}

export function getIsoWeekKey(shiftedDate: Date): string {
  const date = new Date(
    Date.UTC(
      shiftedDate.getUTCFullYear(),
      shiftedDate.getUTCMonth(),
      shiftedDate.getUTCDate()
    )
  );
  date.setUTCDate(
    date.getUTCDate() - mondayFirstWeekday(date) + ISO_WEEK_THURSDAY_OFFSET
  );
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(), 0, 4));
  firstThursday.setUTCDate(
    firstThursday.getUTCDate() -
      mondayFirstWeekday(firstThursday) +
      ISO_WEEK_THURSDAY_OFFSET
  );
  const week =
    1 + Math.round((date.getTime() - firstThursday.getTime()) / 604_800_000);
  return `${date.getUTCFullYear()}-W${pad2(week)}`;
}

function formatDayUtc(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatMonthUtc(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

function parseStrictDay(period: string): Date | null {
  const match = DAY_RE.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return probe;
}

function parseStrictIsoWeekMonday(period: string): Date | null {
  const match = WEEK_RE.exec(period);
  if (!match) return null;
  const isoYear = Number(match[1]);
  const weekNum = Number(match[2]);
  if (weekNum < 1 || weekNum > 53) return null;

  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const week1Monday = new Date(
    Date.UTC(isoYear, 0, 4 - mondayFirstWeekday(jan4))
  );
  const targetMonday = new Date(
    week1Monday.getTime() + (weekNum - 1) * 7 * 86_400_000
  );
  if (getIsoWeekKey(targetMonday) !== period) {
    return null;
  }
  return targetMonday;
}

function parseStrictMonth(period: string): { year: number; month: number } | null {
  const match = MONTH_RE.exec(period);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return null;
  return { year, month };
}

export function getCurrentPopularPeriod(
  window: TimePopularWindow,
  now = new Date()
): string {
  const d = toCstDate(now);
  if (window === "day") return formatDayUtc(d);
  if (window === "month") return formatMonthUtc(d);
  return getIsoWeekKey(d);
}

export function stepPopularPeriod(
  window: TimePopularWindow,
  period: string,
  delta: number
): string | null {
  if (!Number.isInteger(delta)) return null;
  if (window === "day") {
    const parsed = parseStrictDay(period);
    if (!parsed) return null;
    const next = new Date(
      Date.UTC(
        parsed.getUTCFullYear(),
        parsed.getUTCMonth(),
        parsed.getUTCDate() + delta
      )
    );
    return formatDayUtc(next);
  }
  if (window === "week") {
    const monday = parseStrictIsoWeekMonday(period);
    if (!monday) return null;
    const nextMonday = new Date(monday.getTime() + delta * 7 * 86_400_000);
    return getIsoWeekKey(nextMonday);
  }
  const parsed = parseStrictMonth(period);
  if (!parsed) return null;
  const next = new Date(Date.UTC(parsed.year, parsed.month - 1 + delta, 1));
  return formatMonthUtc(next);
}

export function getRetainedPopularPeriods(
  window: TimePopularWindow,
  now = new Date()
): string[] {
  const current = getCurrentPopularPeriod(window, now);
  const maxSteps = POPULAR_MAX_HISTORY_STEPS[window];
  const periods: string[] = [];
  for (let offset = -maxSteps; offset <= 0; offset++) {
    const candidate =
      offset === 0 ? current : stepPopularPeriod(window, current, offset);
    if (candidate) {
      periods.push(candidate);
    }
  }
  return periods;
}

function isValidPeriodFormat(window: TimePopularWindow, period: string): boolean {
  if (window === "day") return parseStrictDay(period) !== null;
  if (window === "week") return parseStrictIsoWeekMonday(period) !== null;
  return parseStrictMonth(period) !== null;
}

export function resolvePopularPeriod(
  window: PopularWindow,
  rawPeriod: string | string[] | null | undefined,
  now = new Date()
): PopularPeriodResolution {
  const trimmed = firstQueryParam(rawPeriod ?? undefined);

  if (window === "all") {
    if (trimmed.length > 0) {
      return {
        ok: false,
        window,
        reason: "unsupported_window",
        error: "总榜不支持按历史周期查看",
      };
    }
    return {
      ok: true,
      window,
      period: null,
      currentPeriod: null,
      isCurrent: true,
      prevPeriod: null,
      nextPeriod: null,
    };
  }

  const retained = getRetainedPopularPeriods(window, now);
  const currentPeriod = retained[retained.length - 1]!;
  const oldestPeriod = retained[0]!;

  if (trimmed.length === 0) {
    const idx = retained.length - 1;
    return {
      ok: true,
      window,
      period: currentPeriod,
      currentPeriod,
      isCurrent: true,
      prevPeriod: idx > 0 ? retained[idx - 1]! : null,
      nextPeriod: null,
    };
  }

  if (!isValidPeriodFormat(window, trimmed)) {
    return {
      ok: false,
      window,
      reason: "invalid_format",
      error: "无效的榜单周期格式",
    };
  }

  if (trimmed > currentPeriod) {
    return {
      ok: false,
      window,
      reason: "future_period",
      error: "不能查看未来周期的榜单",
    };
  }

  if (trimmed < oldestPeriod) {
    return {
      ok: false,
      window,
      reason: "out_of_retention",
      error: "超出可回溯的历史周期范围",
    };
  }

  const idx = retained.indexOf(trimmed);
  if (idx < 0) {
    return {
      ok: false,
      window,
      reason: "out_of_retention",
      error: "超出可回溯的历史周期范围",
    };
  }

  return {
    ok: true,
    window,
    period: trimmed,
    currentPeriod,
    isCurrent: idx === retained.length - 1,
    prevPeriod: idx > 0 ? retained[idx - 1]! : null,
    nextPeriod: idx < retained.length - 1 ? retained[idx + 1]! : null,
  };
}

export function resolvePopularPeriodOrCurrent(
  window: PopularWindow,
  rawPeriod: string | string[] | null | undefined,
  now = new Date()
): ResolvedPopularPeriod {
  const resolved = resolvePopularPeriod(window, rawPeriod, now);
  if (resolved.ok) return resolved;
  return resolvePopularPeriod(window, undefined, now) as ResolvedPopularPeriod;
}

export function buildPopularHref(
  window: PopularWindow,
  period?: string | null,
  currentPeriod?: string | null
): string {
  if (window === "all") {
    return "/popular?window=all";
  }
  const isHistorical =
    typeof period === "string" &&
    period.length > 0 &&
    period !== currentPeriod;
  if (!isHistorical) {
    return window === "day" ? "/popular" : `/popular?window=${window}`;
  }
  const params = new URLSearchParams();
  if (window !== "day") {
    params.set("window", window);
  }
  params.set("period", period);
  return `/popular?${params.toString()}`;
}

export function formatPopularPeriodLabel(
  window: TimePopularWindow,
  period: string,
  now = new Date()
): string {
  const current = getCurrentPopularPeriod(window, now);
  const previous = stepPopularPeriod(window, current, -1);

  if (window === "day") {
    const parsed = parseStrictDay(period);
    if (!parsed) return period;
    const datePart = `${parsed.getUTCMonth() + 1}月${parsed.getUTCDate()}日`;
    if (period === current) return `今日 ${datePart}`;
    if (period === previous) return `昨日 ${datePart}`;
    return `${parsed.getUTCFullYear()}年${datePart}`;
  }

  if (window === "week") {
    const monday = parseStrictIsoWeekMonday(period);
    if (!monday) return period;
    const sunday = new Date(monday.getTime() + 6 * 86_400_000);
    const range = `${pad2(monday.getUTCMonth() + 1)}/${pad2(monday.getUTCDate())}–${pad2(sunday.getUTCMonth() + 1)}/${pad2(sunday.getUTCDate())}`;
    if (period === current) return `本周 ${range}`;
    if (period === previous) return `上周 ${range}`;
    return range;
  }

  const parsed = parseStrictMonth(period);
  if (!parsed) return period;
  const monthPart = `${parsed.year}年${parsed.month}月`;
  if (period === current) return `本月 ${monthPart}`;
  if (period === previous) return `上月 ${monthPart}`;
  return monthPart;
}

export interface DayCalendarCell {
  dateStr: string;
  day: number;
  inMonth: boolean;
  selectable: boolean;
  isToday: boolean;
}

export function buildDayCalendarMonthGrid(
  year: number,
  month: number,
  oldestPeriod: string,
  currentPeriod: string
): DayCalendarCell[] {
  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
  const leadingEmpty = mondayFirstWeekday(firstOfMonth);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const totalCells = Math.ceil((leadingEmpty + daysInMonth) / 7) * 7;
  const startDate = new Date(Date.UTC(year, month - 1, 1 - leadingEmpty));

  const cells: DayCalendarCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const cellDate = new Date(
      Date.UTC(
        startDate.getUTCFullYear(),
        startDate.getUTCMonth(),
        startDate.getUTCDate() + i
      )
    );
    const dateStr = formatDayUtc(cellDate);
    const inMonth =
      cellDate.getUTCFullYear() === year &&
      cellDate.getUTCMonth() === month - 1;
    cells.push({
      dateStr,
      day: cellDate.getUTCDate(),
      inMonth,
      selectable: dateStr >= oldestPeriod && dateStr <= currentPeriod,
      isToday: dateStr === currentPeriod,
    });
  }
  return cells;
}

export function getPopularEmptyHint(
  window: PopularWindow,
  isCurrent: boolean,
  period?: string | null,
  now = new Date()
): string {
  if (window === "all") {
    return "暂无热门数据，浏览图集详情后会陆续出现";
  }
  if (isCurrent) {
    if (window === "day") return "今日还没有浏览数据，逛逛图集点亮榜单";
    if (window === "week") return "本周还没有浏览数据";
    return "本月还没有浏览数据";
  }
  const previous = stepPopularPeriod(
    window,
    getCurrentPopularPeriod(window, now),
    -1
  );
  const isImmediatePrevious = !period || period === previous;
  if (window === "day") {
    return isImmediatePrevious ? "昨日暂无上榜数据" : "该日期暂无上榜数据";
  }
  if (window === "week") {
    return isImmediatePrevious ? "上周暂无上榜数据" : "该周暂无上榜数据";
  }
  return isImmediatePrevious ? "上月暂无上榜数据" : "该月暂无上榜数据";
}
