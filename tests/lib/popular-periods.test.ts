import { describe, expect, it } from "vitest";
import {
  buildDayCalendarMonthGrid,
  buildPopularHref,
  formatPopularPeriodLabel,
  getCurrentPopularPeriod,
  getPopularEmptyHint,
  getRetainedPopularPeriods,
  resolvePopularPeriod,
  resolvePopularPeriodOrCurrent,
} from "@/lib/popular-periods";

describe("popular-periods", () => {
  // 2026-12-06T02:00:00Z = 2026-12-06 10:00:00 UTC+8 (Sunday of ISO week 2026-W49)
  const NOW = new Date("2026-12-06T02:00:00.000Z");

  it("computes UTC+8 current periods across midnight boundary", () => {
    // 2026-12-05T16:30:00Z = 2026-12-06 00:30:00 UTC+8
    const afterCstMidnight = new Date("2026-12-05T16:30:00.000Z");
    expect(getCurrentPopularPeriod("day", afterCstMidnight)).toBe("2026-12-06");
    expect(getCurrentPopularPeriod("week", afterCstMidnight)).toBe("2026-W49");
    expect(getCurrentPopularPeriod("month", afterCstMidnight)).toBe("2026-12");

    // 2026-12-05T15:59:59Z = 2026-12-05 23:59:59 UTC+8
    const beforeCstMidnight = new Date("2026-12-05T15:59:59.000Z");
    expect(getCurrentPopularPeriod("day", beforeCstMidnight)).toBe("2026-12-05");
  });

  it("resolves omitted and valid retained historical periods for day (31d), week (91d), and month (366d)", () => {
    const dayCurrent = resolvePopularPeriod("day", undefined, NOW);
    expect(dayCurrent).toEqual({
      ok: true,
      window: "day",
      period: "2026-12-06",
      currentPeriod: "2026-12-06",
      isCurrent: true,
      prevPeriod: "2026-12-05",
      nextPeriod: null,
    });

    const dayYesterday = resolvePopularPeriod("day", "2026-12-05", NOW);
    expect(dayYesterday).toEqual({
      ok: true,
      window: "day",
      period: "2026-12-05",
      currentPeriod: "2026-12-06",
      isCurrent: false,
      prevPeriod: "2026-12-04",
      nextPeriod: "2026-12-06",
    });

    const dayOldest = resolvePopularPeriod("day", "2026-11-06", NOW);
    expect(dayOldest).toEqual({
      ok: true,
      window: "day",
      period: "2026-11-06",
      currentPeriod: "2026-12-06",
      isCurrent: false,
      prevPeriod: null,
      nextPeriod: "2026-11-07",
    });

    const weekLast = resolvePopularPeriod("week", "2026-W48", NOW);
    expect(weekLast).toEqual({
      ok: true,
      window: "week",
      period: "2026-W48",
      currentPeriod: "2026-W49",
      isCurrent: false,
      prevPeriod: "2026-W47",
      nextPeriod: "2026-W49",
    });

    const weekOldest = resolvePopularPeriod("week", "2026-W37", NOW);
    expect(weekOldest).toEqual({
      ok: true,
      window: "week",
      period: "2026-W37",
      currentPeriod: "2026-W49",
      isCurrent: false,
      prevPeriod: null,
      nextPeriod: "2026-W38",
    });

    const monthLast = resolvePopularPeriod("month", "2026-11", NOW);
    expect(monthLast).toEqual({
      ok: true,
      window: "month",
      period: "2026-11",
      currentPeriod: "2026-12",
      isCurrent: false,
      prevPeriod: "2026-10",
      nextPeriod: "2026-12",
    });

    const monthOldest = resolvePopularPeriod("month", "2026-01", NOW);
    expect(monthOldest).toEqual({
      ok: true,
      window: "month",
      period: "2026-01",
      currentPeriod: "2026-12",
      isCurrent: false,
      prevPeriod: null,
      nextPeriod: "2026-02",
    });

    expect(getRetainedPopularPeriods("day", NOW)).toHaveLength(31);
    expect(getRetainedPopularPeriods("week", NOW)).toHaveLength(13);
    expect(getRetainedPopularPeriods("month", NOW)).toHaveLength(12);

    const allDefault = resolvePopularPeriod("all", undefined, NOW);
    expect(allDefault).toEqual({
      ok: true,
      window: "all",
      period: null,
      currentPeriod: null,
      isCurrent: true,
      prevPeriod: null,
      nextPeriod: null,
    });
  });

  it("handles year and 53-week ISO boundaries accurately", () => {
    // 2027-01-04 10:00 UTC+8 is Monday of 2027-W01; 2026 has 53 ISO weeks
    const jan2027 = new Date("2027-01-04T02:00:00.000Z");
    const weekRes = resolvePopularPeriod("week", undefined, jan2027);
    expect(weekRes.ok).toBe(true);
    if (weekRes.ok) {
      expect(weekRes.period).toBe("2027-W01");
      expect(weekRes.prevPeriod).toBe("2026-W53");
    }
    const prevWeekRes = resolvePopularPeriod("week", "2026-W53", jan2027);
    expect(prevWeekRes.ok).toBe(true);

    // 2026-01-01 10:00 UTC+8 -> previous day 2025-12-31, previous month 2025-12
    const jan2026 = new Date("2026-01-01T02:00:00.000Z");
    const dayRes = resolvePopularPeriod("day", "2025-12-31", jan2026);
    expect(dayRes.ok).toBe(true);
    const monthRes = resolvePopularPeriod("month", "2025-12", jan2026);
    expect(monthRes.ok).toBe(true);
  });

  it("rejects malformed formats, nonexistent calendar dates/weeks, future periods, out-of-retention periods, and any period on all window", () => {
    // Unsupported on "all"
    const allWithPeriod = resolvePopularPeriod("all", "2026-12-06", NOW);
    expect(allWithPeriod).toMatchObject({
      ok: false,
      reason: "unsupported_window",
    });

    // Malformed / wrong window format / nonexistent calendar date or ISO week
    for (const [win, bad] of [
      ["day", "2026-12-6"],
      ["day", "2026-02-30"],
      ["day", "2026-13-01"],
      ["day", "2026-W49"],
      ["day", "not-a-date"],
      ["week", "2026-w49"],
      ["week", "2025-W53"],
      ["week", "2026-W00"],
      ["week", "2026-W54"],
      ["week", "2026-12-06"],
      ["month", "2026-13"],
      ["month", "2026-00"],
      ["month", "2026-12-06"],
    ] as const) {
      const res = resolvePopularPeriod(win, bad, NOW);
      expect(res, `${win}:${bad}`).toMatchObject({
        ok: false,
        reason: "invalid_format",
      });
    }

    // Future periods
    expect(resolvePopularPeriod("day", "2026-12-07", NOW)).toMatchObject({
      ok: false,
      reason: "future_period",
    });
    expect(resolvePopularPeriod("week", "2026-W50", NOW)).toMatchObject({
      ok: false,
      reason: "future_period",
    });
    expect(resolvePopularPeriod("month", "2027-01", NOW)).toMatchObject({
      ok: false,
      reason: "future_period",
    });

    // Beyond retention windows (30d / 12w / 11m before current)
    expect(resolvePopularPeriod("day", "2026-11-05", NOW)).toMatchObject({
      ok: false,
      reason: "out_of_retention",
    });
    expect(resolvePopularPeriod("week", "2026-W36", NOW)).toMatchObject({
      ok: false,
      reason: "out_of_retention",
    });
    expect(resolvePopularPeriod("month", "2025-12", NOW)).toMatchObject({
      ok: false,
      reason: "out_of_retention",
    });
  });

  it("falls back safely to current period via resolvePopularPeriodOrCurrent", () => {
    const fallbackDay = resolvePopularPeriodOrCurrent("day", "2099-01-01", NOW);
    expect(fallbackDay).toMatchObject({
      ok: true,
      window: "day",
      period: "2026-12-06",
      isCurrent: true,
    });

    const fallbackAll = resolvePopularPeriodOrCurrent("all", "2026-12-06", NOW);
    expect(fallbackAll).toMatchObject({
      ok: true,
      window: "all",
      period: null,
      isCurrent: true,
    });
  });

  it("omits period in clean URLs for current period and includes period only for historical periods", () => {
    expect(buildPopularHref("day", "2026-12-06", "2026-12-06")).toBe("/popular");
    expect(buildPopularHref("day", "2026-12-05", "2026-12-06")).toBe(
      "/popular?period=2026-12-05"
    );
    expect(buildPopularHref("week", "2026-W49", "2026-W49")).toBe(
      "/popular?window=week"
    );
    expect(buildPopularHref("week", "2026-W48", "2026-W49")).toBe(
      "/popular?window=week&period=2026-W48"
    );
    expect(buildPopularHref("month", "2026-12", "2026-12")).toBe(
      "/popular?window=month"
    );
    expect(buildPopularHref("month", "2026-11", "2026-12")).toBe(
      "/popular?window=month&period=2026-11"
    );
    expect(buildPopularHref("all", null, null)).toBe("/popular?window=all");
  });

  it("formats readable Chinese period labels and empty hints with zero jargon or middot/arrow glyphs", () => {
    const labels = [
      formatPopularPeriodLabel("day", "2026-12-06", NOW),
      formatPopularPeriodLabel("day", "2026-12-05", NOW),
      formatPopularPeriodLabel("week", "2026-W49", NOW),
      formatPopularPeriodLabel("week", "2026-W48", NOW),
      formatPopularPeriodLabel("month", "2026-12", NOW),
      formatPopularPeriodLabel("month", "2026-11", NOW),
    ];

    expect(labels[0]).toBe("今日 12月6日");
    expect(labels[1]).toBe("昨日 12月5日");
    expect(labels[2]).toBe("本周 11/30–12/06");
    expect(labels[3]).toBe("上周 11/23–11/29");
    expect(labels[4]).toBe("本月 2026年12月");
    expect(labels[5]).toBe("上月 2026年11月");

    for (const text of [
      ...labels,
      getPopularEmptyHint("day", true, "2026-12-06", NOW),
      getPopularEmptyHint("day", false, "2026-12-05", NOW),
      getPopularEmptyHint("day", false, "2026-12-01", NOW),
      getPopularEmptyHint("week", false, "2026-W48", NOW),
      getPopularEmptyHint("week", false, "2026-W45", NOW),
      getPopularEmptyHint("month", false, "2026-11", NOW),
      getPopularEmptyHint("month", false, "2026-09", NOW),
      getPopularEmptyHint("all", true),
    ]) {
      expect(text).not.toMatch(/[·→]|Redis|API|Neon|Postgres|数据库|索引|接口/);
    }
    expect(getPopularEmptyHint("day", false, "2026-12-01", NOW)).toBe("该日期暂无上榜数据");
    expect(getPopularEmptyHint("week", false, "2026-W45", NOW)).toBe("该周暂无上榜数据");
    expect(getPopularEmptyHint("month", false, "2026-09", NOW)).toBe("该月暂无上榜数据");
  });

  it("builds a Monday-first calendar month grid with strict selectable bounds", () => {
    const cells = buildDayCalendarMonthGrid(2026, 12, "2026-11-06", "2026-12-06");
    expect(cells.length % 7).toBe(0);
    // 2026-12-01 is Tuesday -> first cell is Monday 2026-11-30
    expect(cells[0]).toEqual({
      dateStr: "2026-11-30",
      day: 30,
      inMonth: false,
      selectable: true,
      isToday: false,
    });
    const todayCell = cells.find((c) => c.dateStr === "2026-12-06");
    expect(todayCell).toEqual({
      dateStr: "2026-12-06",
      day: 6,
      inMonth: true,
      selectable: true,
      isToday: true,
    });
    const tomorrowCell = cells.find((c) => c.dateStr === "2026-12-07");
    expect(tomorrowCell?.selectable).toBe(false);
  });
});
