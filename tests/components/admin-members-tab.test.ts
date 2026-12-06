import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AdminUserSummary, AuthUser } from "@/lib/account-types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog-root": "open" }, children) : null,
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

import AdminConsole from "@/components/AdminConsole";
import AdminMembersTab, {
  AdminBatchBanMembersDialog,
  AdminBatchForceLogoutDialog,
  AdminMembersList,
  BanMemberDialog,
  DeleteMemberDialog,
  partitionBatchBanTargets,
  partitionBatchForceLogoutTargets,
} from "@/components/AdminMembersTab";
import { hasHorizontalOverflowRight } from "@/components/AdminStickyTableWrap";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: false,
  hasEmail: true,
  emailMasked: "ad***@example.com",
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const SAMPLE_MEMBERS: AdminUserSummary[] = [
  {
    id: 1,
    username: "admin",
    role: "admin",
    mustChangePassword: false,
    hasEmail: true,
    emailMasked: "ad***@example.com",
    disabledAt: null,
    disabledReason: null,
    historyPaused: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    bookmarkCount: 0,
    likeCount: 0,
    activeSessionCount: 1,
  },
  {
    id: 12,
    username: "Alice_01",
    role: "member",
    mustChangePassword: false,
    hasEmail: true,
    emailMasked: "al***@qq.com",
    disabledAt: null,
    disabledReason: null,
    historyPaused: false,
    createdAt: "2026-11-10T08:00:00.000Z",
    bookmarkCount: 14,
    likeCount: 9,
    activeSessionCount: 2,
  },
  {
    id: 19,
    username: "SpamBot_9",
    role: "member",
    mustChangePassword: false,
    hasEmail: false,
    emailMasked: null,
    disabledAt: "2026-12-05T10:00:00.000Z",
    disabledReason: "异常刷赞",
    historyPaused: true,
    createdAt: "2026-12-04T08:00:00.000Z",
    bookmarkCount: 0,
    likeCount: 35,
    activeSessionCount: 0,
  },
];

