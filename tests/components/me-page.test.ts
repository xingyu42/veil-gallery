import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import type { GalleryListItem } from "@/lib/types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    prefetch?: boolean;
    [key: string]: unknown;
  }) => {
    void _prefetch;
    return createElement("a", { href, ...rest }, children);
  },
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
  Content: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("div", { role: "dialog", ...rest }, children),
  Title: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("h2", rest, children),
  Description: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("p", rest, children),
  Close: ({ children }: { children?: ReactNode }) =>
    createElement("span", { "data-dialog-close": "true" }, children),
}));

import MePage, { metadata } from "@/app/me/page";
import { AuthContext, type AuthContextValue } from "@/components/AuthProvider";
import GalleryCard from "@/components/GalleryCard";
import MasonryGrid from "@/components/MasonryGrid";
import MeClient from "@/components/MeClient";
import {
  ClearHistoryDialog,
} from "@/components/MeClient";
import {
  DeleteAccountDialog,
  MeSettingsPanel,
  UnbindEmailDialog,
} from "@/components/MeSettingsPanel";

await mocks;

const SAMPLE_GALLERY: GalleryListItem = {
  id: 447,
  title: "[XingYan星颜社] Vol.447 Model",
  series_number: "Vol.447",
  category: "XingYan星颜社",
  image_count: 70,
  uploaded_images: 70,
  status: "ready",
  updated_at: "2026-10-10T12:00:00.000Z",
  cover: {
    image_id: 9001,
    width: 1200,
    height: 1800,
    orientation: "portrait",
  },
};

