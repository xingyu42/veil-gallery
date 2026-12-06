import * as React from "react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PopularPage as PopularPageData } from "@/lib/gallery-views";

(globalThis as Record<string, unknown>).React = React;

const mocks = vi.hoisted(() => ({
  getPopularGalleries: vi.fn(),
  recordedLinks: [] as Array<{ href: string; replace?: boolean; text: string }>,
}));

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement(node)) {
    return extractText((node.props as { children?: ReactNode }).children);
  }
  return "";
}

vi.mock("next/link", () => ({
  default: ({
    href,
    replace,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    replace?: boolean;
    children?: ReactNode;
    prefetch?: boolean;
    [key: string]: unknown;
  }) => {
    void _prefetch;
    mocks.recordedLinks.push({
      href,
      replace,
      text: extractText(children).trim(),
    });
    return createElement(
      "a",
      {
        href,
        "data-replace": replace ? "true" : "false",
        ...rest,
      },
      children
    );
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
  }),
}));

vi.mock("@/lib/gallery-views", () => ({
  getPopularGalleries: mocks.getPopularGalleries,
}));

vi.mock("@/components/InfinitePopular", () => ({
  default: (props: {
    window: string;
    period?: string;
    initial: PopularPageData;
  }) =>
    createElement("div", {
      "data-testid": "infinite-popular",
      "data-window": props.window,
      "data-period": props.period ?? "",
      "data-count": String(props.initial.items.length),
    }),
}));

import PopularPage from "@/app/popular/page";

