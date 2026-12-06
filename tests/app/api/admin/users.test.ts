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

import { GET, runtime } from "@/app/api/admin/users/route";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: false,
  hasEmail: true,
  emailMasked: "ad***@example.com",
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
  return new NextRequest(`http://localhost:3000/api/admin/users${query}`);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/admin/users", () => {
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

  it("queries paginated members with search escaping, status filter, masked email, interaction counts, and never leaks password_hash", async () => {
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
          return [{ total: 3 }];
        }
        return [
          {
            id: "12",
            username: "Alice_100%",
            role: "member",
            must_change_password: false,
            email: "alice@qq.com",
            email_verified_at: "2026-11-01T00:00:00.000Z",
            disabled_at: "2026-12-05T10:00:00.000Z",
            disabled_reason: "异常刷赞",
            history_paused: true,
            created_at: new Date("2026-10-02T00:00:00.000Z"),
            bookmark_count: "14",
            like_count: "9",
            active_session_count: "2",
            password_hash: "should_never_be_selected_or_returned",
          },
          {
            id: 1,
            username: "admin",
            role: "admin",
            must_change_password: true,
            email: null,
            email_verified_at: null,
            disabled_at: null,
            disabled_reason: null,
            history_paused: false,
            created_at: "2026-10-01T00:00:00.000Z",
            bookmark_count: 0,
            like_count: 0,
            active_session_count: 1,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await GET(
      makeReq("?q=Alice_100%25&filter=disabled&limit=100&offset=1")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 12,
          username: "Alice_100%",
          role: "member",
          mustChangePassword: false,
          hasEmail: true,
          emailMasked: "al***@qq.com",
          disabledAt: "2026-12-05T10:00:00.000Z",
          disabledReason: "异常刷赞",
          historyPaused: true,
          createdAt: "2026-10-02T00:00:00.000Z",
          bookmarkCount: 14,
          likeCount: 9,
          activeSessionCount: 2,
        },
        {
          id: 1,
          username: "admin",
          role: "admin",
          mustChangePassword: true,
          hasEmail: false,
          emailMasked: null,
          disabledAt: null,
          disabledReason: null,
          historyPaused: false,
          createdAt: "2026-10-01T00:00:00.000Z",
          bookmarkCount: 0,
          likeCount: 0,
          activeSessionCount: 1,
        },
      ],
      total: 3,
      has_next: false,
      next_offset: 3,
    });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("alice@qq.com");
    expect(serialized).not.toContain("password_hash");
    expect(serialized).not.toContain("should_never_be_selected_or_returned");

    const listQuery = queries.find((q) => /FROM\s+users\s+u/i.test(q.sql) && /LIMIT/i.test(q.sql));
    expect(listQuery).toBeDefined();
    expect(listQuery!.sql).not.toContain("password_hash");
    expect(listQuery!.sql).toMatch(/disabled_at\s+IS\s+NOT\s+NULL/i);
    expect(listQuery!.sql).toMatch(/username_lower/i);
    expect(listQuery!.sql).toMatch(/email_lower/i);
    expect(listQuery!.params).toEqual(["%alice\\_100\\%%", 48, 1]);

    const countQuery = queries.find((q) => /COUNT\(\*\)::int\s+AS\s+total/i.test(q.sql));
    expect(countQuery?.params).toEqual(["%alice\\_100\\%%"]);
  });

  it("supports verified filter, empty q, and returns calm 503 when DB query fails", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) return [{ total: 0 }];
        return [];
      }),
    });

    const verifiedRes = await GET(makeReq("?filter=verified&limit=10&offset=0"));
    expect(verifiedRes.status).toBe(200);
    await expect(verifiedRes.json()).resolves.toEqual({
      items: [],
      total: 0,
      has_next: false,
      next_offset: 0,
    });
    expect(queries[0]!.sql).toMatch(/email_lower\s+IS\s+NOT\s+NULL/i);
    expect(queries[0]!.sql).toMatch(/email_verified_at\s+IS\s+NOT\s+NULL/i);

    // Invalid/oversized paging params return 400 before querying Neon
    const dbSpy: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValueOnce(dbSpy);
    const badPaging = await GET(makeReq("?offset=100001"));
    expect(badPaging.status).toBe(400);
    await expect(badPaging.json()).resolves.toEqual({ error: "无效的分页参数" });
    expect(dbSpy.query).not.toHaveBeenCalled();

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("neon error")),
    });
    const failRes = await GET(makeReq());
    expect(failRes.status).toBe(503);
    await expect(failRes.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });
});