const MEMBER_USER: AuthUser = {
  id: 7,
  username: "Alice_01",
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

describe("MePage (/me) & MeClient", () => {
  it("renders Visitor sign-in fallback cleanly during SSR without AuthProvider and normalizes ?tab= params", async () => {
    expect(metadata.title).toBe("个人中心");

    const defaultEl = await MePage({ searchParams: Promise.resolve({}) });
    const defaultHtml = renderToStaticMarkup(defaultEl);
    expect(defaultHtml).toContain("登录后查看个人收藏、喜欢与观看历史");
    expect(defaultHtml).toContain("登录");
    expect(defaultHtml).toContain("注册");

    for (const tab of ["bookmarks", "likes", "history", "settings"] as const) {
      const el = await MePage({
        searchParams: Promise.resolve({ tab }),
      });
      const child = (el as unknown as { props: { children: { props: { initialTab: string } } } })
        .props.children;
      expect(child.props.initialTab).toBe(tab);
    }

    const invalidEl = await MePage({
      searchParams: Promise.resolve({ tab: "invalid" }),
    });
    const invalidChild = (
      invalidEl as unknown as { props: { children: { props: { initialTab: string } } } }
    ).props.children;
    expect(invalidChild.props.initialTab).toBe("bookmarks");

    const duplicateEl = await MePage({
      searchParams: Promise.resolve({ tab: ["likes", "settings"] }),
    });
    const duplicateChild = (
      duplicateEl as unknown as { props: { children: { props: { initialTab: string } } } }
    ).props.children;
    expect(duplicateChild.props.initialTab).toBe("likes");
  });

  it("renders a subtle loading skeleton while auth is loading and a calm sign-in card when unauthenticated", () => {
    const loadingHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeAuthValue({ authenticated: false, loading: true }) },
        createElement(MeClient, { initialTab: "bookmarks" })
      )
    );
    expect(loadingHtml).toContain('role="status"');
    expect(loadingHtml).toContain("正在加载个人中心");
    expect(loadingHtml).not.toContain('role="tablist"');

    const visitorHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: makeAuthValue({ authenticated: false, loading: false }) },
        createElement(MeClient, { initialTab: "likes" })
      )
    );
    expect(visitorHtml).toContain("登录后查看个人收藏、喜欢与观看历史");
    expect(visitorHtml).toContain(">登录<");
    expect(visitorHtml).toContain(">注册<");
    expect(visitorHtml).not.toContain('role="tablist"');
  });

  it("renders Radix Tabs with borderless underline triggers and activates the requested initialTab for Members", () => {
    const html = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: MEMBER_USER,
          }),
        },
        createElement(MeClient, { initialTab: "likes" })
      )
    );

    expect(html).toContain('role="tablist"');
    expect(html).toContain("我的收藏");
    expect(html).toContain("赞过的图集");
    expect(html).toContain("观看历史");
    expect(html).toContain("账号设置");
    expect(html).toContain('role="tab"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toMatch(/aria-selected="true"[^>]*>赞过的图集/);
  });

  it("renders optional GalleryCard/MasonryGrid itemAction as z-20 sibling buttons never nested in Link, keeping default cards uncluttered", () => {
    const defaultHtml = renderToStaticMarkup(
      createElement(GalleryCard, { gallery: SAMPLE_GALLERY })
    );
    expect(defaultHtml).not.toContain("取消喜欢");
    expect(defaultHtml).not.toContain("移除记录");

    const unlikeHtml = renderToStaticMarkup(
      createElement(MasonryGrid, {
        items: [SAMPLE_GALLERY],
        itemAction: {
          kind: "unlike",
          label: "取消喜欢",
          onTrigger: () => {},
        },
      } as unknown as Parameters<typeof MasonryGrid>[0])
    );
    expect(unlikeHtml).toContain('aria-label="取消喜欢 [XingYan星颜社] Model"');
    expect(unlikeHtml).toContain("z-20");
    // Must never nest <button> inside <a href="/gallery/447">
    const linkMatch = unlikeHtml.match(/<a\s+href="\/gallery\/447"[^>]*>[\s\S]*?<\/a>/);
    expect(linkMatch).not.toBeNull();
    expect(linkMatch![0]).not.toContain("<button");
  });

  it("renders initial loading state inside bookmarks and likes tabs cleanly", () => {
    const bookmarksHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: MEMBER_USER,
          }),
        },
        createElement(MeClient, { initialTab: "bookmarks" })
      )
    );
    expect(bookmarksHtml).toContain("我的收藏");
    expect(bookmarksHtml).toContain('role="tabpanel"');

    const likesHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: MEMBER_USER,
          }),
        },
        createElement(MeClient, { initialTab: "likes" })
      )
    );
    expect(likesHtml).toContain("赞过的图集");
    expect(likesHtml).toContain('role="tabpanel"');
  });

  it("renders history tab with Radix Switch, paused note, clear button, remove itemAction, and zero image progress", () => {
    const removeHtml = renderToStaticMarkup(
      createElement(MasonryGrid, {
        items: [SAMPLE_GALLERY],
        itemAction: {
          kind: "remove",
          label: "移除记录",
          onTrigger: () => {},
        },
      })
    );
    expect(removeHtml).toContain('aria-label="移除记录 [XingYan星颜社] Model"');
    expect(removeHtml).toContain("z-20");

    const activeHistoryHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: { ...MEMBER_USER, historyPaused: false },
          }),
        },
        createElement(MeClient, { initialTab: "history" })
      )
    );
    expect(activeHistoryHtml).toContain('role="switch"');
    expect(activeHistoryHtml).toContain('aria-checked="false"');
    expect(activeHistoryHtml).toContain("暂停记录观看历史");
    expect(activeHistoryHtml).toContain("清空历史");
    expect(activeHistoryHtml).not.toContain("已暂停记录新打开的图集");
    expect(activeHistoryHtml).not.toContain("继续上次");

    const pausedHistoryHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: { ...MEMBER_USER, historyPaused: true },
          }),
        },
        createElement(MeClient, { initialTab: "history" })
      )
    );
    expect(pausedHistoryHtml).toContain('role="switch"');
    expect(pausedHistoryHtml).toContain('aria-checked="true"');
    expect(pausedHistoryHtml).toContain("已暂停记录新打开的图集");
    expect(pausedHistoryHtml).not.toContain("继续上次");

    const clearDialogHtml = renderToStaticMarkup(
      createElement(ClearHistoryDialog, {
        open: true,
        onOpenChange: () => {},
        clearing: false,
        error: null,
        onConfirm: () => {},
      })
    );
    expect(clearDialogHtml).toContain('role="dialog"');
    expect(clearDialogHtml).toContain("清空观看历史");
    expect(clearDialogHtml).toContain("确认清空");
  });

  it("renders settings tab with readonly username, graceful !emailEnabled note, bound/unbound email controls, password change, logout-all, and account deletion dialog", () => {
    const emailDisabledHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            emailEnabled: false,
            user: MEMBER_USER,
          }),
        },
        createElement(MeClient, { initialTab: "settings" })
      )
    );
    expect(emailDisabledHtml).toContain("Alice_01");
    expect(emailDisabledHtml).toContain("2026-10-01");
    expect(emailDisabledHtml).toContain("当前站点暂未开放邮箱绑定与找回密码服务");
    expect(emailDisabledHtml).not.toContain("发送验证码");
    expect(emailDisabledHtml).toContain("修改密码");
    expect(emailDisabledHtml).toContain("全部设备下线");
    expect(emailDisabledHtml).toContain("注销账号");

    const unboundEmailHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            emailEnabled: true,
            user: { ...MEMBER_USER, hasEmail: false, emailMasked: null },
          }),
        },
        createElement(MeSettingsPanel)
      )
    );
    expect(unboundEmailHtml).toContain("绑定邮箱");
    expect(unboundEmailHtml).toContain("发送验证码");
    expect(unboundEmailHtml).not.toContain("解除绑定");

    const boundEmailHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            emailEnabled: true,
            user: {
              ...MEMBER_USER,
              hasEmail: true,
              emailMasked: "al***@qq.com",
            },
          }),
        },
        createElement(MeSettingsPanel)
      )
    );
    expect(boundEmailHtml).toContain("al***@qq.com");
    expect(boundEmailHtml).toContain("更换邮箱");
    expect(boundEmailHtml).toContain("解绑邮箱");

    const deleteDialogHtml = renderToStaticMarkup(
      createElement(DeleteAccountDialog, {
        open: true,
        onOpenChange: () => {},
        onDeleted: () => {},
      })
    );
    expect(deleteDialogHtml).toContain('role="dialog"');
    expect(deleteDialogHtml).toContain("确认注销账号");
    expect(deleteDialogHtml).toContain("不可撤销");
    expect(deleteDialogHtml).toContain("当前密码");
    expect(deleteDialogHtml).toContain('type="checkbox"');
    expect(deleteDialogHtml).not.toMatch(
      /Neon|Postgres|Redis|API|源站|数据库|索引|Cookie|已上传图片|接口/
    );

    const unbindDialogHtml = renderToStaticMarkup(
      createElement(UnbindEmailDialog, {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
        onUnauthorized: () => {},
      })
    );
    expect(unbindDialogHtml).toContain('role="dialog"');
    expect(unbindDialogHtml).toContain("解绑邮箱");
    expect(unbindDialogHtml).toContain("确认解绑");
    expect(unbindDialogHtml).not.toMatch(
      /Neon|Postgres|Redis|API|源站|数据库|索引|Cookie|已上传图片|接口/
    );
  });
});
