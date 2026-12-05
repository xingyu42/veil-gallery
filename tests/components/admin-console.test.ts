import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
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
    ...rest
  }: {
    children?: ReactNode;
    align?: string;
    sideOffset?: number;
    [key: string]: unknown;
  }) => {
    void _align;
    void _sideOffset;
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
  AdminOverviewSection,
} from "@/components/AdminConsole";
import { AuthContext, type AuthContextValue } from "@/components/AuthProvider";
import Header from "@/components/Header";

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
  it("calls notFound() on /admin when Visitor or non-admin Member visits, and renders AdminConsole for admin with normalized tab", async () => {
    expect(metadata.title).toBe("管理后台");
    expect(metadata.robots).toEqual({ index: false, follow: false });

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce(null);
    await expect(
      AdminPage({ searchParams: Promise.resolve({}) })
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(resolvedMocks.notFound).toHaveBeenCalledTimes(1);

    resolvedMocks.resolveServerAdmin.mockResolvedValueOnce(ADMIN_USER);
    const el = await AdminPage({
      searchParams: Promise.resolve({ tab: ["audit", "overview"] }),
    });
    const html = renderToStaticMarkup(el);
    expect(html).toContain("管理后台");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("概览");
    expect(html).toContain("成员与风控");
    expect(html).toContain("内容与榜单");
    expect(html).toContain("操作日志");
    expect(html).toMatch(/aria-selected="true"[^>]*>操作日志/);
  });

  it("renders AdminConsole safely outside AuthProvider and toggles mustChangePassword banner reactively", () => {
    // Outside AuthProvider -> falls back to initialUser
    const outsideHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: ADMIN_USER,
        initialTab: "overview",
      })
    );
    expect(outsideHtml).toContain("请立即修改初始管理员密码");
    expect(outsideHtml).toContain('name="currentPassword"');
    expect(outsideHtml).toContain('name="newPassword"');
    expect(outsideHtml).toContain("刷新数据");
    expect(outsideHtml).toContain("概览");
    expect(outsideHtml).toContain('role="tabpanel"');

    // Inside AuthProvider after password change -> authUser.mustChangePassword=false hides banner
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
          membersSlot: createElement("div", null, "CUSTOM_MEMBERS_SLOT"),
          catalogSlot: createElement("div", null, "CUSTOM_CATALOG_SLOT"),
        })
      )
    );
    expect(afterChangeHtml).not.toContain("请立即修改初始管理员密码");

    // Slot mounting for Ticket 02 & 03
    const membersHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: { ...ADMIN_USER, mustChangePassword: false },
        initialTab: "members",
        membersSlot: createElement("div", null, "CUSTOM_MEMBERS_SLOT"),
      })
    );
    expect(membersHtml).toContain("CUSTOM_MEMBERS_SLOT");

    const catalogHtml = renderToStaticMarkup(
      createElement(AdminConsole, {
        initialUser: { ...ADMIN_USER, mustChangePassword: false },
        initialTab: "catalog",
        catalogSlot: createElement("div", null, "CUSTOM_CATALOG_SLOT"),
      })
    );
    expect(catalogHtml).toContain("CUSTOM_CATALOG_SLOT");

    // Default catalog tab mounts AdminCatalogTab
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

  it("renders AdminOverviewSection and AdminAuditSection with health badges, tabular metrics, sync_state, and paginated audit logs", () => {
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
  });

  it("uses manual refresh only (zero setInterval polling) and Radix Tabs in AdminConsole", () => {
    const consoleSrc = readFileSync(
      resolve(process.cwd(), "src/components/AdminConsole.tsx"),
      "utf8"
    );
    expect(consoleSrc).toContain("@radix-ui/react-tabs");
    expect(consoleSrc).toContain("PasswordInput");
    expect(consoleSrc).toContain("AdminStatusPill");
    expect(consoleSrc).toContain("@/lib/admin-client");
    expect(consoleSrc).not.toMatch(/\bfunction\s+StatusPill\b/);
    expect(consoleSrc).not.toMatch(/\bfunction\s+fetchAdminJson\b/);
    expect(consoleSrc).not.toMatch(/\bfunction\s+formatDateTime\b/);
    expect(consoleSrc).toContain("/api/admin/overview");
    expect(consoleSrc).toContain("/api/admin/audit-logs");
    expect(consoleSrc).toContain("changeMePassword");
    expect(consoleSrc).not.toMatch(/\bsetInterval\b/);
  });
});
