import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UNBOUND_EMAIL_WARNING } from "@/lib/account-types";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {
    pathname: "/",
    push: vi.fn(),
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
  };
});

vi.mock("@radix-ui/react-dialog", () => ({
  Root: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog-root": "open" }, children) : null,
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
  Close: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));

import AuthModal from "@/components/AuthModal";
import { AuthContext, AuthProvider, useAuth } from "@/components/AuthProvider";
import Header from "@/components/Header";

function ProbeOutsideProvider() {
  const auth = useAuth();
  return createElement(
    "div",
    {
      "data-authenticated": String(auth.authenticated),
      "data-loading": String(auth.loading),
      "data-email-enabled": String(auth.emailEnabled),
      "data-registration-paused": String(auth.registrationPaused),
      "data-modal-open": String(auth.authModalOpen),
    },
    auth.user ? auth.user.username : "visitor"
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Ticket 01 Auth UI & SSR boundaries", () => {
  it("returns safe Visitor defaults when useAuth and Header render outside AuthProvider", () => {
    const probeHtml = renderToStaticMarkup(createElement(ProbeOutsideProvider));
    expect(probeHtml).toContain('data-authenticated="false"');
    expect(probeHtml).toContain('data-loading="false"');
    expect(probeHtml).toContain('data-email-enabled="false"');
    expect(probeHtml).toContain('data-registration-paused="false"');
    expect(probeHtml).toContain('data-modal-open="false"');
    expect(probeHtml).toContain("visitor");

    const headerHtml = renderToStaticMarkup(createElement(Header));
    expect(headerHtml).toContain("Veil");
    expect(headerHtml).toContain("登录");
    expect(headerHtml).not.toContain("已收藏");
  });

  it("renders Header cleanly inside AuthProvider as Visitor and as authenticated Member", () => {
    const html = renderToStaticMarkup(
      createElement(AuthProvider, null, createElement(Header))
    );
    expect(html).toContain("登录");
    expect(html).not.toContain("退出登录");

    const memberHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        {
          value: {
            user: {
              id: 7,
              username: "Alice_01",
              role: "member",
              mustChangePassword: false,
              hasEmail: false,
              emailMasked: null,
              historyPaused: false,
              createdAt: "2026-10-01T00:00:00.000Z",
            },
            authenticated: true,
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
          },
        },
        createElement(Header)
      )
    );
    expect(memberHtml).toContain("Alice_01");
    expect(memberHtml).toContain('aria-label="账号菜单"');
    expect(memberHtml).not.toContain(">登录<");
  });

  it("keeps client auth components free of server-only imports and engineering jargon", () => {
    const clientFiles = [
      "src/components/AuthProvider.tsx",
      "src/components/AuthModal.tsx",
      "src/components/Header.tsx",
    ];

    for (const relPath of clientFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(src.startsWith('"use client";')).toBe(true);
      expect(src).not.toMatch(
        /from\s+["'](?:@\/lib\/(?:db|redis|auth-|account-schema|email-resend)|next\/server|node:)/
      );
      expect(src).not.toMatch(/Neon|Postgres|Redis|源站|数据库|索引|已上传图片|Cookie/);
    }

    const modalSrc = readFileSync(
      resolve(process.cwd(), "src/components/AuthModal.tsx"),
      "utf8"
    );
    expect(modalSrc).toContain("@radix-ui/react-dialog");
    expect(modalSrc).toContain("@radix-ui/react-tabs");
    expect(modalSrc).toContain("PasswordInput");
    expect(modalSrc).toContain("UNBOUND_EMAIL_WARNING");
    expect(UNBOUND_EMAIL_WARNING).toBe(
      "无需绑定邮箱即可注册；未绑定邮箱将无法找回密码，可在登录后前往账号设置补充"
    );

    const headerSrc = readFileSync(
      resolve(process.cwd(), "src/components/Header.tsx"),
      "utf8"
    );
    expect(headerSrc).toContain("@radix-ui/react-dropdown-menu");
    expect(headerSrc).toContain("/me?tab=bookmarks");
    expect(headerSrc).toContain("/me?tab=likes");
    expect(headerSrc).toContain("/me?tab=history");
    expect(headerSrc).toContain("/me?tab=settings");
    expect(headerSrc).not.toContain("saved-galleries");

    const layoutSrc = readFileSync(
      resolve(process.cwd(), "src/app/layout.tsx"),
      "utf8"
    );
    expect(layoutSrc).toContain("AuthProvider");

    const galleryPageSrc = readFileSync(
      resolve(process.cwd(), "src/app/gallery/[id]/page.tsx"),
      "utf8"
    );
    expect(galleryPageSrc).toContain("export const revalidate = 3600");
    expect(galleryPageSrc).not.toMatch(/\bcookies\s*\(|\bheaders\s*\(/);
  });

  it("shows 忘记密码？ under login password only when emailEnabled === true and wires password-reset endpoints safely", () => {
    const baseCtx = {
      user: null,
      authenticated: false,
      loading: false,
      registrationPaused: false,
      authModalOpen: true,
      pendingAction: null,
      openAuthModal: () => {},
      closeAuthModal: () => {},
      setAuthModalTab: () => {},
      refreshSession: async () => null,
      setAuthenticatedUser: () => {},
      logout: async () => true,
      registerPendingActionHandler: () => () => {},
      completeAuthSuccess: async () => {},
    };

    const hiddenHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, emailEnabled: false, authModalTab: "login" } },
        createElement(AuthModal)
      )
    );
    expect(hiddenHtml).not.toContain("忘记密码");

    const loginWithEmailHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, emailEnabled: true, authModalTab: "login" } },
        createElement(AuthModal)
      )
    );
    expect(loginWithEmailHtml).toContain("忘记密码？");
    expect(loginWithEmailHtml).toContain('role="tablist"');
    expect(loginWithEmailHtml).toContain('role="tab"');
    expect(loginWithEmailHtml).toContain('role="tabpanel"');
    expect(loginWithEmailHtml).toMatch(/aria-selected="true"[^>]*>登录/);
    expect(loginWithEmailHtml).toMatch(/aria-selected="false"[^>]*>注册/);

    const registerWithEmailHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, emailEnabled: true, authModalTab: "register" } },
        createElement(AuthModal)
      )
    );
    expect(registerWithEmailHtml).not.toContain("忘记密码");

    const modalSrc = readFileSync(
      resolve(process.cwd(), "src/components/AuthModal.tsx"),
      "utf8"
    );
    expect(modalSrc).toContain("/api/auth/password-reset/request");
    expect(modalSrc).toContain("/api/auth/password-reset/confirm");
    expect(modalSrc).toContain("emailEnabled");
    expect(modalSrc).not.toMatch(/Neon|Postgres|Redis|源站|数据库|索引|已上传图片|Cookie/);
  });

  it("shows calm registration paused notice on AuthModal register tab and disables registration submit when registrationPaused is true", () => {
    const baseCtx = {
      user: null,
      authenticated: false,
      loading: false,
      emailEnabled: false,
      registrationPaused: true,
      authModalOpen: true,
      pendingAction: null,
      openAuthModal: () => {},
      closeAuthModal: () => {},
      setAuthModalTab: () => {},
      refreshSession: async () => null,
      setAuthenticatedUser: () => {},
      logout: async () => true,
      registerPendingActionHandler: () => () => {},
      completeAuthSuccess: async () => {},
    };

    const registerPausedHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, authModalTab: "register" } },
        createElement(AuthModal)
      )
    );
    expect(registerPausedHtml).toContain("当前暂停新用户注册，请稍后再试");
    expect(registerPausedHtml).toMatch(/<button[^>]*type="submit"[^>]*\sdisabled=""/);

    const loginHtml = renderToStaticMarkup(
      createElement(
        AuthContext.Provider,
        { value: { ...baseCtx, authModalTab: "login" } },
        createElement(AuthModal)
      )
    );
    expect(loginHtml).not.toContain("当前暂停新用户注册，请稍后再试");
    expect(loginHtml).not.toMatch(/<button[^>]*type="submit"[^>]*\sdisabled=""/);
  });
});
