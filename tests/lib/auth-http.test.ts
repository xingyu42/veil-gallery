import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

import {
  authJson,
  requireAccountDb,
  requireMemberContext,
} from "@/lib/auth-http";

const MEMBER: AuthUser = {
  id: 7,
  username: "Alice_01",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("auth-http requireMemberContext & requireAccountDb", () => {
  it("returns 401 when unauthenticated and 503 when getSession throws AccountDbUnavailableError", async () => {
    const req = new NextRequest("http://localhost:3000/api/me/settings");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await requireMemberContext(req);
    expect(unauth.ok).toBe(false);
    if (!unauth.ok) {
      expect(unauth.response.status).toBe(401);
      expect(unauth.response.headers.get("Cache-Control")).toBe("private, no-store");
    }

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const outage = await requireMemberContext(req);
    expect(outage.ok).toBe(false);
    if (!outage.ok) {
      expect(outage.response.status).toBe(503);
      await expect(outage.response.json()).resolves.toEqual({
        error: "账号服务暂时繁忙，请稍后再试",
      });
    }
  });

  it("checks getDb() when requireDb=true (default), skips getDb() when requireDb=false, and attaches refreshed cookie", async () => {
    const req = new NextRequest("http://localhost:3000/api/me/likes");

    mocks.getSession.mockResolvedValue({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: "renewed-tok-val",
    });

    // requireDb=true + null DB -> 503
    mocks.getDb.mockReturnValueOnce(null);
    const noDb = await requireMemberContext(req);
    expect(noDb.ok).toBe(false);
    if (!noDb.ok) {
      expect(noDb.response.status).toBe(503);
    }

    // requireDb=false -> does not call getDb() upfront
    mocks.getDb.mockClear();
    const sessionOnly = await requireMemberContext(req, { requireDb: false });
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(sessionOnly.ok).toBe(true);
    if (sessionOnly.ok) {
      const res = sessionOnly.withRefreshedCookie(authJson({ ok: true }, 200));
      expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-tok-val");
    }

    // requireDb=true + valid DB -> returns db & withRefreshedCookie
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValueOnce(db);
    const fullCtx = await requireMemberContext(req);
    expect(fullCtx.ok).toBe(true);
    if (fullCtx.ok) {
      expect(fullCtx.db).toBe(db);
      expect(fullCtx.user).toEqual(MEMBER);
    }

    mocks.getDb.mockReturnValueOnce(null);
    const dbFail = requireAccountDb();
    expect(dbFail.ok).toBe(false);
    if (!dbFail.ok) {
      expect(dbFail.response.status).toBe(503);
    }

    mocks.getSession.mockClear();
    await requireMemberContext(req, { requireDb: false, authoritative: true });
    expect(mocks.getSession).toHaveBeenCalledWith(req, { authoritative: true });
  });
});
