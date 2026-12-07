import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

import { AccountDbUnavailableError } from "@/lib/auth-session";
import { GET, runtime } from "@/app/api/galleries/[id]/engagement/route";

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

function makeReq(id: string): NextRequest {
  return new NextRequest(`http://localhost:3000/api/galleries/${id}/engagement`);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    user: null,
    tokenHash: null,
    refreshedCookieValue: null,
  });
});

describe("GET /api/galleries/[id]/engagement", () => {
  it("validates positive gallery id on nodejs runtime with private no-store", async () => {
    expect(runtime).toBe("nodejs");

    for (const badId of ["0", "-4", "abc", "12.5", "9999999999"]) {
      const res = await GET(makeReq(badId), {
        params: Promise.resolve({ id: badId }),
      });
      expect(res.status).toBe(400);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(mocks.getSession).not.toHaveBeenCalled();
  });

  it("serves cached like counts while separately verifying gallery visibility", async () => {
    const redis = {
      get: vi.fn(async (key: string) => {
        if (key === "gallery:vis:447") return "visible";
        if (key === "gallery:likes:447") return 23;
        if (key === "gallery:hidden:ready") return "1";
        return null;
      }),
      set: vi.fn(),
      ttl: vi.fn().mockResolvedValue(300),
      sismember: vi.fn().mockResolvedValue(0),
    };
    const db: DbClient = { query: vi.fn().mockResolvedValue([]) };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(null);

    const hitWhenNoDb = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(hitWhenNoDb.status).toBe(200);
    expect(hitWhenNoDb.headers.get("Cache-Control")).toBe("private, no-store");
    expect(redis.get).toHaveBeenCalledWith("gallery:vis:447");
    expect(redis.get).toHaveBeenCalledWith("gallery:likes:447");
    await expect(hitWhenNoDb.json()).resolves.toEqual({
      galleryId: 447,
      likeCount: 23,
      authenticated: false,
      bookmarked: false,
      liked: false,
    });

    mocks.getDb.mockReturnValue(db);
    await GET(makeReq("447"), { params: Promise.resolve({ id: "447" }) });
    expect(db.query).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/SELECT hidden_at/), [447]);
  });

  it("falls back to Neon on Redis miss for Visitors, caches like count for 300s without writing visible cache keys, and returns 503 if Neon fails", async () => {
    const redis = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
    };
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+hidden_at\s+FROM\s+galleries/i.test(sql)) return [];
        if (/COUNT\(\*\)/i.test(sql)) return [{ count: 8 }];
        return [];
      }),
    };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    const res = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(res.status).toBe(200);
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(redis.set).not.toHaveBeenCalledWith(
      "gallery:vis:447",
      expect.anything(),
      expect.anything()
    );
    expect(redis.set).toHaveBeenCalledWith("gallery:likes:447", 8, { ex: 300 });
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      likeCount: 8,
      authenticated: false,
      bookmarked: false,
      liked: false,
    });

    mocks.getDb.mockReturnValue(null);
    const unavailableRes = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(unavailableRes.status).toBe(503);
    await expect(unavailableRes.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });

  it("returns 404 Not Found for hidden galleries for both Visitors and Members", async () => {
    const redis = {
      get: vi.fn(async (key: string) =>
        key === "gallery:vis:447" ? "hidden" : 99
      ),
      set: vi.fn(),
    };
    const db: DbClient = { query: vi.fn() };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);

    const visitorRes = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(visitorRes.status).toBe(404);
    expect(visitorRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitorRes.json()).resolves.toEqual({ error: "Not Found" });
    expect(db.query).not.toHaveBeenCalled();

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: null,
    });
    const memberRes = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(memberRes.status).toBe(404);
    expect(memberRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(memberRes.json()).resolves.toEqual({ error: "Not Found" });
    expect(db.query).not.toHaveBeenCalled();
  });

  it("returns Member bookmarked & liked state alongside likeCount and refreshes sliding session cookie", async () => {
    const redis = {
      get: vi.fn(async (key: string) => {
        if (key === "gallery:vis:447") return "visible";
        if (key === "gallery:likes:447") return 19;
        return null;
      }),
      set: vi.fn(),
    };
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/user_bookmarks/i.test(sql) && /user_likes/i.test(sql)) {
          expect(params).toEqual([7, 447]);
          return [{ bookmarked: true, liked: false }];
        }
        return [];
      }),
    };
    mocks.getRedis.mockReturnValue(redis);
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER,
      tokenHash: "tok-hash",
      refreshedCookieValue: "renewed-token-789",
    });

    const res = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-token-789");
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      likeCount: 19,
      authenticated: true,
      bookmarked: true,
      liked: false,
    });

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessErr = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(sessErr.status).toBe(503);

    mocks.getDb.mockReturnValueOnce(null);
    const memberNoDb = await GET(makeReq("447"), {
      params: Promise.resolve({ id: "447" }),
    });
    expect(memberNoDb.status).toBe(503);
  });
});
