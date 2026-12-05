import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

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

import { GET, runtime } from "@/app/api/me/interactions/route";

const MEMBER_USER = {
  id: 33,
  username: "Sora_33",
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/me/interactions", () => {
  it("runs on nodejs runtime and returns Visitor defaults with ZERO DB hits", async () => {
    expect(runtime).toBe("nodejs");
    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });

    const res = await GET(
      new NextRequest("http://localhost:3000/api/me/interactions?ids=1,2,3")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      authenticated: false,
      bookmarks: [],
      likes: [],
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("skips DB interaction queries when ids are missing or all invalid", async () => {
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-33",
      refreshedCookieValue: "renewed-33",
    });

    const res = await GET(
      new NextRequest("http://localhost:3000/api/me/interactions?ids=0,-2,abc")
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-33");
    await expect(res.json()).resolves.toEqual({
      authenticated: true,
      bookmarks: [],
      likes: [],
    });
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("deduplicates, caps ids at 50, and queries user_bookmarks + user_likes with ANY($2::int[])", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (sql.includes("user_bookmarks")) {
          return [{ gallery_id: 1 }, { gallery_id: 50 }];
        }
        if (sql.includes("user_likes")) {
          return [{ gallery_id: 2 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-33",
      refreshedCookieValue: null,
    });

    const overCapIds = [
      1,
      1,
      "bad",
      -9,
      ...Array.from({ length: 65 }, (_, idx) => idx + 2),
    ].join(",");

    const res = await GET(
      new NextRequest(
        `http://localhost:3000/api/me/interactions?ids=${encodeURIComponent(overCapIds)}`
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      authenticated: true,
      bookmarks: [1, 50],
      likes: [2],
    });

    const interactionQueries = queries.filter(
      (q) => q.sql.includes("user_bookmarks") || q.sql.includes("user_likes")
    );
    expect(interactionQueries).toHaveLength(2);
    for (const q of interactionQueries) {
      expect(q.sql).toMatch(
        /WHERE\s+user_id\s*=\s*\$1[\s\S]*AND\s+gallery_id\s*=\s*ANY\(\$2::int\[\]\)[\s\S]*AND\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+galleries\s+g[\s\S]*g\.hidden_at\s+IS\s+NOT\s+NULL\s*\)/i
      );
      expect(q.params[0]).toBe(33);
      expect(q.params[1]).toHaveLength(50);
      expect((q.params[1] as number[])[0]).toBe(1);
      expect((q.params[1] as number[])[49]).toBe(50);
    }
  });

  it("excludes hidden galleries from bookmarks and likes via SQL NOT EXISTS and secondary getHiddenGalleryIds filter", async () => {
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (sql.includes("user_bookmarks")) {
          // Simulate a row slipping through SQL mock to prove secondary guard also filters it
          return [{ gallery_id: 10 }, { gallery_id: 20 }];
        }
        if (sql.includes("user_likes")) {
          return [{ gallery_id: 20 }, { gallery_id: 30 }];
        }
        if (/SELECT\s+id\s+FROM\s+galleries[\s\S]*hidden_at\s+IS\s+NOT\s+NULL/i.test(sql)) {
          return [{ id: 20 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-33",
      refreshedCookieValue: null,
    });

    const res = await GET(
      new NextRequest("http://localhost:3000/api/me/interactions?ids=10,20,30")
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      authenticated: true,
      bookmarks: [10],
      likes: [30],
    });
  });

  it("returns calm Chinese 503 when session or database fails", async () => {
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const res1 = await GET(
      new NextRequest("http://localhost:3000/api/me/interactions?ids=1,2")
    );
    expect(res1.status).toBe(503);
    expect(res1.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res1.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-33",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("connection lost")),
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res2 = await GET(
      new NextRequest("http://localhost:3000/api/me/interactions?ids=1,2")
    );
    errSpy.mockRestore();
    expect(res2.status).toBe(503);
    await expect(res2.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
