import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

await mocks;

import { AuthContext, AuthProvider } from "@/components/AuthProvider";
import GalleryEngagementBar, {
  sendInteractionMutation,
} from "@/components/GalleryEngagementBar";
import { InteractionsProvider } from "@/components/InteractionsProvider";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GalleryEngagementBar", () => {
  it("renders safe Visitor defaults outside AuthProvider with tabular-nums count", () => {
    const html = renderToStaticMarkup(
      createElement(GalleryEngagementBar, {
        galleryId: 447,
        galleryTitle: "Test Gallery",
      })
    );

    expect(html).toContain("喜欢");
    expect(html).toContain("收藏");
    expect(html).toContain("tabular-nums");
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('aria-label="喜欢 Test Gallery"');
    expect(html).toContain('aria-label="收藏 Test Gallery"');
  });

  it("renders cleanly inside AuthProvider + InteractionsProvider and authenticated AuthContext.Provider", () => {
    const visitorHtml = renderToStaticMarkup(
      createElement(
        AuthProvider,
        null,
        createElement(
          InteractionsProvider,
          null,
          createElement(GalleryEngagementBar, {
            galleryId: 447,
            galleryTitle: "Test Gallery",
          })
        )
      )
    );
    expect(visitorHtml).toContain("喜欢");
    expect(visitorHtml).toContain("收藏");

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
        createElement(GalleryEngagementBar, {
          galleryId: 447,
          galleryTitle: "Test Gallery",
        })
      )
    );
    expect(memberHtml).toContain("喜欢");
    expect(memberHtml).toContain("收藏");
    expect(memberHtml).toContain("tabular-nums");
  });

  it("enforces client-only boundaries, cross-tab sync channels, and jargon-free UI copy", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/components/GalleryEngagementBar.tsx"),
      "utf8"
    );

    expect(src.startsWith('"use client";')).toBe(true);
    expect(src).not.toMatch(
      /from\s+["'](?:@\/lib\/(?:db|redis|auth-|account-schema|email-resend)|next\/server|node:)/
    );
    expect(src).not.toMatch(
      /Neon|Postgres|Redis|API|源站|数据库|索引|已上传图片|Cookie|接口/
    );
    expect(src).toContain("/api/galleries/");
    expect(src).toContain("/api/me/likes/");
    expect(src).toContain("/api/me/bookmarks/");
    expect(src).toContain("INTERACTIONS_BROADCAST_CHANNEL");
    expect(src).toContain("INTERACTION_CHANGE_EVENT");
    expect(src).toContain("notifyInteractionChange");
    expect(src).toContain("registerPendingActionHandler");
    expect(src).toContain("safeAccountErrorCopy");
  });

  it("scrubs backend jargon from failed mutation responses via safeAccountErrorCopy", async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Neon Postgres error on SQL index" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
      ) as unknown as typeof fetch;

      const jargonErr = await sendInteractionMutation("/api/me/likes/447", "PUT");
      expect(jargonErr).toEqual({
        ok: false,
        unauthorized: false,
        error: "账号服务暂时繁忙，请稍后再试",
      });

      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "操作过于频繁，请稍后再试" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        })
      ) as unknown as typeof fetch;

      const calmErr = await sendInteractionMutation("/api/me/likes/447", "PUT");
      expect(calmErr).toEqual({
        ok: false,
        unauthorized: false,
        error: "操作过于频繁，请稍后再试",
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
