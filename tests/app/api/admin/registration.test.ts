import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  isRegistrationPaused: vi.fn(),
  setRegistrationPaused: vi.fn(),
  recordAdminAuditLog: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/site-controls", () => ({
  isRegistrationPaused: mocks.isRegistrationPaused,
  setRegistrationPaused: mocks.setRegistrationPaused,
}));

vi.mock("@/lib/admin-audit", () => ({
  recordAdminAuditLog: mocks.recordAdminAuditLog,
}));

import {
  GET,
  PATCH,
  runtime,
} from "@/app/api/admin/settings/registration/route";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: false,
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
};

function makePatchReq(
  body: unknown,
  opts: { origin?: string | null; contentType?: string | null } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  return new NextRequest("http://localhost:3000/api/admin/settings/registration", {
    method: "PATCH",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isRegistrationPaused.mockResolvedValue(false);
  mocks.setRegistrationPaused.mockImplementation(
    async (_db: DbClient, paused: boolean) => ({ registrationPaused: paused })
  );
  mocks.recordAdminAuditLog.mockResolvedValue(undefined);
});

describe("/api/admin/settings/registration", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitorGet = await GET(
      new NextRequest("http://localhost:3000/api/admin/settings/registration")
    );
    expect(visitorGet.status).toBe(404);
    expect(visitorGet.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitorGet.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const memberPatch = await PATCH(
      makePatchReq({ paused: true }, { origin: null, contentType: null })
    );
    expect(memberPatch.status).toBe(404);
    await expect(memberPatch.json()).resolves.toEqual({ error: "Not Found" });

    expect(mocks.setRegistrationPaused).not.toHaveBeenCalled();
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();
  });

  it("GET returns current registrationPaused state with sliding cookie for admin", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValueOnce({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);

    const res = await GET(
      new NextRequest("http://localhost:3000/api/admin/settings/registration")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(res.json()).resolves.toEqual({ registrationPaused: true });
    expect(mocks.isRegistrationPaused).toHaveBeenCalledWith(db);
  });

  it("PATCH enforces same-origin CSRF, JSON content-type, boolean paused body, updates control, and records audit log", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const badOrigin = await PATCH(
      makePatchReq({ paused: true }, { origin: "https://evil.example" })
    );
    expect(badOrigin.status).toBe(403);

    const badType = await PATCH(
      makePatchReq("paused=true", { contentType: "text/plain" })
    );
    expect(badType.status).toBe(400);

    const badPayload = await PATCH(makePatchReq({ paused: "yes" }));
    expect(badPayload.status).toBe(400);
    expect(mocks.setRegistrationPaused).not.toHaveBeenCalled();

    const okRes = await PATCH(makePatchReq({ paused: true }));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(okRes.json()).resolves.toEqual({
      ok: true,
      registrationPaused: true,
    });
    expect(mocks.setRegistrationPaused).toHaveBeenCalledWith(db, true);
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "registration.toggle",
        targetType: "site_controls",
        targetId: "site_controls",
        metadata: { registrationPaused: true },
      })
    );
  });

  it("returns calm 503 when database write fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    mocks.setRegistrationPaused.mockRejectedValueOnce(new Error("neon error"));

    const res = await PATCH(makePatchReq({ paused: false }));
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });
});
