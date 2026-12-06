import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { AccountDbUnavailableError, SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  resolveSessionByToken: vi.fn(),
  getDb: vi.fn(),
  cookies: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    resolveSessionByToken: mocks.resolveSessionByToken,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("next/headers", () => ({
  cookies: mocks.cookies,
}));

import {
  adminNotFoundResponse,
  createAdminMethodGuard,
  handleAdminUnsupportedMethod,
  requireAdminContext,
  resolveServerAdmin,
} from "@/lib/admin-auth";
import * as adminCatchAllRoute from "@/app/api/admin/[...slug]/route";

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
  ...ADMIN_USER,
  id: 7,
  username: "Alice_01",
  role: "member",
  mustChangePassword: false,
};

function makeReq(): NextRequest {
  return new NextRequest("http://localhost:3000/api/admin/overview");
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("admin-auth", () => {
  it("returns stealth 404 JSON with private, no-store headers", async () => {
    const res = adminNotFoundResponse();
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({ error: "Not Found" });
  });

  it("requireAdminContext returns stealth 404 for Visitor and ordinary Member without leaking Set-Cookie", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await requireAdminContext(makeReq());
    expect(visitor.ok).toBe(false);
    if (!visitor.ok) {
      expect(visitor.response.status).toBe(404);
      expect(visitor.response.headers.get("Cache-Control")).toBe("private, no-store");
      await expect(visitor.response.json()).resolves.toEqual({ error: "Not Found" });
    }
    expect(mocks.getDb).not.toHaveBeenCalled();

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: "renewed-member-cookie",
    });
    const member = await requireAdminContext(makeReq());
    expect(member.ok).toBe(false);
    if (!member.ok) {
      expect(member.response.status).toBe(404);
      expect(member.response.headers.get("set-cookie")).toBeNull();
      await expect(member.response.json()).resolves.toEqual({ error: "Not Found" });
    }
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("requireAdminContext returns 503 on DB outage and attaches refreshed cookie for valid admin", async () => {
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessionDown = await requireAdminContext(makeReq());
    expect(sessionDown.ok).toBe(false);
    if (!sessionDown.ok) {
      expect(sessionDown.response.status).toBe(503);
    }

    mocks.getSession.mockRejectedValueOnce(new Error("unexpected session error"));
    const unexpectedErr = await requireAdminContext(makeReq());
    expect(unexpectedErr.ok).toBe(false);
    if (!unexpectedErr.ok) {
      expect(unexpectedErr.response.status).toBe(503);
    }

    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValueOnce(null);
    const dbMissing = await requireAdminContext(makeReq());
    expect(dbMissing.ok).toBe(false);
    if (!dbMissing.ok) {
      expect(dbMissing.response.status).toBe(503);
    }

    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValueOnce(db);
    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-token",
    });
    const okCtx = await requireAdminContext(makeReq());
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });
    expect(okCtx.ok).toBe(true);
    if (okCtx.ok) {
      expect(okCtx.user).toEqual(ADMIN_USER);
      expect(okCtx.tokenHash).toBe("admin-hash");
      expect(okCtx.db).toBe(db);
      const res = okCtx.json({ ok: true }, 200);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(res.headers.get("set-cookie")).toContain(
        `${SESSION_COOKIE_NAME}=renewed-admin-token`
      );
    }
  });

  it("resolveServerAdmin resolves admin from next/headers cookies and fails closed on missing, non-admin, or error", async () => {
    mocks.cookies.mockResolvedValueOnce({
      get: () => undefined,
    });
    expect(await resolveServerAdmin()).toBeNull();
    expect(mocks.resolveSessionByToken).not.toHaveBeenCalled();

    mocks.cookies.mockResolvedValueOnce({
      get: (name: string) =>
        name === SESSION_COOKIE_NAME ? { value: "member-tok" } : undefined,
    });
    mocks.resolveSessionByToken.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "mh",
      refreshedCookieValue: null,
    });
    expect(await resolveServerAdmin()).toBeNull();

    mocks.cookies.mockResolvedValueOnce({
      get: () => ({ value: "broken-tok" }),
    });
    mocks.resolveSessionByToken.mockRejectedValueOnce(
      new AccountDbUnavailableError()
    );
    expect(await resolveServerAdmin()).toBeNull();

    mocks.cookies.mockResolvedValueOnce({
      get: (name: string) =>
        name === SESSION_COOKIE_NAME ? { value: "admin-tok" } : undefined,
    });
    mocks.resolveSessionByToken.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "ah",
      refreshedCookieValue: null,
    });
    expect(await resolveServerAdmin()).toEqual(ADMIN_USER);
    expect(mocks.resolveSessionByToken).toHaveBeenLastCalledWith("admin-tok", {
      authoritative: true,
      allowRenew: false,
    });
  });

  it("handles unsupported admin HTTP methods with stealth 404 (no Allow) for non-admins and 204/405 + Allow for admins", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const guard = createAdminMethodGuard(["GET", "PATCH"]);

    // Visitor OPTIONS -> stealth 404 with NO Allow header
    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitorOptions = await guard(
      new NextRequest("http://localhost:3000/api/admin/settings/registration", {
        method: "OPTIONS",
      })
    );
    expect(visitorOptions.status).toBe(404);
    expect(visitorOptions.headers.get("Allow")).toBeNull();
    expect(visitorOptions.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitorOptions.json()).resolves.toEqual({ error: "Not Found" });

    // Non-admin Member PUT -> stealth 404 with NO Allow header
    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const memberPut = await guard(
      new NextRequest("http://localhost:3000/api/admin/settings/registration", {
        method: "PUT",
      })
    );
    expect(memberPut.status).toBe(404);
    expect(memberPut.headers.get("Allow")).toBeNull();

    // Non-admin HEAD -> stealth 404 with empty body and NO Allow header
    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitorHead = await guard(
      new NextRequest("http://localhost:3000/api/admin/settings/registration", {
        method: "HEAD",
      })
    );
    expect(visitorHead.status).toBe(404);
    expect(visitorHead.headers.get("Allow")).toBeNull();
    expect(visitorHead.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await visitorHead.text()).toBe("");

    // Authenticated Admin OPTIONS -> 204 + Allow
    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-token",
    });
    const adminOptions = await handleAdminUnsupportedMethod(
      new NextRequest("http://localhost:3000/api/admin/settings/registration", {
        method: "OPTIONS",
      }),
      ["GET", "PATCH"]
    );
    expect(adminOptions.status).toBe(204);
    expect(adminOptions.headers.get("Allow")).toBe("GET, PATCH");
    expect(adminOptions.headers.get("Cache-Control")).toBe("private, no-store");
    expect(adminOptions.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-token`
    );

    // Authenticated Admin PUT -> 405 + Allow
    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    const adminPut = await guard(
      new NextRequest("http://localhost:3000/api/admin/settings/registration", {
        method: "PUT",
      })
    );
    expect(adminPut.status).toBe(405);
    expect(adminPut.headers.get("Allow")).toBe("GET, PATCH");
    expect(adminPut.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(adminPut.json()).resolves.toEqual({
      error: "Method Not Allowed",
    });

    // Catch-all /api/admin/[...slug] returns identical stealth 404 for all 7 HTTP methods with zero IO for visitors
    mocks.getSession.mockClear();
    const methods = [
      "GET",
      "POST",
      "PUT",
      "PATCH",
      "DELETE",
      "HEAD",
      "OPTIONS",
    ] as const;
    for (const method of methods) {
      const res = await adminCatchAllRoute[method](
        new NextRequest("http://localhost:3000/api/admin/nonexistent/path", {
          method,
        })
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("Allow")).toBeNull();
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      if (method === "HEAD") {
        expect(await res.text()).toBe("");
      } else {
        await expect(res.json()).resolves.toEqual({ error: "Not Found" });
      }
    }
    expect(mocks.getSession).not.toHaveBeenCalled();

    // Catch-all with a non-empty vg_session cookie runs requireAdminContext for timing/503 parity
    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const cookieMemberRes = await adminCatchAllRoute.GET(
      new NextRequest("http://localhost:3000/api/admin/nonexistent/path", {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=member-tok` },
      })
    );
    expect(cookieMemberRes.status).toBe(404);
    expect(mocks.getSession).toHaveBeenCalledTimes(1);
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });

    // Catch-all with cookie returns 503 on DB outage (matching known /api/admin/* routes)
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const cookieOutageRes = await adminCatchAllRoute.GET(
      new NextRequest("http://localhost:3000/api/admin/nonexistent/path", {
        method: "GET",
        headers: { cookie: `${SESSION_COOKIE_NAME}=member-tok` },
      })
    );
    expect(cookieOutageRes.status).toBe(503);
    expect(cookieOutageRes.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
