import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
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

import { GET, runtime } from "@/app/api/admin/audit-logs/route";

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

function makeReq(query = ""): NextRequest {
  return new NextRequest(`http://localhost:3000/api/admin/audit-logs${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/admin/audit-logs", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await GET(makeReq());
    expect(visitor.status).toBe(404);
    expect(visitor.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await GET(makeReq());
    expect(member.status).toBe(404);
    await expect(member.json()).resolves.toEqual({ error: "Not Found" });

    expect(db.query).not.toHaveBeenCalled();
  });

  it("returns paginated audit logs with clamped paging and sliding renewal cookie for admin", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) {
          return [{ total: 1 }];
        }
        return [
          {
            id: 5,
            actor_user_id: 1,
            actor_username: "admin",
            action: "user.logout",
            target_type: "user",
            target_id: "12",
            summary: "强制下线 Member_12",
            metadata: {},
            created_at: "2026-12-06T02:00:00.000Z",
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await GET(makeReq("?limit=100&offset=0"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 5,
          actorUserId: 1,
          actorUsername: "admin",
          action: "user.logout",
          targetType: "user",
          targetId: "12",
          summary: "强制下线 Member_12",
          metadata: {},
          createdAt: "2026-12-06T02:00:00.000Z",
        },
      ],
      total: 1,
      has_next: false,
      next_offset: 1,
    });

    // limit=100 is clamped to 48 by validateMePaging
    const listQuery = queries.find((q) => /LIMIT\s+\$1\s+OFFSET\s+\$2/i.test(q.sql));
    expect(listQuery?.params).toEqual([48, 0]);

    // Invalid or oversized paging params return 400 before querying Neon
    queries.length = 0;
    const badOffset = await GET(makeReq("?offset=999999999999999999999"));
    expect(badOffset.status).toBe(400);
    await expect(badOffset.json()).resolves.toEqual({ error: "无效的分页参数" });
    expect(queries).toHaveLength(0);
  });

  it("returns calm 503 when audit log query fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("connection reset")),
    });

    const res = await GET(makeReq());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });
});