describe("AdminMembersTab & AdminConsole integration", () => {
  it("renders registration switch bar, search input, and filter buttons safely outside AuthProvider", () => {
    void mocks;
    const html = renderToStaticMarkup(
      createElement(AdminMembersTab, { currentAdminId: 1 })
    );

    expect(html).toContain('role="switch"');
    expect(html).toContain("暂停新用户注册");
    expect(html).toContain("搜索用户名或邮箱");
    expect(html).toContain("全部");
    expect(html).toContain("已停用");
    expect(html).toContain("已绑邮箱");
  });

  it("renders member summaries with role/status pills, masked email, tabular-nums counts, and protected admin actions", () => {
    const html = renderToStaticMarkup(
      createElement(AdminMembersList, {
        data: {
          items: SAMPLE_MEMBERS,
          total: 25,
          has_next: true,
          next_offset: 24,
        },
        offset: 0,
        pageSize: 24,
        loading: false,
        error: null,
        selfId: 1,
        pendingUserId: null,
        onRetry: () => {},
        onPageChange: () => {},
        onForceLogout: () => {},
        onOpenBan: () => {},
        onUnban: () => {},
        onOpenDelete: () => {},
      })
    );

    expect(html).toContain("Alice_01");
    expect(html).toContain("al***@qq.com");
    expect(html).toContain("SpamBot_9");
    expect(html).toContain("未绑定邮箱");
    expect(html).toContain("异常刷赞");
    expect(html).toContain("管理员");
    expect(html).toContain("成员");
    expect(html).toContain("正常");
    expect(html).toContain("已停用");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("14");
    expect(html).toContain("9");
    expect(html).toContain("2");
    expect(html).toContain("强退");
    expect(html).toContain("停用");
    expect(html).toContain("解封");
    expect(html).toContain("删除");
    expect(html).toContain("上一页");
    expect(html).toContain("下一页");
    expect(html).toContain("共 25 位成员");
  });

  it("renders BanMemberDialog (checked-by-default rollback checkbox) and DeleteMemberDialog", () => {
    const banHtml = renderToStaticMarkup(
      createElement(BanMemberDialog, {
        member: SAMPLE_MEMBERS[1]!,
        submitting: false,
        error: null,
        onClose: () => {},
        onConfirm: () => {},
      })
    );

    expect(banHtml).toContain("停用成员账号");
    expect(banHtml).toContain("Alice_01");
    expect(banHtml).toContain("一并撤销该账号的公开点赞并扣减榜单热度");
    expect(banHtml).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(banHtml).toContain("确认停用");

    const deleteHtml = renderToStaticMarkup(
      createElement(DeleteMemberDialog, {
        member: SAMPLE_MEMBERS[2]!,
        submitting: false,
        error: null,
        onClose: () => {},
        onConfirm: () => {},
      })
    );

    expect(deleteHtml).toContain("永久删除成员账号");
    expect(deleteHtml).toContain("SpamBot_9");
    expect(deleteHtml).toContain("此操作不可撤销");
    expect(deleteHtml).toContain("确认删除");
    expect(banHtml).toContain("h-9");
    expect(banHtml).toContain("rounded-md");
    expect(deleteHtml).toContain("h-9");
    expect(deleteHtml).toContain("rounded-md");
  });

  it("renders flush edge-to-edge table in embedded mode with pixel-aligned 136px action slots", () => {
    const peerAdmin: AdminUserSummary = {
      id: 2,
      username: "ops_lead",
      role: "admin",
      mustChangePassword: false,
      hasEmail: true,
      emailMasked: "op***@example.com",
      disabledAt: null,
      disabledReason: null,
      historyPaused: false,
      createdAt: "2026-10-02T00:00:00.000Z",
      bookmarkCount: 3,
      likeCount: 1,
      activeSessionCount: 1,
    };

    const embeddedHtml = renderToStaticMarkup(
      createElement(AdminMembersList, {
        data: {
          items: [...SAMPLE_MEMBERS, peerAdmin],
          total: 26,
          has_next: false,
          next_offset: 24,
        },
        offset: 0,
        pageSize: 24,
        loading: false,
        error: null,
        selfId: 1,
        pendingUserId: null,
        embedded: true,
        onRetry: () => {},
        onPageChange: () => {},
        onForceLogout: () => {},
        onOpenBan: () => {},
        onUnban: () => {},
        onOpenDelete: () => {},
      })
    );

    expect(embeddedHtml).not.toContain("共 26 位成员");
    expect(embeddedHtml).not.toContain("rounded-lg border border-border bg-surface");
    expect(embeddedHtml).toContain("<colgroup>");
    expect(embeddedHtml).toContain("w-[164px] sm:w-[172px]");
    expect(embeddedHtml).toContain("w-[136px]");
    expect(embeddedHtml).toContain("当前会话");
    expect(embeddedHtml).toContain("ops_lead");
    expect(embeddedHtml).toContain("min-w-[960px]");
    expect(embeddedHtml).toContain("admin-sticky-table-wrap");
    expect(embeddedHtml).toContain('data-surface="background"');
    expect(embeddedHtml).toContain("admin-sticky-head-row");
    expect(embeddedHtml).toContain("admin-sticky-row");
    expect(embeddedHtml).toContain("sticky right-0");
    expect(embeddedHtml).toContain("admin-sticky-action-cell");

    const globalsCss = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(globalsCss).toContain(".admin-sticky-action-cell::before");
    expect(globalsCss).toContain("width: 28px");
    expect(globalsCss).toContain("--admin-row-bg");
    expect(globalsCss).toContain(".admin-sticky-row:hover");
  });

  it("mounts AdminMembersTab inside AdminConsole members tab", () => {
    const mountedHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: ADMIN_USER,
        initialTab: "members",
      })
    );
    expect(mountedHtml).toContain("暂停新用户注册");
    expect(mountedHtml).toContain("搜索用户名或邮箱");
    expect(mountedHtml).not.toContain("成员与风控面板即将接入");
  });

  it("uses Radix Switch/Dialog, zero-box flush layout, and manual refresh only (no setInterval)", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/AdminMembersTab.tsx"),
      "utf8"
    );
    expect(src.startsWith('"use client";')).toBe(true);
    expect(src).toContain("@radix-ui/react-switch");
    expect(src).toContain("ModalDialog");
    expect(src).toContain("AdminBatchActionBar");
    expect(src).toContain("useShiftRangeSelection");
    expect(src).toContain('from "sonner"');
    expect(src).not.toContain("actionNotice");
    expect(src).not.toContain("actionError");
    expect(src).not.toContain("rounded-xl");
    expect(src).not.toContain("focus:outline-none");
    expect(src).not.toContain(" · ");
    expect(src).not.toMatch(/\bsetInterval\b/);
  });

  it("protects self and admin accounts in batch selection checkboxes and target partition helpers", () => {
    const peerAdmin: AdminUserSummary = {
      ...SAMPLE_MEMBERS[0]!,
      id: 2,
      username: "ops_lead",
      role: "admin",
    };
    const members = [...SAMPLE_MEMBERS, peerAdmin];
    const allSelected = new Set([1, 2, 12, 19]);

    // Force-logout excludes self (id=1) but allows peer admin and regular members
    const logoutTargets = partitionBatchForceLogoutTargets(members, allSelected, 1);
    expect(logoutTargets.eligible.map((m) => m.id)).toEqual([12, 19, 2]);
    expect(logoutTargets.skippedSelf).toBe(1);

    // Ban excludes self (id=1), peer admin (id=2), and already disabled member (id=19)
    const banTargets = partitionBatchBanTargets(members, allSelected, 1);
    expect(banTargets.eligible.map((m) => m.id)).toEqual([12]);
    expect(banTargets.skippedProtected).toBe(2);
    expect(banTargets.skippedAlreadyDisabled).toBe(1);

    const listHtml = renderToStaticMarkup(
      createElement(AdminMembersList, {
        data: {
          items: members,
          total: 4,
          has_next: false,
          next_offset: 4,
        },
        offset: 0,
        pageSize: 24,
        loading: false,
        error: null,
        selfId: 1,
        pendingUserId: null,
        selectedIds: new Set([12]),
        allSelected: false,
        someSelected: true,
        onToggleItem: () => {},
        onToggleAll: () => {},
        onRetry: () => {},
        onPageChange: () => {},
        onForceLogout: () => {},
        onOpenBan: () => {},
        onUnban: () => {},
        onOpenDelete: () => {},
      })
    );
    expect(listHtml).toContain('aria-label="全选当前页成员"');
    expect(listHtml).toMatch(
      /<input[^>]*disabled=""[^>]*aria-label="admin（当前账号不可选）"/
    );
    expect(listHtml).toContain('aria-label="选择成员 Alice_01"');

    const batchLogoutHtml = renderToStaticMarkup(
      createElement(AdminBatchForceLogoutDialog, {
        open: true,
        targets: [SAMPLE_MEMBERS[1]!, peerAdmin],
        submitting: false,
        error: null,
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(batchLogoutHtml).toContain('role="dialog"');
    expect(batchLogoutHtml).toContain("批量强制下线 2 位成员");
    expect(batchLogoutHtml).toContain("Alice_01");
    expect(batchLogoutHtml).toContain("确认批量强退");

    const batchBanHtml = renderToStaticMarkup(
      createElement(AdminBatchBanMembersDialog, {
        open: true,
        targets: [SAMPLE_MEMBERS[1]!],
        skippedProtected: 1,
        skippedAlreadyDisabled: 1,
        submitting: false,
        error: null,
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(batchBanHtml).toContain('role="dialog"');
    expect(batchBanHtml).toContain("批量停用 1 位成员");
    expect(batchBanHtml).toContain("已自动跳过 1 位受保护的管理员账号");
    expect(batchBanHtml).toContain("1 位已停用账号");
    expect(batchBanHtml).toContain("一并撤销所选账号的公开点赞并扣减榜单热度");
    expect(batchBanHtml).toContain("确认批量停用");
  });

  it("applies initialFilter immediately when drilled down from Overview KPI", () => {
    const disabledHtml = renderToStaticMarkup(
      createElement(AdminMembersTab, {
        currentAdminId: 1,
        initialFilter: "disabled",
      })
    );
    expect(disabledHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>已停用<\/button>/
    );
    expect(disabledHtml).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>全部<\/button>/
    );

    const verifiedHtml = renderToStaticMarkup(
      createElement(AdminMembersTab, {
        currentAdminId: 1,
        initialFilter: "verified",
      })
    );
    expect(verifiedHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>已绑邮箱<\/button>/
    );
  });

  it("computes right horizontal overflow cleanly across 1024px/1280px scroll positions and DPR subpixel tolerance", () => {
    expect(
      hasHorizontalOverflowRight({
        scrollWidth: 960,
        clientWidth: 804,
        scrollLeft: 0,
      })
    ).toBe(true);
    expect(
      hasHorizontalOverflowRight({
        scrollWidth: 960,
        clientWidth: 804,
        scrollLeft: 100,
      })
    ).toBe(true);
    expect(
      hasHorizontalOverflowRight({
        scrollWidth: 960,
        clientWidth: 804,
        scrollLeft: 155.5,
      })
    ).toBe(false);
    expect(
      hasHorizontalOverflowRight({
        scrollWidth: 960,
        clientWidth: 1060,
        scrollLeft: 0,
      })
    ).toBe(false);
    expect(
      hasHorizontalOverflowRight({
        scrollWidth: Number.NaN,
        clientWidth: 804,
        scrollLeft: 0,
      })
    ).toBe(false);
  });
});