function makePageData(count = 2): PopularPageData {
  return {
    items: Array.from({ length: count }, (_, idx) => ({
      id: 500 + idx,
      title: `[Brand] Vol.${500 + idx} Model ${idx + 1}`,
      series_number: `Vol.${500 + idx}`,
      category: "Brand",
      image_count: 30,
      status: "active",
      updated_at: "2026-12-06T00:00:00.000Z",
      cover: {
        image_id: 9500 + idx,
        width: 1200,
        height: 1600,
        orientation: "portrait",
      },
    })),
    total: count,
    next_offset: count,
    has_next: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordedLinks.length = 0;
  vi.useFakeTimers();
  // 2026-12-06 10:00:00 UTC+8 (2026-W49, 2026-12)
  vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));
  mocks.getPopularGalleries.mockResolvedValue(makePageData(2));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PopularPage (/popular)", () => {
  it("renders all 4 window tabs with replace=true and mobile horizontal non-wrapping scroll", async () => {
    const el = await PopularPage({
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(el);

    const windowTabs = mocks.recordedLinks.filter((l) =>
      ["今日", "本周", "本月", "总榜"].includes(l.text)
    );
    expect(windowTabs).toEqual([
      { href: "/popular", replace: true, text: "今日" },
      { href: "/popular?window=week", replace: true, text: "本周" },
      { href: "/popular?window=month", replace: true, text: "本月" },
      { href: "/popular?window=all", replace: true, text: "总榜" },
    ]);

    expect(html).toMatch(
      /<nav[^>]*aria-label="热门榜单周期"[^>]*class="[^"]*\boverflow-x-auto\b[^"]*\bwhitespace-nowrap\b[^"]*"/
    );
  });

  it("shows period stepper on day/week/month with next disabled on current period and clean URLs for stepping", async () => {
    const currentDayEl = await PopularPage({
      searchParams: Promise.resolve({ window: "day" }),
    });
    const currentDayHtml = renderToStaticMarkup(currentDayEl);

    expect(mocks.getPopularGalleries).toHaveBeenCalledWith(
      expect.objectContaining({
        window: "day",
        period: "2026-12-06",
      })
    );
    expect(currentDayHtml).toContain("今日 12月6日");
    expect(currentDayHtml).toContain('data-period="2026-12-06"');

    const prevLink = mocks.recordedLinks.find((l) => l.text === "上一期");
    expect(prevLink).toEqual({
      href: "/popular?period=2026-12-05",
      replace: true,
      text: "上一期",
    });
    // Next must NOT be a clickable link on latest period
    expect(mocks.recordedLinks.find((l) => l.text === "下一期")).toBeUndefined();
    expect(currentDayHtml).toMatch(/aria-disabled="true"[^>]*>.*下一期/);

    // Navigate to historical week (last week)
    mocks.recordedLinks.length = 0;
    const lastWeekEl = await PopularPage({
      searchParams: Promise.resolve({ window: "week", period: "2026-W48" }),
    });
    const lastWeekHtml = renderToStaticMarkup(lastWeekEl);

    expect(mocks.getPopularGalleries).toHaveBeenLastCalledWith(
      expect.objectContaining({
        window: "week",
        period: "2026-W48",
      })
    );
    expect(lastWeekHtml).toContain("上周 11/23–11/29");
    expect(lastWeekHtml).toContain('data-period="2026-W48"');

    // Stepping back to current week omits period to keep URL clean
    const nextWeekLink = mocks.recordedLinks.find((l) => l.text === "下一期");
    expect(nextWeekLink).toEqual({
      href: "/popular?window=week",
      replace: true,
      text: "下一期",
    });
    // Navigate to oldest retained week (12 weeks before 2026-W49 = 2026-W37)
    mocks.recordedLinks.length = 0;
    const oldestWeekEl = await PopularPage({
      searchParams: Promise.resolve({ window: "week", period: "2026-W37" }),
    });
    const oldestWeekHtml = renderToStaticMarkup(oldestWeekEl);
    expect(mocks.recordedLinks.find((l) => l.text === "上一期")).toBeUndefined();
    expect(oldestWeekHtml).toMatch(/aria-disabled="true"[^>]*>.*上一期/);
  });

  it("hides period stepper on all-time board and falls back safely to current period on invalid/future/expired period", async () => {
    const allEl = await PopularPage({
      searchParams: Promise.resolve({ window: "all", period: "2026-12-05" }),
    });
    const allHtml = renderToStaticMarkup(allEl);
    expect(mocks.getPopularGalleries).toHaveBeenCalledWith(
      expect.objectContaining({
        window: "all",
        period: null,
      })
    );
    expect(allHtml).not.toContain('aria-label="历史周期切换"');

    const invalidMonthEl = await PopularPage({
      searchParams: Promise.resolve({ window: "month", period: "2099-05" }),
    });
    const invalidMonthHtml = renderToStaticMarkup(invalidMonthEl);
    expect(mocks.getPopularGalleries).toHaveBeenLastCalledWith(
      expect.objectContaining({
        window: "month",
        period: "2026-12",
      })
    );
    expect(invalidMonthHtml).toContain("本月 2026年12月");
    expect(invalidMonthHtml).toContain('data-period="2026-12"');

    const expiredDayEl = await PopularPage({
      searchParams: Promise.resolve({ window: "day", period: "2026-11-01" }),
    });
    const expiredDayHtml = renderToStaticMarkup(expiredDayEl);
    expect(mocks.getPopularGalleries).toHaveBeenLastCalledWith(
      expect.objectContaining({
        window: "day",
        period: "2026-12-06",
      })
    );
    expect(expiredDayHtml).toContain("今日 12月6日");
  });

  it("renders historical empty hint with a clean replace link back to the current period", async () => {
    mocks.getPopularGalleries.mockResolvedValueOnce(makePageData(0));

    const el = await PopularPage({
      searchParams: Promise.resolve({ window: "day", period: "2026-12-05" }),
    });
    const html = renderToStaticMarkup(el);

    expect(html).toContain("昨日暂无上榜数据");
    expect(mocks.recordedLinks).toContainEqual({
      href: "/popular",
      replace: true,
      text: "查看本期榜单",
    });
  });

  it("remounts InfinitePopular with a distinct React key whenever window or period changes", async () => {
    const findInfiniteKey = (node: ReactNode): string | null => {
      if (!node) return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const hit = findInfiniteKey(child);
          if (hit !== null) return hit;
        }
        return null;
      }
      if (!React.isValidElement(node)) return null;
      const props = node.props as { window?: string; children?: ReactNode };
      if (typeof props.window === "string" && node.key !== null) {
        return String(node.key);
      }
      return findInfiniteKey(props.children);
    };

    const dayEl = await PopularPage({
      searchParams: Promise.resolve({ window: "day" }),
    });
    const weekEl = await PopularPage({
      searchParams: Promise.resolve({ window: "week", period: "2026-W48" }),
    });

    expect(findInfiniteKey(dayEl)).toBe("day:2026-12-06");
    expect(findInfiniteKey(weekEl)).toBe("week:2026-W48");
  });
});
