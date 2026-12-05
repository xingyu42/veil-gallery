import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ACCOUNT_UNAVAILABLE_MESSAGE } from "@/lib/account-types";
import {
  changeMePassword,
  clearMeHistory,
  deleteMeAccount,
  fetchMeCollectionPage,
  logoutAllMeSessions,
  removeMeHistoryItem,
  requestBindEmailCode,
  unbindMeEmail,
  unlikeMeGallery,
  updateHistoryPaused,
  verifyBindEmailCode,
} from "@/lib/me-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("me-client (Slice 3)", () => {
  it("keeps src/lib/me-client.ts free of Node builtins and server-only modules", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/lib/me-client.ts"),
      "utf8"
    );
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/from\s+["']next\/server["']/);
    expect(src).not.toMatch(
      /from\s+["']@\/lib\/(?:db|redis|auth-|account-schema|email-resend)/
    );
  });

  it("fetches paginated bookmarks/likes and handles 401 / 503 / jargon sanitization cleanly", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [],
          total: 0,
          has_next: false,
          next_offset: 0,
        })
      )
      .mockResolvedValueOnce(jsonResponse({ error: "请先登录" }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ error: "Neon Postgres error" }, 503)
      );

    const okRes = await fetchMeCollectionPage("bookmarks", 24, 0, {
      fetchImpl: fetchMock,
    });
    expect(okRes).toEqual({
      ok: true,
      data: { items: [], total: 0, has_next: false, next_offset: 0 },
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/me/bookmarks?limit=24&offset=0",
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      })
    );

    const unauthRes = await fetchMeCollectionPage("likes", 24, 24, {
      fetchImpl: fetchMock,
    });
    expect(unauthRes).toEqual({
      ok: false,
      unauthorized: true,
      error: "请先登录",
    });

    const errRes = await fetchMeCollectionPage("likes", 24, 0, {
      fetchImpl: fetchMock,
    });
    expect(errRes).toEqual({
      ok: false,
      unauthorized: false,
      error: ACCOUNT_UNAVAILABLE_MESSAGE,
    });
  });

  it("unlikes a gallery via DELETE /api/me/likes/[galleryId] and returns authoritative likeCount", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ galleryId: 447, liked: false, likeCount: 11 })
      )
      .mockRejectedValueOnce(new Error("network offline"));

    const okRes = await unlikeMeGallery(447, { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenCalledWith("/api/me/likes/447", {
      method: "DELETE",
      credentials: "same-origin",
    });
    expect(okRes).toEqual({
      ok: true,
      data: { galleryId: 447, liked: false, likeCount: 11 },
    });

    const failRes = await unlikeMeGallery(447, { fetchImpl: fetchMock });
    expect(failRes).toEqual({
      ok: false,
      unauthorized: false,
      error: ACCOUNT_UNAVAILABLE_MESSAGE,
    });
  });

  it("updates historyPaused, removes single history item, and clears all history", async () => {
    const mockUser = {
      id: 7,
      username: "Alice_01",
      hasEmail: false,
      emailMasked: null,
      historyPaused: true,
      createdAt: "2026-10-01T00:00:00.000Z",
    };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ user: mockUser }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const pauseRes = await updateHistoryPaused(true, { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/me/settings", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ historyPaused: true }),
    });
    expect(pauseRes).toEqual({ ok: true, data: { user: mockUser } });

    const removeRes = await removeMeHistoryItem(447, { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/me/history/447", {
      method: "DELETE",
      credentials: "same-origin",
    });
    expect(removeRes).toEqual({ ok: true, data: { ok: true } });

    const clearRes = await clearMeHistory({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/me/history", {
      method: "DELETE",
      credentials: "same-origin",
    });
    expect(clearRes).toEqual({ ok: true, data: { ok: true } });
  });

  it("handles email bind/rebind/unbind, password change, logout-all, and account deletion", async () => {
    const boundUser = {
      id: 7,
      username: "Alice_01",
      hasEmail: true,
      emailMasked: "al***@qq.com",
      historyPaused: false,
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    const unboundUser = { ...boundUser, hasEmail: false, emailMasked: null };

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ user: boundUser }))
      .mockResolvedValueOnce(jsonResponse({ user: unboundUser }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }));

    const reqCodeRes = await requestBindEmailCode(
      "alice@qq.com",
      "oldpass123",
      { fetchImpl: fetchMock }
    );
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/me/email/request-code", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "alice@qq.com",
        currentPassword: "oldpass123",
      }),
    });
    expect(reqCodeRes).toEqual({ ok: true, data: { ok: true } });

    const verifyRes = await verifyBindEmailCode("alice@qq.com", "123456", {
      fetchImpl: fetchMock,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/me/email/verify", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alice@qq.com", code: "123456" }),
    });
    expect(verifyRes).toEqual({ ok: true, data: { user: boundUser } });

    const unbindRes = await unbindMeEmail("pass1234", { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/me/email", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "pass1234" }),
    });
    expect(unbindRes).toEqual({ ok: true, data: { user: unboundUser } });

    const pwRes = await changeMePassword("oldpass123", "newpass456", {
      fetchImpl: fetchMock,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(4, "/api/me/password", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: "oldpass123",
        newPassword: "newpass456",
      }),
    });
    expect(pwRes).toEqual({ ok: true, data: { ok: true } });

    const logoutAllRes = await logoutAllMeSessions({ fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(5, "/api/auth/logout-all", {
      method: "POST",
      credentials: "same-origin",
    });
    expect(logoutAllRes).toEqual({ ok: true, data: { ok: true } });

    const delRes = await deleteMeAccount("pass1234", { fetchImpl: fetchMock });
    expect(fetchMock).toHaveBeenNthCalledWith(6, "/api/me/account", {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: "pass1234" }),
    });
    expect(delRes).toEqual({ ok: true, data: { ok: true } });
  });
});
