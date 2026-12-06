import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  AdminActivityTrendChart,
  AdminCatalogCoverageCard,
  AdminCategoryBreakdownChart,
  AdminMemberHealthCard,
} from "@/components/AdminOverviewCharts";

(globalThis as Record<string, unknown>).React = React;

const SAMPLE_METRICS = {
  usersTotal: 120,
  usersToday: 5,
  usersDisabled: 3,
  usersVerifiedEmail: 48,
  activeSessions: 18,
  bookmarksTotal: 350,
  likesTotal: 210,
  viewHistoryTotal: 890,
  galleriesDisplayable: 1200,
  galleriesEnriched: 960,
  galleriesHidden: 6,
  tagsTotal: 500,
};

describe("AdminOverviewCharts", () => {
  it("renders AdminActivityTrendChart with SVG geometry, peak callout, and zero NaN for populated and empty series", () => {
    const populatedHtml = renderToStaticMarkup(
      createElement(AdminActivityTrendChart, {
        series: [
          { date: "2026-12-04", users: 1, bookmarks: 3, likes: 2, views: 10 },
          { date: "2026-12-05", users: 2, bookmarks: 5, likes: 4, views: 16 },
          { date: "2026-12-06", users: 0, bookmarks: 4, likes: 6, views: 12 },
        ],
      })
    );

    expect(populatedHtml).toContain("近 14 天活跃趋势");
    expect(populatedHtml).toContain("单日峰值 12-05");
    expect(populatedHtml).toContain("<svg");
    expect(populatedHtml).toContain("tabular-nums");
    expect(populatedHtml).toContain("2026-12-06");
    expect(populatedHtml).not.toContain("rounded-xl");
    expect(populatedHtml).not.toContain("NaN");
    expect(populatedHtml).not.toContain("Infinity");

    const emptyHtml = renderToStaticMarkup(
      createElement(AdminActivityTrendChart, {
        series: [
          { date: "2026-12-05", users: 0, bookmarks: 0, likes: 0, views: 0 },
          { date: "2026-12-06", users: 0, bookmarks: 0, likes: 0, views: 0 },
        ],
      })
    );
    expect(emptyHtml).toContain("近 14 天暂无成员与互动记录");
    expect(emptyHtml).not.toContain("单日峰值");
    expect(emptyHtml).not.toContain("NaN");
  });

  it("renders flush zero-box catalog coverage, top categories, and member health sections cleanly", () => {
    const coverageHtml = renderToStaticMarkup(
      createElement(AdminCatalogCoverageCard, {
        metrics: SAMPLE_METRICS,
        breakdown: {
          displayableEnriched: 960,
          displayableUnenriched: 240,
          hidden: 6,
        },
      })
    );
    expect(coverageHtml).toContain("图集富化与可见度");
    expect(coverageHtml).toContain("80.0%");
    expect(coverageHtml).toContain("1,206");
    expect(coverageHtml).toContain("500");
    expect(coverageHtml).not.toContain("rounded-xl");

    const categoriesHtml = renderToStaticMarkup(
      createElement(AdminCategoryBreakdownChart, {
        categories: [
          { category: "XingYan", count: 420 },
          { category: "MyGirl", count: 280 },
        ],
        displayableTotal: 1200,
      })
    );
    expect(categoriesHtml).toContain("热门分类分布");
    expect(categoriesHtml).toContain("XingYan");
    expect(categoriesHtml).toContain("35.0%");
    expect(categoriesHtml).not.toContain("rounded-xl");

    const emptyCategoriesHtml = renderToStaticMarkup(
      createElement(AdminCategoryBreakdownChart, {
        categories: [],
        displayableTotal: 0,
      })
    );
    expect(emptyCategoriesHtml).toContain("暂无分类统计数据");

    const healthHtml = renderToStaticMarkup(
      createElement(AdminMemberHealthCard, {
        metrics: SAMPLE_METRICS,
      })
    );
    expect(healthHtml).toContain("成员质量与互动构成");
    expect(healthHtml).toContain("40.0%");
    expect(healthHtml).toContain("97.5%");
    expect(healthHtml).toContain("1,450");
    expect(healthHtml).not.toContain("rounded-xl");
  });

  it("stays free of setInterval, focus:outline-none, rounded-xl, and middle-dots", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/AdminOverviewCharts.tsx"),
      "utf8"
    );
    expect(src.startsWith('"use client";')).toBe(true);
    expect(src).not.toMatch(/\bsetInterval\b/);
    expect(src).not.toMatch(/\bfocus:outline-none\b/);
    expect(src).not.toContain("rounded-xl");
    expect(src).not.toContain(" · ");
  });

  it("renders native drill-down buttons for unenriched and hidden segments and forwards selected filters", () => {
    const selected: string[] = [];
    const props = {
      metrics: SAMPLE_METRICS,
      breakdown: {
        displayableEnriched: 960,
        displayableUnenriched: 240,
        hidden: 6,
      },
      onSelectGalleryFilter: (filter: string) => {
        selected.push(filter);
      },
    };
    const html = renderToStaticMarkup(createElement(AdminCatalogCoverageCard, props));
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>[\s\S]*?待富化可展示[\s\S]*?<\/button>/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>[\s\S]*?已屏蔽图集[\s\S]*?<\/button>/);

    const tree = AdminCatalogCoverageCard(props);
    const clickButtons = (node: ReactNode) => {
      if (node === null || node === undefined || typeof node === "boolean") return;
      if (Array.isArray(node)) {
        for (const child of node) clickButtons(child);
        return;
      }
      if (!isValidElement(node)) return;
      const el = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
      if (el.type === "button") {
        el.props.onClick?.();
      }
      clickButtons(el.props.children);
    };
    clickButtons(tree);
    expect(selected).toEqual(["unenriched", "hidden"]);
  });
});
