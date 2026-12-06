import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  evictSessionCaches: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    evictSessionCaches: mocks.evictSessionCaches,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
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
  mocks.evictSessionCaches.mockResolvedValue(undefined);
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

    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();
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

    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();
  });

  it("revokes all sessions and writes audit log in one atomic CTE, evicts Redis caches, and preserves sliding cookie", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*username,\s*role/i.test(sql)) {
          return [
            { id: 12, username: "Target_12", role: "member", disabled_at: null },
          ];
        }
        return [
          {
            user_updated: true,
            session_version: 5,
            token_hashes: ["tok-a", "tok-b"],
          },
        ];
      }),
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

    const cteCall = queries.find((q) => /WITH\s+bumped_user\s+AS/i.test(q.sql));
    expect(cteCall).toBeDefined();
    expect(cteCall!.sql).toMatch(/session_version\s*=\s*session_version\s*\+\s*1/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(cteCall!.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(cteCall!.sql).toMatch(/WHERE\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+bumped_user\s*\)/i);
    expect(cteCall!.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(cteCall!.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(cteCall!.params).toEqual([
      12,
      1,
      "admin",
      "user.force_logout",
      "user",
      "12",
      "强制下线成员 Target_12",
      JSON.stringify({ targetUsername: "Target_12" }),
      999,
    ]);
    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(["tok-a", "tok-b"], {
      userId: 12,
      minSessionVersion: 5,
    });
  });
});
