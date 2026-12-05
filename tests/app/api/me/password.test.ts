import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { hashPassword, hashSessionToken, verifyPassword } from "@/lib/auth-crypto";
import { AccountDbUnavailableError, SESSION_COOKIE_NAME } from "@/lib/auth-session";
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

import { POST, runtime } from "@/app/api/me/password/route";

const MEMBER: AuthUser = {
  id: 31,
  username: "PwdMember",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeReq(
  body: unknown,
  opts: {
    origin?: string | null;
    contentType?: string | null;
    sessionToken?: string | null;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  if (opts.sessionToken) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.sessionToken}`;
  }
  return new NextRequest("http://localhost:3000/api/me/password", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    user: MEMBER,
    tokenHash: hashSessionToken("current-device-token"),
    refreshedCookieValue: null,
  });
});

describe("POST /api/me/password", () => {
  it("enforces runtime, CSRF, JSON body, auth (401/503), and payload validation (400)", async () => {
    expect(runtime).toBe("nodejs");

    const badOrigin = await POST(
      makeReq(
        { currentPassword: "OldPassword1!", newPassword: "NewPassword1!" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await POST(
      makeReq(
        { currentPassword: "OldPassword1!", newPassword: "NewPassword1!" },
        { contentType: "text/plain" }
      )
    );
    expect(badType.status).toBe(400);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(unauth.status).toBe(401);

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const sessDown = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(sessDown.status).toBe(503);

    const missingCurrent = await POST(makeReq({ newPassword: "NewPassword1!" }));
    expect(missingCurrent.status).toBe(400);

    const badNewPw = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "short" })
    );
    expect(badNewPw.status).toBe(400);
  });

  it("rejects wrong currentPassword (403), updates hash, revokes ONLY other device sessions & caches, and keeps current session active", async () => {
    const oldHash = await hashPassword("OldPassword1!");
    const currentHash = hashSessionToken("current-device-token");
    const otherHash = hashSessionToken("other-device-token");
    let updatedHash = oldHash;

    const store = new Map<string, unknown>([
      [`auth:sess:${currentHash}`, JSON.stringify({ userId: 31 })],
      [`auth:sess:${otherHash}`, JSON.stringify({ userId: 31 })],
    ]);
    const redis = {
      del: vi.fn(async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (store.delete(k)) count += 1;
        }
        return count;
      }),
    };
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+password_hash\s+FROM\s+users/i.test(sql)) {
          return [{ password_hash: updatedHash }];
        }
        if (/UPDATE\s+users\s+SET\s+password_hash/i.test(sql)) {
          updatedHash = String(params[1] ?? "");
          return [{ id: 31 }];
        }
        if (/DELETE\s+FROM\s+user_sessions/i.test(sql)) {
          return [{ token_hash: otherHash }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const wrongPw = await POST(
      makeReq({
        currentPassword: "WrongPassword!",
        newPassword: "NewPassword1!",
      })
    );
    expect(wrongPw.status).toBe(403);
    expect(updatedHash).toBe(oldHash);
    expect(redis.del).not.toHaveBeenCalled();

    const okRes = await POST(
      makeReq({
        currentPassword: "OldPassword1!",
        newPassword: "NewStrongPassword2!",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("set-cookie")).toBeNull();
    await expect(okRes.json()).resolves.toEqual({ ok: true });

    expect(await verifyPassword("NewStrongPassword2!", updatedHash)).toBe(true);
    const updateQuery = queries.find((q) =>
      /UPDATE\s+users\s+SET\s+password_hash/i.test(q.sql)
    );
    expect(updateQuery?.sql).toMatch(/must_change_password\s*=\s*FALSE/i);
    expect(
      queries.some(
        (q) =>
          /DELETE\s+FROM\s+user_sessions[\s\S]*token_hash\s*<>\s*\$2/i.test(q.sql) &&
          q.params[0] === 31 &&
          q.params[1] === currentHash
      )
    ).toBe(true);
    expect(redis.del).toHaveBeenCalledWith(`auth:sess:${otherHash}`);
    expect(redis.del).toHaveBeenCalledWith(`auth:sess:${currentHash}`);
    expect(store.has(`auth:sess:${otherHash}`)).toBe(false);
    expect(store.has(`auth:sess:${currentHash}`)).toBe(false);
  });

  it("returns calm 503 when database is unavailable", async () => {
    mocks.getDb.mockReturnValueOnce(null);
    const res = await POST(
      makeReq({ currentPassword: "OldPassword1!", newPassword: "NewPassword1!" })
    );
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
