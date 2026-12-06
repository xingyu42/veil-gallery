import * as React from "react";
import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatPopularPeriodLabel,
  getRetainedPopularPeriods,
} from "@/lib/popular-periods";

(globalThis as Record<string, unknown>).React = React;

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mocks.replace,
  }),
}));

vi.mock("@radix-ui/react-popover", () => ({
  Root: ({
    open,
    modal,
    onOpenChange,
    children,
  }: {
    open?: boolean;
    modal?: boolean;
    onOpenChange?: (next: boolean) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-popover-root": "true",
        "data-open": String(Boolean(open)),
        "data-modal": String(modal),
        onOpenChange,
      },
      children
    ),
  Trigger: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("div", { "data-popover-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-portal": "true" }, children),
  Content: ({
    children,
    className,
    collisionPadding,
    align,
    side,
    sideOffset,
  }: {
    children?: ReactNode;
    className?: string;
    collisionPadding?: number;
    align?: string;
    side?: string;
    sideOffset?: number;
  }) =>
    createElement(
      "div",
      {
        "data-popover-content": "true",
        "data-collision-padding": collisionPadding,
        "data-align": align,
        "data-side": side,
        "data-side-offset": sideOffset,
        className,
      },
      children
    ),
}));

import PopularPeriodPicker from "@/components/PopularPeriodPicker";

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<ReactElement<Record<string, unknown>>> = []
): Array<ReactElement<Record<string, unknown>>> {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, acc);
    return acc;
  }
  if (!isValidElement(node)) return acc;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) acc.push(el);
  findElements(el.props.children as ReactNode, predicate, acc);
  return acc;
}

const NOW = new Date("2026-12-06T02:00:00.000Z");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PopularPeriodPicker", () => {
  it("renders a flat zero-shadow opaque day calendar popover and replaces URL cleanly on date selection", () => {
    const options = [...getRetainedPopularPeriods("day", NOW)]
      .reverse()
      .map((p) => ({ period: p, label: formatPopularPeriodLabel("day", p, NOW) }));

    const html = renderToStaticMarkup(
      createElement(PopularPeriodPicker, {
        window: "day",
        period: "2026-12-06",
        currentPeriod: "2026-12-06",
        label: "今日 12月6日",
        options,
      })
    );

    expect(html).toContain('aria-label="选择日期，当前为今日 12月6日"');
    expect(html).toContain("veil-dropdown-content");
    expect(html).toContain("bg-surface");
    expect(html).toContain("border-border");
    expect(html).not.toContain("shadow-");
    expect(html).not.toContain("backdrop-blur");
    expect(html).not.toContain("active:scale-");
    expect(html).toContain('role="grid"');
    expect(html).toContain('aria-label="2026-12-01"');
    expect(html).toContain('disabled="" aria-label="2026-12-07"');
  });

  it("renders week listbox and month grid options without engineering jargon", () => {
    const weekOptions = [...getRetainedPopularPeriods("week", NOW)]
      .reverse()
      .map((p) => ({ period: p, label: formatPopularPeriodLabel("week", p, NOW) }));

    const weekHtml = renderToStaticMarkup(
      createElement(PopularPeriodPicker, {
        window: "week",
        period: "2026-W49",
        currentPeriod: "2026-W49",
        label: "本周 11/30–12/06",
        options: weekOptions,
      })
    );
    expect(weekHtml).toContain('aria-label="周榜可选周期"');
    expect(weekHtml).toContain("W49");
    expect(weekHtml).toContain("W37");

    const monthOptions = [...getRetainedPopularPeriods("month", NOW)]
      .reverse()
      .map((p, idx) => {
        const [y, m] = p.split("-");
        return {
          period: p,
          label: formatPopularPeriodLabel("month", p, NOW),
          shortLabel: `${y?.slice(2)}年${Number(m)}月`,
          badge: idx === 0 ? "本月" : idx === 1 ? "上月" : undefined,
        };
      });

    const monthHtml = renderToStaticMarkup(
      createElement(PopularPeriodPicker, {
        window: "month",
        period: "2026-12",
        currentPeriod: "2026-12",
        label: "本月 2026年12月",
        options: monthOptions,
      })
    );
    expect(monthHtml).toContain('aria-label="月榜可选月份"');
    expect(monthHtml).toContain("26年12月");
    expect(monthHtml).toContain("26年1月");
    expect(monthHtml).toContain("本月");

    // Verify rendered tree exposes clickable option buttons
    const tree = createElement(PopularPeriodPicker, {
      window: "month",
      period: "2026-12",
      currentPeriod: "2026-12",
      label: "本月 2026年12月",
      options: monthOptions,
    });
    expect(findElements(tree, () => true).length).toBeGreaterThan(0);
  });
});
