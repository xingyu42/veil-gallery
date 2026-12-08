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

const hookHarness = vi.hoisted(() => ({
  active: false,
  stateSlots: [] as unknown[],
  pendingSetters: [] as Array<() => void>,
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  effectSlots: [] as Array<{ deps: unknown[] | undefined }>,
  effectCursor: 0,
  pendingEffects: [] as Array<() => void | (() => void)>,
  callbackSlots: [] as Array<{ fn: unknown; deps: unknown[] }>,
  callbackCursor: 0,
  fetchMeCollectionPage: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  (globalThis as Record<string, unknown>).React = original;

  return {
    ...original,
    useState<S>(initial: S | (() => S)) {
      if (!hookHarness.active) {
        return original.useState(initial);
      }
      const idx = hookHarness.stateCursor++;
      if (!(idx in hookHarness.stateSlots)) {
        hookHarness.stateSlots[idx] =
          typeof initial === "function" ? (initial as () => S)() : initial;
      }
      const setState = (next: S | ((prev: S) => S)) => {
        hookHarness.pendingSetters.push(() => {
          const prev = hookHarness.stateSlots[idx] as S;
          hookHarness.stateSlots[idx] =
            typeof next === "function" ? (next as (prev: S) => S)(prev) : next;
        });
      };
      return [hookHarness.stateSlots[idx] as S, setState] as const;
    },
    useRef<T>(initial: T) {
      if (!hookHarness.active) {
        return original.useRef(initial);
      }
      const idx = hookHarness.refCursor++;
      if (!(idx in hookHarness.refSlots)) {
        hookHarness.refSlots[idx] = { current: initial };
      }
      return hookHarness.refSlots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[]
    ) {
      if (!hookHarness.active) {
        return original.useCallback(fn, deps);
      }
      const idx = hookHarness.callbackCursor++;
      const prev = hookHarness.callbackSlots[idx];
      const nextDeps = [...deps];
      if (
        !prev ||
        prev.deps.length !== nextDeps.length ||
        nextDeps.some((d, i) => !Object.is(d, prev.deps[i]))
      ) {
        hookHarness.callbackSlots[idx] = { fn, deps: nextDeps };
      }
      return hookHarness.callbackSlots[idx]!.fn as T;
    },
    useEffect(
      effect: () => void | (() => void),
      deps?: readonly unknown[]
    ) {
      if (!hookHarness.active) {
        return original.useEffect(effect, deps);
      }
      const idx = hookHarness.effectCursor++;
      const prev = hookHarness.effectSlots[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed =
        !prev ||
        !nextDeps ||
        !prev.deps ||
        nextDeps.length !== prev.deps.length ||
        nextDeps.some((d, i) => !Object.is(d, prev.deps![i]));
      hookHarness.effectSlots[idx] = { deps: nextDeps };
      if (changed) {
        hookHarness.pendingEffects.push(effect);
      }
    },
  };
});

vi.mock("@/lib/me-client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/me-client")>();
  return {
    ...original,
    fetchMeCollectionPage: (...args: unknown[]) =>
      hookHarness.fetchMeCollectionPage(...args),
  };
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
import MeClient, {
  ClearHistoryDialog,
  CollectionSection,
} from "@/components/MeClient";
import { useMeCollection } from "@/lib/use-me-collection";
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
  hookHarness.active = false;
  hookHarness.stateSlots = [];
  hookHarness.pendingSetters = [];
  hookHarness.stateCursor = 0;
  hookHarness.refSlots = [];
  hookHarness.refCursor = 0;
  hookHarness.effectSlots = [];
  hookHarness.effectCursor = 0;
  hookHarness.pendingEffects = [];
  hookHarness.callbackSlots = [];
  hookHarness.callbackCursor = 0;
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
    expect(visitorHtml).toContain('aria-label="切换明暗主题"');
    expect(visitorHtml).not.toContain('href="/admin"');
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
    expect(html).toContain("data-[state=active]:after:-bottom-px");
    expect(html).toContain('aria-label="切换明暗主题"');
    expect(html).not.toContain('href="/admin"');

    const adminHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            user: {
              ...MEMBER_USER,
              id: 1,
              username: "admin",
              role: "admin",
              mustChangePassword: true,
            },
          }),
        },
        createElement(MeClient, { initialTab: "bookmarks" })
      )
    );
    expect(adminHtml).toContain('href="/admin"');
    expect(adminHtml).toContain('aria-label="管理后台"');
    expect(adminHtml).toContain('aria-label="需修改初始密码"');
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
    expect(bookmarksHtml).toContain('role="status"');
    expect(bookmarksHtml).toContain("正在加载图集");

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
    expect(likesHtml).toContain('role="status"');
    expect(likesHtml).toContain("正在加载图集");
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
    expect(activeHistoryHtml).toContain("border-b border-border pb-3");
    expect(activeHistoryHtml).toContain("bg-surface px-3 py-1.5");
    expect(activeHistoryHtml).not.toContain(
      "rounded-xl border border-border bg-surface px-4 py-3"
    );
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
    expect(emailDisabledHtml).toContain("退出登录");
    expect(emailDisabledHtml).toContain("全部设备下线");
    expect(emailDisabledHtml).toContain("注销账号");
    expect(emailDisabledHtml).toContain("mx-auto max-w-2xl divide-y divide-border");
    expect(emailDisabledHtml).not.toContain("border-y border-border");
    expect(emailDisabledHtml).not.toContain("rounded-xl border border-border bg-surface p-5");
    expect(emailDisabledHtml).toMatch(/<button[^>]*>注销账号<\/button>/);
    expect(emailDisabledHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>注销账号<\/button>/);

    const adminSettingsHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: makeAuthValue({
            authenticated: true,
            loading: false,
            emailEnabled: false,
            user: { ...MEMBER_USER, id: 1, username: "admin", role: "admin" },
          }),
        },
        createElement(MeSettingsPanel)
      )
    );
    expect(adminSettingsHtml).toContain("管理员账号不可直接自助注销");
    expect(adminSettingsHtml).toMatch(/<button[^>]*disabled=""[^>]*>注销账号<\/button>/);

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
    expect(unboundEmailHtml).toContain("h-10 w-full min-w-0");
    expect(unboundEmailHtml).toContain("sm:flex-1");
    expect(unboundEmailHtml).not.toContain("h-10 min-w-0 flex-1");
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

  it("decrements total, adjusts offset, and reloads when removing items under React 19 deferred state batching", async () => {
    function CollectionHookProbe() {
      return useMeCollection({
        kind: "likes",
        active: true,
        userId: 7,
      });
    }

    const renderHook = () => {
      hookHarness.active = true;
      hookHarness.stateCursor = 0;
      hookHarness.refCursor = 0;
      hookHarness.effectCursor = 0;
      hookHarness.callbackCursor = 0;
      try {
        return CollectionHookProbe();
      } finally {
        hookHarness.active = false;
      }
    };

    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        const effects = hookHarness.pendingEffects.splice(0);
        for (const eff of effects) {
          eff();
        }
        await Promise.resolve();
        await Promise.resolve();
        if (hookHarness.pendingSetters.length > 0) {
          const setters = hookHarness.pendingSetters.splice(0);
          for (const apply of setters) {
            apply();
          }
          renderHook();
        } else if (hookHarness.pendingEffects.length === 0) {
          break;
        }
      }
      return renderHook();
    };

    const secondItem: GalleryListItem = { ...SAMPLE_GALLERY, id: 448 };
    const thirdItem: GalleryListItem = { ...SAMPLE_GALLERY, id: 449 };

    hookHarness.fetchMeCollectionPage.mockResolvedValueOnce({
      ok: true,
      data: {
        items: [SAMPLE_GALLERY, secondItem],
        total: 3,
        has_next: true,
        next_offset: 2,
      },
    });

    renderHook();
    let current = await flush();
    expect(current.items.map((i) => i.id)).toEqual([447, 448]);
    expect(current.total).toBe(3);
    expect(current.hasMore).toBe(true);

    hookHarness.fetchMeCollectionPage.mockClear();
    const removedFirst = current.removeItem(447);
    expect(removedFirst).toBe(true);
    current = await flush();
    expect(current.items.map((i) => i.id)).toEqual([448]);
    expect(current.total).toBe(2);
    expect(hookHarness.fetchMeCollectionPage).not.toHaveBeenCalled();

    hookHarness.fetchMeCollectionPage.mockResolvedValueOnce({
      ok: true,
      data: {
        items: [thirdItem],
        total: 2,
        has_next: false,
        next_offset: 2,
      },
    });
    await current.loadMore();
    expect(hookHarness.fetchMeCollectionPage).toHaveBeenCalledWith(
      "likes",
      24,
      1,
      expect.any(Object)
    );
    current = await flush();
    expect(current.items.map((i) => i.id)).toEqual([448, 449]);
    expect(current.hasMore).toBe(false);

    hookHarness.fetchMeCollectionPage.mockResolvedValueOnce({
      ok: true,
      data: {
        items: [SAMPLE_GALLERY],
        total: 2,
        has_next: true,
        next_offset: 1,
      },
    });
    await current.reload();
    current = await flush();
    expect(current.items.map((i) => i.id)).toEqual([447]);
    expect(current.total).toBe(2);
    expect(current.hasMore).toBe(true);

    hookHarness.fetchMeCollectionPage.mockClear();
    hookHarness.fetchMeCollectionPage.mockResolvedValueOnce({
      ok: true,
      data: {
        items: [secondItem],
        total: 1,
        has_next: false,
        next_offset: 1,
      },
    });
    const removedLast = current.removeItem(447);
    expect(removedLast).toBe(true);
    current = await flush();
    expect(hookHarness.fetchMeCollectionPage).toHaveBeenCalledWith(
      "likes",
      24,
      0,
      expect.any(Object)
    );
    expect(current.items.map((i) => i.id)).toEqual([448]);
    expect(current.total).toBe(1);
    expect(current.hasMore).toBe(false);
  });

  it("renders compact masonry, omits dead bottom sentinel when hasMore is false, uses compact skeleton, and tightens empty/error padding", () => {
    const baseCollection: ReturnType<typeof useMeCollection> = {
      items: [SAMPLE_GALLERY],
      itemsRef: { current: [SAMPLE_GALLERY] },
      total: 1,
      hasMore: false,
      hasLoaded: true,
      loading: false,
      loadingMore: false,
      error: null,
      loadMoreError: null,
      sentinelRef: { current: null },
      reload: async () => {},
      loadMore: async () => {},
      removeItem: () => false,
      clearAll: () => {},
    };

    const endHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: baseCollection,
        emptyIcon: null,
        emptyTitle: "空标题",
        emptyDescription: "空描述",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(endHtml).toContain("min-[1360px]:grid-cols-6");
    expect(endHtml).toContain("lg:grid-cols-5");
    expect(endHtml).toContain("md:grid-cols-4");
    expect(endHtml).toContain("pb-3 sm:pb-4");
    expect(endHtml).not.toContain("min-h-24");
    expect(endHtml).not.toContain("min-h-16");
    expect(endHtml).toContain("py-5 text-center text-xs tabular-nums text-subtle");
    expect(endHtml).toContain("已加载全部 1 套收藏图集");

    const hasMoreHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: { ...baseCollection, hasMore: true },
        emptyIcon: null,
        emptyTitle: "空标题",
        emptyDescription: "空描述",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(hasMoreHtml).toContain("flex min-h-16 items-center justify-center py-4");
    expect(hasMoreHtml).not.toContain("min-h-24");
    expect(hasMoreHtml).not.toContain("已加载全部 1 套收藏图集");

    const loadingMoreHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: { ...baseCollection, hasMore: false, loadingMore: true },
        emptyIcon: null,
        emptyTitle: "空标题",
        emptyDescription: "空描述",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(loadingMoreHtml).toContain("flex min-h-16 items-center justify-center py-4");
    expect(loadingMoreHtml).toContain("加载中…");
    expect(loadingMoreHtml).not.toContain("已加载全部 1 套收藏图集");

    const emptyHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: { ...baseCollection, items: [], total: 0 },
        emptyIcon: null,
        emptyTitle: "还没有收藏图集",
        emptyDescription: "去浏览",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(emptyHtml).toContain("max-w-sm");
    expect(emptyHtml).toContain("py-14");
    expect(emptyHtml).not.toContain("rounded-xl border border-border bg-surface");
    expect(emptyHtml).not.toContain("py-20");

    const errorHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: {
          ...baseCollection,
          items: [],
          total: 0,
          error: "加载失败",
        },
        emptyIcon: null,
        emptyTitle: "还没有收藏图集",
        emptyDescription: "去浏览",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(errorHtml).toContain("py-14");
    expect(errorHtml).not.toContain("py-16");

    const skeletonHtml = renderToStaticMarkup(
      createElement(CollectionSection, {
        collection: { ...baseCollection, items: [], loading: true },
        emptyIcon: null,
        emptyTitle: "空标题",
        emptyDescription: "空描述",
        endLabel: (count: number) => `已加载全部 ${count} 套收藏图集`,
      })
    );
    expect(skeletonHtml).toContain(
      "grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 md:grid-cols-4 lg:grid-cols-5 lg:gap-3.5 min-[1360px]:grid-cols-6"
    );
    expect(skeletonHtml.match(/animate-pulse rounded-xl bg-placeholder/g)).toHaveLength(12);
  });
});
