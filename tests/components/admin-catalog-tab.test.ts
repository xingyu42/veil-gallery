import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog-root": "open" }, children) : null,
  Trigger: ({ children }: { children?: ReactNode }) =>
    createElement("span", { "data-dialog-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dialog-portal": "true" }, children),
  Overlay: ({ ...rest }: Record<string, unknown>) =>
    createElement("div", { "data-dialog-overlay": "true", ...rest }),
  Content: ({
    children,
    ...rest
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("div", { role: "dialog", ...rest }, children),
  Title: ({
    children,
    ...rest
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("h2", rest, children),
  Description: ({
    children,
    ...rest
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("p", rest, children),
  Close: ({ children }: { children?: ReactNode }) =>
    createElement("span", { "data-dialog-close": "true" }, children),
}));

import AdminCatalogTab, {
  AdminBatchHideGalleriesDialog,
  AdminCatalogSection,
  AdminHideGalleryDialog,
  AdminPopularSection,
  AdminRemovePopularDialog,
  getCatalogViewPanels,
} from "@/components/AdminCatalogTab";

await mocks;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AdminCatalogTab", () => {
  it("renders both catalog management and popular board patrol panels cleanly", () => {
    const html = renderToStaticMarkup(createElement(AdminCatalogTab));

    expect(html).toContain("全部视图");
    expect(html).toContain("仅看图集目录");
    expect(html).toContain("仅看热门榜单");

    expect(html).toContain("图集管理");
    expect(html).toContain("全部");
    expect(html).toContain("已屏蔽");
    expect(html).toContain("未富化");
    expect(html).toContain("搜索");

    expect(html).toContain("热门榜巡检");
    expect(html).toContain("今日");
    expect(html).toContain("本周");
    expect(html).toContain("本月");
    expect(html).toContain("总榜");
  });

  it("computes panel visibility cleanly via getCatalogViewPanels across all, galleries, and popular view modes", () => {
    expect(getCatalogViewPanels("all")).toEqual({
      showCatalog: true,
      showPopular: true,
    });
    expect(getCatalogViewPanels("galleries")).toEqual({
      showCatalog: true,
      showPopular: false,
    });
    expect(getCatalogViewPanels("popular")).toEqual({
      showCatalog: false,
      showPopular: true,
    });
  });

  it("renders AdminCatalogSection rows with status pills, colgroup alignment, tabular-nums, and segmented actions", () => {
    const html = renderToStaticMarkup(
      createElement(AdminCatalogSection, {
        galleries: {
          items: [
            {
              id: 447,
              title: "Vol.447 星之迟迟",
              category: "XingYan",
              imageCount: 70,
              uploadedImages: 70,
              coverImageId: 9001,
              likeCount: 15,
              hiddenAt: null,
              enrichedAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
            {
              id: 448,
              title: "Vol.448 Unenriched Hidden",
              category: "MyGirl",
              imageCount: 40,
              uploadedImages: 40,
              coverImageId: 9002,
              likeCount: 2,
              hiddenAt: "2026-12-05T00:00:00.000Z",
              enrichedAt: null,
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          ],
          total: 30,
          has_next: true,
          next_offset: 24,
        },
        filter: "all",
        queryInput: "星之迟迟",
        offset: 0,
        loading: false,
        error: null,
        busyGalleryIds: new Set<number>([447]),
        selectedIds: new Set<number>([447]),
        allSelected: false,
        someSelected: true,
        onToggleItem: () => {},
        onToggleAll: () => {},
        onFilterChange: () => {},
        onQueryInputChange: () => {},
        onSearchSubmit: () => {},
        onResetSearch: () => {},
        onPageChange: () => {},
        onRetry: () => {},
        onRefreshGallery: () => {},
        onOpenHideDialog: () => {},
        onUnhideGallery: () => {},
      })
    );

    expect(html).toContain("<colgroup>");
    expect(html).toContain("table-fixed");
    expect(html).toContain("#447");
    expect(html).toContain("Vol.447 星之迟迟");
    expect(html).toContain("XingYan");
    expect(html).toContain("70/70P");
    expect(html).toContain("已富化");
    expect(html).toContain("未富化");
    expect(html).toContain("已屏蔽");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("刷新元数据");
    expect(html).toContain("屏蔽");
    expect(html).toContain("恢复展示");
    expect(html).toContain("清空");
    expect(html).toContain("上一页");
    expect(html).toContain("下一页");
    expect(html).toContain("共 30 条");
    expect(html).toContain('aria-label="全选当前页图集"');
    expect(html).toContain('aria-label="选择图集 #447"');
    expect(html).toContain('aria-label="选择图集 #448"');
    expect(html).toContain("grid-cols-[1fr_72px]");
    expect(html).toContain("min-w-[860px]");
    expect(html).toContain("admin-sticky-table-wrap");
    expect(html).toContain("admin-sticky-head-row");
    expect(html).toContain("admin-sticky-row");
    expect(html).toContain("sticky right-0");
    expect(html).toContain("admin-sticky-action-cell");
  });

  it("renders AdminPopularSection rows with rank, colgroup alignment, score, likeCount, and segmented actions", () => {
    const html = renderToStaticMarkup(
      createElement(AdminPopularSection, {
        window: "day",
        board: {
          window: "day",
          total: 2,
          items: [
            {
              rank: 1,
              galleryId: 447,
              title: "Vol.447 星之迟迟",
              category: "XingYan",
              coverId: 9001,
              imageCount: 70,
              score: 128,
              likeCount: 15,
              hidden: false,
            },
            {
              rank: 2,
              galleryId: 448,
              title: "Vol.448 Hidden Entry",
              category: null,
              coverId: null,
              imageCount: 40,
              score: 50,
              likeCount: 0,
              hidden: true,
            },
          ],
        },
        loading: false,
        error: null,
        busyGalleryIds: new Set<number>(),
        onWindowChange: () => {},
        onRetry: () => {},
        onOpenRemoveDialog: () => {},
        onRecalibrateLikes: () => {},
      })
    );

    expect(html).toContain("<colgroup>");
    expect(html).toContain("table-fixed");
    expect(html).toContain("共 2 套上榜");
    expect(html).toContain("#1");
    expect(html).toContain("#447");
    expect(html).toContain("128");
    expect(html).toContain("15");
    expect(html).toContain("已屏蔽");
    expect(html).toContain("移出榜单");
    expect(html).toContain("校准赞数");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("grid-cols-2");
    expect(html).toContain("admin-sticky-table-wrap");
    expect(html).toContain("sticky right-0");
    expect(html).toContain("admin-sticky-action-cell");
  });

  it("applies initialFilter immediately when drilled down from Overview KPI", () => {
    const hiddenHtml = renderToStaticMarkup(
      createElement(AdminCatalogTab, { initialFilter: "hidden" })
    );
    expect(hiddenHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>已屏蔽<\/button>/
    );
    expect(hiddenHtml).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>全部<\/button>/
    );

    const unenrichedHtml = renderToStaticMarkup(
      createElement(AdminCatalogTab, { initialFilter: "unenriched" })
    );
    expect(unenrichedHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>未富化<\/button>/
    );
  });

  it("renders Radix dialogs for hiding a gallery with optional reason and removing from popular boards", () => {
    const hideHtml = renderToStaticMarkup(
      createElement(AdminHideGalleryDialog, {
        target: {
          id: 447,
          title: "Vol.447 星之迟迟",
          category: "XingYan",
          imageCount: 70,
          uploadedImages: 70,
          coverImageId: 9001,
          likeCount: 15,
          hiddenAt: null,
          enrichedAt: null,
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        reason: "坏图",
        submitting: false,
        error: null,
        onReasonChange: () => {},
        onOpenChange: () => {},
        onConfirm: () => {},
      })
    );
    expect(hideHtml).toContain('role="dialog"');
    expect(hideHtml).toContain("屏蔽图集 #447");
    expect(hideHtml).toContain('value="坏图"');
    expect(hideHtml).toContain("确认屏蔽");

    const removeHtml = renderToStaticMarkup(
      createElement(AdminRemovePopularDialog, {
        target: {
          rank: 1,
          galleryId: 447,
          title: "Vol.447 星之迟迟",
          category: "XingYan",
          coverId: 9001,
          imageCount: 70,
          score: 128,
          likeCount: 15,
          hidden: false,
        },
        activeWindow: "week",
        submitting: false,
        error: null,
        onOpenChange: () => {},
        onConfirm: () => {},
      })
    );
    expect(removeHtml).toContain('role="dialog"');
    expect(removeHtml).toContain("移出热门榜单 #447");
    expect(removeHtml).toContain("仅移出本周榜");
    expect(removeHtml).toContain("移出全部四个榜单");
  });

  it("uses Radix Dialog, flush zero-box grammar, and manual refresh only (no setInterval)", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/AdminCatalogTab.tsx"),
      "utf8"
    );
    expect(src).toContain("ModalDialog");
    expect(src).toContain("AdminBatchActionBar");
    expect(src).toContain("useShiftRangeSelection");
    expect(src).toContain('from "sonner"');
    expect(src).toContain("/api/admin/galleries");
    expect(src).toContain("/api/admin/popular");
    expect(src).not.toContain("catalogNotice");
    expect(src).not.toContain("popularNotice");
    expect(src).not.toMatch(/\bsetInterval\b/);
    expect(src).not.toMatch(/\bfocus:outline-none\b/);
    expect(src).not.toContain(" · ");
    expect(src).not.toMatch(/\brounded-xl\b|\brounded-full\b/);

    const sectionHtml = renderToStaticMarkup(createElement(AdminCatalogTab));
    expect(sectionHtml).not.toMatch(/<input[^>]*\bfocus:outline-none\b/);
  });

  it("renders AdminBatchHideGalleriesDialog via ModalDialog with eligible count, skipped count, and optional reason", () => {
    const html = renderToStaticMarkup(
      createElement(AdminBatchHideGalleriesDialog, {
        open: true,
        eligibleCount: 3,
        skippedCount: 1,
        reason: "批量清理坏图",
        submitting: false,
        error: null,
        onReasonChange: () => {},
        onOpenChange: () => {},
        onConfirm: () => {},
      })
    );

    expect(html).toContain('role="dialog"');
    expect(html).toContain("批量屏蔽 3 套图集");
    expect(html).toContain("已自动跳过 1 套已屏蔽图集");
    expect(html).toContain('value="批量清理坏图"');
    expect(html).toContain("确认批量屏蔽");
  });
});
