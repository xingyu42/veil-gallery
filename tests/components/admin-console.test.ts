import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    pathname: "/",
    push: vi.fn(),
    resolveServerAdmin: vi.fn(),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
  };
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

vi.mock("next/navigation", async () => {
  const m = await mocks;
  return {
    usePathname: () => m.pathname,
    useRouter: () => ({ push: m.push }),
    notFound: m.notFound,
  };
});

vi.mock("@/lib/admin-auth", async () => {
  const m = await mocks;
  return {
    resolveServerAdmin: m.resolveServerAdmin,
  };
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

vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-root": "true" }, children),
  Trigger: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("span", { "data-dropdown-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-dropdown-portal": "true" }, children),
  Content: ({
    children,
    align: _align,
    sideOffset: _sideOffset,
    collisionPadding: _collisionPadding,
    ...rest
  }: {
    children?: ReactNode;
    align?: string;
    sideOffset?: number;
    collisionPadding?: number;
    [key: string]: unknown;
  }) => {
    void _align;
    void _sideOffset;
    void _collisionPadding;
    return createElement("div", { role: "menu", ...rest }, children);
  },
  Item: ({
    children,
    asChild: _asChild,
    onSelect: _onSelect,
    ...rest
  }: {
    children?: ReactNode;
    asChild?: boolean;
    onSelect?: () => void;
    [key: string]: unknown;
  }) => {
    void _asChild;
    void _onSelect;
    return createElement("div", { role: "menuitem", ...rest }, children);
  },
  Separator: (rest: Record<string, unknown>) => createElement("hr", rest),
}));

import AdminPage, { metadata } from "@/app/admin/page";
import AdminConsole, {
  AdminAuditSection,
  AdminInitialPasswordDialog,
  AdminMobileNavDrawer,
  AdminOverviewSection,
  type AdminDrillDownTarget,
  buildAdminTabUrl,
} from "@/components/AdminConsole";
import { AuthContext, type AuthContextValue } from "@/components/AuthProvider";
import Header from "@/components/Header";
import ModalDialog from "@/components/ModalDialog";

