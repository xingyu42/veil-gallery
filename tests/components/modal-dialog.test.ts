import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
});

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({
    open,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      { "data-dialog-root": "true", "data-open": String(Boolean(open)) },
      open ? children : null
    ),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dialog-portal": "true" }, children),
  Overlay: ({ className }: { className?: string }) =>
    createElement("div", { "data-dialog-overlay": "true", className }),
  Content: ({
    children,
    className,
    ...rest
  }: {
    children?: ReactNode;
    className?: string;
    [key: string]: unknown;
  }) =>
    createElement(
      "div",
      { role: "dialog", "aria-modal": "true", className, ...rest },
      children
    ),
  Title: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) => createElement("h2", { className }, children),
  Description: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
  }) => createElement("p", { className }, children),
  Close: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("span", { "data-dialog-close": "true" }, children),
}));

import ModalDialog from "@/components/ModalDialog";

describe("ModalDialog placement variants (center / bottom / left)", () => {
  it("defaults to centered modal placement while preserving existing dialog structure", () => {
    const html = renderToStaticMarkup(
      ModalDialog({
        open: true,
        onOpenChange: () => {},
        title: "账号登录",
        description: "请输入账号信息",
        children: createElement("div", null, "表单内容"),
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain('data-placement="center"');
    expect(html).toContain("veil-dialog-content");
    expect(html).toContain("max-w-sm");
    expect(html).toContain("账号登录");
    expect(html).toContain("请输入账号信息");
    expect(html).toContain('aria-label="关闭窗口"');
  });

  it("renders bottom drawer variant with opaque bg-surface, safe-area inset, and zero heavy shadows or backdrop-blur on the sheet", () => {
    const html = renderToStaticMarkup(
      ModalDialog({
        open: true,
        onOpenChange: () => {},
        placement: "bottom",
        title: "全部分类",
        closeLabel: "关闭分类面板",
        children: createElement("div", null, "分类列表"),
      })
    );

    const dialogTagMatch = html.match(/<div[^>]*role="dialog"[^>]*>/);
    expect(dialogTagMatch).not.toBeNull();
    const dialogTag = dialogTagMatch![0];

    expect(dialogTag).toContain('data-placement="bottom"');
    expect(dialogTag).toContain("veil-dialog-content");
    expect(dialogTag).toContain("bg-surface");
    expect(dialogTag).toContain("border-t");
    expect(dialogTag).toContain("border-border");
    expect(dialogTag).toContain("env(safe-area-inset-bottom)");
    expect(dialogTag).not.toContain("backdrop-blur");
    expect(dialogTag).not.toMatch(/\bshadow-(?:md|lg|xl|2xl)\b/);
    expect(dialogTag).not.toContain("shadow-black/");
    expect(html).toContain('aria-label="关闭分类面板"');
    expect(html).toContain("分类列表");
  });

  it("supports extensible left drawer placement with opaque bg-surface and zero heavy shadows", () => {
    const html = renderToStaticMarkup(
      ModalDialog({
        open: true,
        onOpenChange: () => {},
        placement: "left",
        title: "导航菜单",
        children: createElement("div", null, "侧栏内容"),
      })
    );

    const dialogTagMatch = html.match(/<div[^>]*role="dialog"[^>]*>/);
    expect(dialogTagMatch).not.toBeNull();
    const dialogTag = dialogTagMatch![0];

    expect(dialogTag).toContain('data-placement="left"');
    expect(dialogTag).toContain("veil-dialog-content");
    expect(dialogTag).toContain("bg-surface");
    expect(dialogTag).toContain("border-r");
    expect(dialogTag).toContain("border-border");
    expect(dialogTag).toContain("env(safe-area-inset-bottom)");
    expect(dialogTag).not.toContain("backdrop-blur");
    expect(dialogTag).not.toMatch(/\bshadow-(?:md|lg|xl|2xl)\b/);
  });

  it("wires popover transform-origin, drawer motion, and reduced-motion fade fallback in globals.css without touching html overflow", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );

    expect(css).toContain("--radix-popover-content-transform-origin");
    expect(css).toContain('.veil-dialog-content[data-placement="bottom"]');
    expect(css).toContain('.veil-dialog-content[data-placement="left"]');
    expect(css).toContain("veil-sheet-bottom-in");
    expect(css).toContain("veil-sheet-bottom-out");
    expect(css).toContain("veil-sheet-left-in");
    expect(css).toContain("veil-sheet-left-out");

    const htmlRuleMatch = css.match(/\nhtml\s*\{([^}]*)\}/);
    expect(htmlRuleMatch?.[1]).toBeDefined();
    expect(htmlRuleMatch?.[1]).not.toMatch(/overflow(?:-x|-y)?\s*:/);

    const reducedMotionMatch = css.match(
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)\s*\{([\s\S]*)\}\s*$/
    );
    expect(reducedMotionMatch?.[1]).toBeDefined();
    expect(reducedMotionMatch![1]).toContain('.veil-dialog-content[data-placement="bottom"][data-state="open"]');
    expect(reducedMotionMatch![1]).toContain('.veil-dialog-content[data-placement="left"][data-state="open"]');
  });
});
