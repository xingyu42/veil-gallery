import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  revokeAllUserSessions: vi.fn(),
  recordAdminAuditLog: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    revokeAllUserSessions: mocks.revokeAllUserSessions,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/admin-audit", () => ({
  recordAdminAuditLog: mocks.recordAdminAuditLog,
}));

import { POST, runtime } from "@/app/api/admin/users/[id]/logout/route";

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

function makeReq(
  id: string,
  opts: { origin?: string | null } = {}
): [NextRequest, { params: Promise<{ id: string }> }] {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  return [
    new NextRequest(`http://localhost:3000/api/admin/users/${id}/logout`, {
      method: "POST",
      headers,
    }),
    { params: Promise.resolve({ id }) },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.revokeAllUserSessions.mockResolvedValue(undefined);
  mocks.recordAdminAuditLog.mockResolvedValue(undefined);
});

describe("POST /api/admin/users/[id]/logout", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await POST(...makeReq("12", { origin: null }));
    expect(visitor.status).toBe(404);
    expect(visitor.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await POST(...makeReq("12"));
    expect(member.status).toBe(404);

    expect(mocks.revokeAllUserSessions).not.toHaveBeenCalled();
    expect(mocks.recordAdminAuditLog).not.toHaveBeenCalled();
  });

  it("enforces same-origin CSRF, validates id, blocks self force-logout, and returns 404 for nonexistent user", async () => {
    const db: DbClient = {
      query: vi.fn(async (): Promise<DbRow[]> => []),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });

    const badOrigin = await POST(
      ...makeReq("12", { origin: "https://evil.example" })
    );
    expect(badOrigin.status).toBe(403);

    const badId = await POST(...makeReq("abc"));
    expect(badId.status).toBe(400);

    const selfLogout = await POST(...makeReq("1"));
    expect(selfLogout.status).toBe(400);
    await expect(selfLogout.json()).resolves.toEqual({
      error: "不能在后台对自己执行强制下线",
    });

    const missing = await POST(...makeReq("999"));
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: "用户不存在" });

    expect(mocks.revokeAllUserSessions).not.toHaveBeenCalled();
  });

  it("revokes all sessions for target member, records audit log, and preserves sliding cookie", async () => {
    const db: DbClient = {
      query: vi.fn(async (): Promise<DbRow[]> => [
        { id: 12, username: "Target_12", role: "member", disabled_at: null },
      ]),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const res = await POST(...makeReq("12"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(res.json()).resolves.toEqual({ ok: true });

    expect(mocks.revokeAllUserSessions).toHaveBeenCalledWith(db, 12);
    expect(mocks.recordAdminAuditLog).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        actorUserId: 1,
        actorUsername: "admin",
        action: "user.force_logout",
        targetType: "user",
        targetId: "12",
      })
    );
  });
});
