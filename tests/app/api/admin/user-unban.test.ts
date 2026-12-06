import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  clearUserDisabledCache: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    clearUserDisabledCache: mocks.clearUserDisabledCache,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

import { POST, runtime } from "@/app/api/admin/users/[id]/unban/route";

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
    new NextRequest(`http://localhost:3000/api/admin/users/${id}/unban`, {
      method: "POST",
      headers,
    }),
    { params: Promise.resolve({ id }) },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.clearUserDisabledCache.mockResolvedValue(undefined);
});

describe("POST /api/admin/users/[id]/unban", () => {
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
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await POST(...makeReq("12"));
    expect(member.status).toBe(404);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("enforces CSRF, validates id, guards self/admin, returns 404 on missing, and unbans member with audit log", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*username,\s*role/i.test(sql)) {
          if (params[0] === 999) return [];
          if (params[0] === 2) {
            return [{ id: 2, username: "admin2", role: "admin", disabled_at: null }];
          }
          return [
            {
              id: 12,
              username: "BannedMember",
              role: "member",
              disabled_at: "2026-12-01T00:00:00.000Z",
            },
          ];
        }
        return [{ id: 12, username: "BannedMember", session_version: 4 }];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    expect((await POST(...makeReq("12", { origin: "https://evil.example" }))).status).toBe(403);
    expect((await POST(...makeReq("bad"))).status).toBe(400);
    expect((await POST(...makeReq("1"))).status).toBe(400);
    expect((await POST(...makeReq("2"))).status).toBe(400);
    expect((await POST(...makeReq("999"))).status).toBe(404);

    const res = await POST(...makeReq("12"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );
    await expect(res.json()).resolves.toEqual({ ok: true });

    const updateSql = queries.find((q) => /UPDATE\s+users/i.test(q.sql));
    expect(updateSql).toBeDefined();
    expect(updateSql!.sql).toMatch(/WITH\s+unbanned_user\s+AS/i);
    expect(updateSql!.sql).toMatch(/disabled_at\s*=\s*NULL/i);
    expect(updateSql!.sql).toMatch(/disabled_reason\s*=\s*NULL/i);
    expect(updateSql!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(updateSql!.sql).toMatch(/WHERE\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+unbanned_user\s*\)/i);
    expect(updateSql!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(updateSql!.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(updateSql!.params).toEqual([
      12,
      1,
      "admin",
      "user.unban",
      "user",
      "12",
      "解封成员 BannedMember",
      JSON.stringify({ targetUsername: "BannedMember" }),
      999,
    ]);
    expect(mocks.clearUserDisabledCache).toHaveBeenCalledWith(12, 4);
  });
});