const resolvedMocks = await mocks;

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: true,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const MEMBER_USER: AuthUser = {
  id: 7,
  username: "Alice_01",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeAuthValue(
  overrides: Partial<AuthContextValue> = {}
): AuthContextValue {
  return {
    user: null,
    authenticated: false,
    loading: false,
    emailEnabled: false,
    registrationPaused: false,
    authModalOpen: false,
    authModalTab: "login",
    pendingAction: null,
    openAuthModal: () => {},
    closeAuthModal: () => {},
    setAuthModalTab: () => {},
    refreshSession: async () => null,
    setAuthenticatedUser: () => {},
    logout: async () => true,
    registerPendingActionHandler: () => () => {},
    completeAuthSuccess: async () => {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AdminPage (/admin), AdminConsole & Header stealth link", () => {
  it("calls notFound() on /admin when Visitor or non-admin Member visits, and renders stealth full-viewport shell for admin", async () => {
    expect(metadata.title).toBe("管理后台");
    expect(metadata.robots).toEqual({ index: false, follow: false });

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce(null);
    await expect(
      AdminPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(resolvedMocks.notFound).toHaveBeenCalledTimes(1);

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce(MEMBER_USER);
    await expect(
      AdminPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(resolvedMocks.notFound).toHaveBeenCalledTimes(2);

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce(ADMIN_USER);
    const el = await AdminPage({
      searchParams: Promise.resolve({ tab: ["audit", "overview"] }),
    });
    const html = renderToStaticMarkup(el);
    expect(html).toContain('data-admin-shell="true"');
    expect(html).toContain("管理后台");
    expect(html).toContain("管理台");
    expect(html).toContain("返回前台");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("概览");
    expect(html).toContain("成员与风控");
    expect(html).toContain("内容与榜单");
    expect(html).toContain("操作日志");
    expect(html).toMatch(
      /aria-selected="true"[\s\S]*?<span>操作日志<\/span><\/button>/
    );

    const globalsCss = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(globalsCss).toContain("body:has([data-admin-shell]) > header");
    expect(globalsCss).toContain("body:has([data-admin-shell]) > footer");
  });

  it("renders AdminConsole safely outside AuthProvider/ThemeProvider and manages slim mustChangePassword bar + Radix Dialog", () => {
    const outsideHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: ADMIN_USER,
        initialTab: "overview",
      })
    );
    expect(outsideHtml).toContain("请立即修改初始管理员密码");
    expect(outsideHtml).toContain("立即修改");
    expect(outsideHtml).toContain("切换明暗主题");
    expect(outsideHtml).toContain("刷新数据");
    expect(outsideHtml).toContain("概览");
    expect(outsideHtml).toContain('role="tabpanel"');
    expect(outsideHtml).not.toContain('role="dialog"');

    const openDialogHtml = renderToStaticMarkup(
      createElement(AdminInitialPasswordDialog, {
        open: true,
        currentPassword: "",
        newPassword: "",
        submitting: false,
        error: null,
        onCurrentPasswordChange: () => {},
        onNewPasswordChange: () => {},
        onClose: () => {},
        onSubmit: () => {},
      })
    );
    expect(openDialogHtml).toContain('role="dialog"');
    expect(openDialogHtml).toContain("修改初始管理员密码");
    expect(openDialogHtml).toContain('name="currentPassword"');
    expect(openDialogHtml).toContain('name="newPassword"');
    expect(openDialogHtml).toContain("立即更新密码");

    const standaloneDialogErrorHtml = renderToStaticMarkup(
      createElement(AdminInitialPasswordDialog, {
        open: true,
        currentPassword: "",
        newPassword: "",
        submitting: false,
        error: "密码长度需在 8 到 128 位之间",
        onCurrentPasswordChange: () => {},
        onNewPasswordChange: () => {},
        onClose: () => {},
        onSubmit: () => {},
      })
    );
    expect(standaloneDialogErrorHtml).toContain('role="alert"');
    expect(standaloneDialogErrorHtml).toContain("密码长度需在 8 到 128 位之间");

    const afterChangeHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: { ...ADMIN_USER, mustChangePassword: false },
          }),
        },
        createElement(AdminConsole, {
          initialUser: ADMIN_USER,
          initialTab: "overview",
        })
      )
    );
    expect(afterChangeHtml).not.toContain("请立即修改初始管理员密码");
    expect(afterChangeHtml).not.toContain('role="dialog"');

    const defaultMembersHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: { ...ADMIN_USER, mustChangePassword: false },
        initialTab: "members",
      })
    );
    expect(defaultMembersHtml).toContain("暂停新用户注册");
    expect(defaultMembersHtml).toContain("搜索用户名或邮箱");

    const defaultCatalogHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: { ...ADMIN_USER, mustChangePassword: false },
        initialTab: "catalog",
      })
    );
    expect(defaultCatalogHtml).toContain("图集管理");
    expect(defaultCatalogHtml).toContain("热门榜巡检");
  });

  it("shows 管理后台 entry in Header DropdownMenu ONLY for admin and shows dot when mustChangePassword is true", () => {
    const memberHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            user: MEMBER_USER,
          }),
        },
        createElement(Header)
      )
    );
    expect(memberHtml).toContain("Alice_01");
    expect(memberHtml).not.toContain("管理后台");
    expect(memberHtml).not.toContain('href="/admin"');

    const adminMustChangeHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            user: ADMIN_USER,
          }),
        },
        createElement(Header)
      )
    );
    expect(adminMustChangeHtml).toContain("管理后台");
    expect(adminMustChangeHtml).toContain('href="/admin"');
    expect(adminMustChangeHtml).toContain("需修改初始密码");

    const adminUpdatedHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            user: { ...ADMIN_USER, mustChangePassword: false },
          }),
        },
        createElement(Header)
      )
    );
    expect(adminUpdatedHtml).toContain("管理后台");
    expect(adminUpdatedHtml).toContain('href="/admin"');
    expect(adminUpdatedHtml).not.toContain("需修改初始密码");
  });

  it("renders flush zero-box AdminOverviewSection and AdminAuditSection with health badges, tabular metrics, sync_state, and colgroup audit logs", () => {
    const overviewHtml = renderToStaticMarkup(
      createElement(AdminOverviewSection, {
        overview: {
          checkedAt: "2026-12-06T02:30:00.000Z",
          services: {
            db: { ok: true, configured: true, latencyMs: 12 },
            redis: { ok: false, configured: false, latencyMs: null },
            emailEnabled: true,
            registrationPaused: false,
          },
          metrics: {
            usersTotal: 120,
            usersToday: 5,
            usersDisabled: 2,
            usersVerifiedEmail: 40,
            activeSessions: 18,
            bookmarksTotal: 350,
            likesTotal: 210,
            viewHistoryTotal: 890,
            galleriesDisplayable: 1200,
            galleriesEnriched: 950,
            galleriesHidden: 3,
            tagsTotal: 500,
          },
          syncStates: [
            {
              key: "galleries_cursor",
              updatedAt: "2026-12-06T01:00:00.000Z",
              summary: { total: 1200, maxSyncedId: 4050 },
            },
          ],
          charts: {
            activitySeries: [
              { date: "2026-12-05", users: 2, bookmarks: 6, likes: 4, views: 18 },
              { date: "2026-12-06", users: 5, bookmarks: 11, likes: 9, views: 25 },
            ],
            topCategories: [
              { category: "XingYan", count: 420 },
              { category: "MyGirl", count: 310 },
            ],
            catalogBreakdown: {
              displayableEnriched: 950,
              displayableUnenriched: 250,
              hidden: 3,
            },
          },
        },
        loading: false,
        error: null,
        onRetry: () => {},
      })
    );
    expect(overviewHtml).toContain("Neon Postgres");
    expect(overviewHtml).toContain("12 ms");
    expect(overviewHtml).toContain("Upstash Redis");
    expect(overviewHtml).toContain("未配置");
    expect(overviewHtml).toContain("Resend 邮件");
    expect(overviewHtml).toContain("已启用");
    expect(overviewHtml).toContain("开放注册");
    expect(overviewHtml).toContain("开放中");
    expect(overviewHtml).toContain("tabular-nums");
    expect(overviewHtml).toContain("1,200");
    expect(overviewHtml).toContain("galleries_cursor");
    expect(overviewHtml).toContain("近 14 天活跃趋势");
    expect(overviewHtml).toContain("<svg");
    expect(overviewHtml).toContain("图集富化与可见度");
    expect(overviewHtml).toContain("79.2%");
    expect(overviewHtml).toContain("热门分类分布");
    expect(overviewHtml).toContain("XingYan");
    expect(overviewHtml).toContain("成员质量与互动构成");
    expect(overviewHtml).toContain("<colgroup>");
    expect(overviewHtml).not.toContain("rounded-xl");
    expect(overviewHtml).not.toContain(" · ");

    const auditHtml = renderToStaticMarkup(
      createElement(AdminAuditSection, {
        auditLogs: {
          items: [
            {
              id: 7,
              actorUserId: 1,
              actorUsername: "admin",
              action: "gallery.hide",
              targetType: "gallery",
              targetId: "447",
              summary: "屏蔽图集 #447",
              metadata: {},
              createdAt: "2026-12-06T02:00:00.000Z",
            },
          ],
          total: 25,
          has_next: true,
          next_offset: 24,
        },
        offset: 0,
        loading: false,
        error: null,
        onPageChange: () => {},
        onRetry: () => {},
      })
    );
    expect(auditHtml).toContain("共 25 条");
    expect(auditHtml).toContain("gallery.hide");
    expect(auditHtml).toContain("gallery#447");
    expect(auditHtml).toContain("屏蔽图集 #447");
    expect(auditHtml).toContain("上一页");
    expect(auditHtml).toContain("下一页");
    expect(auditHtml).toContain("<colgroup>");
    expect(auditHtml).not.toContain("rounded-xl");
  });

  it("uses manual refresh only (zero setInterval polling), Radix Tabs + Dialog, and zero rounded-xl card soup in AdminConsole", () => {
    const consoleSrc = readFileSync(
      resolve(process.cwd(), "src/components/AdminConsole.tsx"),
      "utf8"
    );
    expect(consoleSrc).toContain("@radix-ui/react-tabs");
    expect(consoleSrc).toContain("ModalDialog");
    expect(consoleSrc).toContain("/api/admin/overview");
    expect(consoleSrc).toContain("/api/admin/audit-logs");
    expect(consoleSrc).toContain("resolveAdminReturnPath");
    expect(consoleSrc).toContain("href={returnHref}");
    expect(consoleSrc).not.toMatch(/\bsetInterval\b/);
    expect(consoleSrc).not.toMatch(/\bfocus:outline-none\b/);
    expect(consoleSrc).not.toContain("rounded-xl");
    expect(consoleSrc).not.toContain(" · ");

    const headerSrc = readFileSync(
      resolve(process.cwd(), "src/components/Header.tsx"),
      "utf8"
    );
    expect(headerSrc).toContain("saveAdminReturnPath");
  });

  it("renders drillable Overview KPI entries as native non-nested buttons and invokes onDrillDown with target tab and filter", () => {
    const drillCalls: AdminDrillDownTarget[] = [];
    const sampleOverview = {
      checkedAt: "2026-12-06T02:30:00.000Z",
      services: {
        db: { ok: true, configured: true, latencyMs: 12 },
        redis: { ok: true, configured: true, latencyMs: 8 },
        emailEnabled: true,
        registrationPaused: false,
      },
      metrics: {
        usersTotal: 120,
        usersToday: 5,
        usersDisabled: 2,
        usersVerifiedEmail: 40,
        activeSessions: 18,
        bookmarksTotal: 350,
        likesTotal: 210,
        viewHistoryTotal: 890,
        galleriesDisplayable: 1200,
        galleriesEnriched: 950,
        galleriesHidden: 3,
        tagsTotal: 500,
      },
      syncStates: [],
      charts: {
        activitySeries: [],
        topCategories: [],
        catalogBreakdown: {
          displayableEnriched: 950,
          displayableUnenriched: 250,
          hidden: 3,
        },
      },
    };

    const tree = AdminOverviewSection({
      overview: sampleOverview,
      loading: false,
      error: null,
      onRetry: () => {},
      onDrillDown: (target) => drillCalls.push(target),
    });

    const buttons: Array<{ text: string; onClick?: () => void; type?: string }> = [];
    let hasNestedButton = false;

    const collectText = (node: ReactNode): string => {
      if (node === null || node === undefined || typeof node === "boolean") {
        return "";
      }
      if (typeof node === "string" || typeof node === "number") {
        return String(node);
      }
      if (Array.isArray(node)) {
        return node.map(collectText).join("");
      }
      if (isValidElement(node)) {
        const props = node.props as { children?: ReactNode };
        return collectText(props.children);
      }
      return "";
    };

    const walk = (node: ReactNode, insideButton: boolean) => {
      if (node === null || node === undefined || typeof node === "boolean") {
        return;
      }
      if (Array.isArray(node)) {
        for (const child of node) walk(child, insideButton);
        return;
      }
      if (!isValidElement(node)) return;
      const el = node as ReactElement<{
        children?: ReactNode;
        onClick?: () => void;
        type?: string;
      }>;
      const isButton = el.type === "button";
      if (isButton) {
        if (insideButton) hasNestedButton = true;
        buttons.push({
          text: collectText(el.props.children),
          onClick: el.props.onClick,
          type: el.props.type,
        });
      }
      walk(el.props.children, insideButton || isButton);
    };

    walk(tree, false);

    expect(hasNestedButton).toBe(false);

    const findButton = (keyword: string) =>
      buttons.find((b) => b.text.includes(keyword));

    const membersTotalBtn = findButton("成员总数");
    const verifiedBtn = findButton("已验邮箱");
    const disabledBtn = findButton("已停用");
    const displayableBtn = findButton("可展示图集");
    const unenrichedBtn = findButton("待富化");
    const hiddenBtn = findButton("已屏蔽");

    expect(membersTotalBtn?.type).toBe("button");
    expect(verifiedBtn?.type).toBe("button");
    expect(disabledBtn?.type).toBe("button");
    expect(displayableBtn?.type).toBe("button");
    expect(unenrichedBtn?.type).toBe("button");
    expect(hiddenBtn?.type).toBe("button");

    // Non-drillable KPI metrics stay plain display cards (not buttons)
    expect(findButton("收藏总数")).toBeUndefined();
    expect(findButton("有效会话")).toBeUndefined();

    membersTotalBtn?.onClick?.();
    verifiedBtn?.onClick?.();
    disabledBtn?.onClick?.();
    displayableBtn?.onClick?.();
    unenrichedBtn?.onClick?.();
    hiddenBtn?.onClick?.();

    expect(drillCalls).toEqual([
      { tab: "members", filter: "all" },
      { tab: "members", filter: "verified" },
      { tab: "members", filter: "disabled" },
      { tab: "catalog", filter: "all" },
      { tab: "catalog", filter: "unenriched" },
      { tab: "catalog", filter: "hidden" },
    ]);
  });

  it("builds clean /admin URLs with optional filter params and hydrates initial tab/filter from AdminPage searchParams", async () => {
    expect(buildAdminTabUrl("overview")).toBe("/admin");
    expect(buildAdminTabUrl("audit")).toBe("/admin?tab=audit");
    expect(buildAdminTabUrl("members", "all")).toBe("/admin?tab=members");
    expect(buildAdminTabUrl("members", "disabled")).toBe(
      "/admin?tab=members&filter=disabled"
    );
    expect(buildAdminTabUrl("catalog", "all")).toBe("/admin?tab=catalog");
    expect(buildAdminTabUrl("catalog", "hidden")).toBe(
      "/admin?tab=catalog&filter=hidden"
    );
    expect(buildAdminTabUrl("catalog", "unenriched")).toBe(
      "/admin?tab=catalog&filter=unenriched"
    );

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce({
      ...ADMIN_USER,
      mustChangePassword: false,
    });
    const membersFilteredEl = await AdminPage({
      searchParams: Promise.resolve({ tab: "members", filter: "disabled" }),
    });
    const membersFilteredHtml = renderToStaticMarkup(membersFilteredEl);
    expect(membersFilteredHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>已停用<\/button>/
    );
    expect(membersFilteredHtml).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>全部<\/button>/
    );

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce({
      ...ADMIN_USER,
      mustChangePassword: false,
    });
    const catalogFilteredEl = await AdminPage({
      searchParams: Promise.resolve({ tab: "catalog", filter: "hidden" }),
    });
    const catalogFilteredHtml = renderToStaticMarkup(catalogFilteredEl);
    expect(catalogFilteredHtml).toMatch(
      /<button[^>]*aria-pressed="true"[^>]*>已屏蔽<\/button>/
    );
    expect(catalogFilteredHtml).toMatch(
      /<button[^>]*aria-pressed="false"[^>]*>全部<\/button>/
    );
  });

  it("supports ModalDialog placement='left' drawer, desktop collapsible sidebar, mobile hamburger drawer, and Toast migration in AdminConsole", () => {
    const drawerHtml = renderToStaticMarkup(
      createElement(
        ModalDialog,
        {
          open: true,
          onOpenChange: () => {},
          title: "测试抽屉",
          variant: "admin",
          placement: "left",
        },
        createElement("div", null, "抽屉内容")
      )
    );
    expect(drawerHtml).toContain('role="dialog"');
    expect(drawerHtml).toContain('data-placement="left"');
    expect(drawerHtml).toContain("veil-dialog-content");
    expect(drawerHtml).toContain("抽屉内容");

    const mobileDrawerHtml = renderToStaticMarkup(
      createElement(AdminMobileNavDrawer, {
        open: true,
        activeTab: "catalog",
        operatorUsername: "admin",
        returnHref: "/popular",
        overview: null,
        onOpenChange: () => {},
        onSelectTab: () => {},
        onToggleTheme: () => {},
      })
    );
    expect(mobileDrawerHtml).toContain('role="dialog"');
    expect(mobileDrawerHtml).toContain('data-placement="left"');
    expect(mobileDrawerHtml).toContain("概览");
    expect(mobileDrawerHtml).toContain("成员与风控");
    expect(mobileDrawerHtml).toContain("内容与榜单");
    expect(mobileDrawerHtml).toContain("操作日志");
    expect(mobileDrawerHtml).toContain('aria-current="page"');
    expect(mobileDrawerHtml).toContain('href="/popular"');
    expect(mobileDrawerHtml).toContain("返回前台");

    const consoleHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: ADMIN_USER,
        initialTab: "overview",
      })
    );
    expect(consoleHtml).toContain('data-sidebar-collapsed="false"');
    expect(consoleHtml).toContain('aria-label="收起侧栏"');
    expect(consoleHtml).toContain('aria-label="打开导航菜单"');
    // Old cramped 4-column mobile tab bar is retired in favor of hamburger + left drawer
    expect(consoleHtml).not.toContain("grid-cols-4 gap-1 px-3 py-1.5");

    const consoleSrc = readFileSync(
      resolve(process.cwd(), "src/components/AdminConsole.tsx"),
      "utf8"
    );
    expect(consoleSrc).toContain("isSidebarToggleShortcut");
    expect(consoleSrc).toContain("readAdminSidebarCollapsed");
    expect(consoleSrc).toContain("writeAdminSidebarCollapsed");
    expect(consoleSrc).toContain("lg:grid-cols-[64px_minmax(0,1fr)]");
    expect(consoleSrc).toContain('placement="left"');
    // Routine password-updated notice is migrated to sonner toast; no inline pwNotice banner
    expect(consoleSrc).toContain('from "sonner"');
    expect(consoleSrc).not.toContain("pwNotice");
    // Mandatory initial password warning stays inline
    expect(consoleSrc).toContain("请立即修改初始管理员密码");

    const cssSrc = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    expect(cssSrc).toContain('.veil-dialog-content[data-placement="left"]');
  });
});
