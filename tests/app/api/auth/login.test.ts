import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  checkAuthLoginIpRateLimit: vi.fn(),
  checkAuthLoginUserRateLimit: vi.fn(),
  createSession: vi.fn(),
  verifyPasswordOrDummy: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/rate-limit", () => ({
  checkAuthLoginIpRateLimit: mocks.checkAuthLoginIpRateLimit,
  checkAuthLoginUserRateLimit: mocks.checkAuthLoginUserRateLimit,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    createSession: mocks.createSession,
  };
});

vi.mock("@/lib/auth-crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-crypto")>();
  return {
    ...original,
    verifyPasswordOrDummy: mocks.verifyPasswordOrDummy,
  };
});

import { POST, runtime } from "@/app/api/auth/login/route";
import { SessionCreationRejectedError } from "@/lib/auth-session";

function makeLoginRequest(
  body: unknown,
  opts: {
    origin?: string | null;
    contentType?: string | null;
    ip?: string;
  } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  if (opts.ip) {
    headers["x-forwarded-for"] = opts.ip;
  }
  return new NextRequest("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkAuthLoginIpRateLimit.mockResolvedValue({
    allowed: true,
    limit: 20,
    remaining: 19,
    resetMs: 0,
  });
  mocks.checkAuthLoginUserRateLimit.mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetMs: 0,
  });
  mocks.verifyPasswordOrDummy.mockResolvedValue(true);
  mocks.createSession.mockResolvedValue({
    token: "login-token-456",
    tokenHash: "hash-456",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
});

describe("POST /api/auth/login", () => {
  it("enforces CSRF, JSON, IP rate limit, and user rate limit before Neon queries", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const badOrigin = await POST(
      makeLoginRequest(
        { username: "Alice_01", password: "password123" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);

    mocks.checkAuthLoginIpRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 20,
      remaining: 0,
      resetMs: 12_000,
    });
    const ipLimited = await POST(
      makeLoginRequest(
        { username: "Alice_01", password: "password123" },
        { ip: "198.51.100.4" }
      )
    );
    expect(ipLimited.status).toBe(429);
    expect(ipLimited.headers.get("Retry-After")).toBe("12");
    expect(ipLimited.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.checkAuthLoginUserRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 25_000,
    });
    const userLimited = await POST(
      makeLoginRequest({ username: "  Alice_01 ", password: "password123" })
    );
    expect(userLimited.status).toBe(429);
    expect(userLimited.headers.get("Retry-After")).toBe("25");
    expect(mocks.checkAuthLoginUserRateLimit).toHaveBeenCalledWith("alice_01");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("runs dummy password check when user is missing and returns uniform 401 on bad credentials", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([]),
    });
    mocks.verifyPasswordOrDummy.mockResolvedValueOnce(false);

    const missingRes = await POST(
      makeLoginRequest({ username: "NoSuchUser", password: "password123" })
    );
    expect(missingRes.status).toBe(401);
    expect(missingRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.verifyPasswordOrDummy).toHaveBeenCalledWith("password123", null);
    const missingBody = await missingRes.json();

    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([
        {
          id: 5,
          username: "Alice_01",
          password_hash: "scrypt$16384$8$1$salt$hash",
          email: null,
          email_verified_at: null,
          history_paused: false,
          created_at: "2026-10-01T00:00:00.000Z",
        },
      ]),
    });
    mocks.verifyPasswordOrDummy.mockResolvedValueOnce(false);

    const wrongPassRes = await POST(
      makeLoginRequest({ username: "alice_01", password: "wrong-password" })
    );
    expect(wrongPassRes.status).toBe(401);
    expect(await wrongPassRes.json()).toEqual(missingBody);
  });

  it("issues vg_session cookie and returns user on valid credentials", async () => {
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([
        {
          id: "5",
          username: "Alice_01",
          password_hash: "scrypt$16384$8$1$salt$hash",
          email: "alice@qq.com",
          email_verified_at: "2026-10-02T00:00:00.000Z",
          history_paused: true,
          created_at: "2026-10-01T00:00:00.000Z",
        },
      ]),
    });

    const res = await POST(
      makeLoginRequest({ username: "alice_01", password: "  password 123 " })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=login-token-456");
    expect(mocks.verifyPasswordOrDummy).toHaveBeenCalledWith(
      "  password 123 ",
      "scrypt$16384$8$1$salt$hash"
    );
    await expect(res.json()).resolves.toEqual({
      user: {
        id: 5,
        username: "Alice_01",
        role: "member",
        mustChangePassword: false,
        hasEmail: true,
        emailMasked: "al***@qq.com",
        historyPaused: true,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });
  });

  it("verifies password BEFORE checking disabled_at and returns 403 for disabled accounts", async () => {
    const queries: string[] = [];
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        return [
          {
            id: 9,
            username: "BannedUser",
            password_hash: "scrypt$16384$8$1$salt$hash",
            role: "member",
            must_change_password: false,
            disabled_at: "2026-12-01T00:00:00.000Z",
            email: null,
            email_verified_at: null,
            history_paused: false,
            created_at: "2026-10-01T00:00:00.000Z",
          },
        ];
      }),
    });

    // Wrong password on disabled user MUST still return 401 (no state leak)
    mocks.verifyPasswordOrDummy.mockResolvedValueOnce(false);
    const wrongPassRes = await POST(
      makeLoginRequest({ username: "BannedUser", password: "wrong-password" })
    );
    expect(wrongPassRes.status).toBe(401);
    expect(mocks.createSession).not.toHaveBeenCalled();

    // Correct password on disabled user -> 403 without creating session
    mocks.verifyPasswordOrDummy.mockResolvedValueOnce(true);
    const disabledRes = await POST(
      makeLoginRequest({ username: "BannedUser", password: "correct-password" })
    );
    expect(disabledRes.status).toBe(403);
    expect(disabledRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(disabledRes.json()).resolves.toEqual({
      error: "该账号已被停用",
    });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(queries[0]).toMatch(/disabled_at/i);
    expect(queries[0]).toMatch(/role/i);
    expect(queries[0]).toMatch(/must_change_password/i);
  });

  it("returns 400 on missing/empty fields and 503 when Neon is unavailable", async () => {
    const emptyRes = await POST(
      makeLoginRequest({ username: "  ", password: "password123" })
    );
    expect(emptyRes.status).toBe(400);

    mocks.getDb.mockReturnValue(null);
    const noDbRes = await POST(
      makeLoginRequest({ username: "Alice_01", password: "password123" })
    );
    expect(noDbRes.status).toBe(503);
    await expect(noDbRes.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });

  it("re-verifies password hash and session_version during createSession and rejects concurrent password changes (401) or bans (403)", async () => {
    const queries: string[] = [];
    let recheckDisabledAt: string | null = null;
    const db: DbClient = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql);
        if (/SELECT\s+disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ disabled_at: recheckDisabledAt }];
        }
        return [
          {
            id: 5,
            username: "Alice_01",
            password_hash: "scrypt$16384$8$1$salt$hash",
            role: "member",
            must_change_password: false,
            disabled_at: null,
            session_version: 3,
            email: null,
            email_verified_at: null,
            history_paused: false,
            created_at: "2026-10-01T00:00:00.000Z",
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    // Concurrent password change / session version bump -> 401 without cookie
    mocks.createSession.mockRejectedValueOnce(new SessionCreationRejectedError());
    const changedRes = await POST(
      makeLoginRequest({ username: "Alice_01", password: "password123" })
    );
    expect(changedRes.status).toBe(401);
    expect(changedRes.headers.get("set-cookie")).toBeNull();
    await expect(changedRes.json()).resolves.toEqual({
      error: "登录状态已变更，请重试",
    });
    expect(queries[0]).toMatch(/session_version/i);
    expect(mocks.createSession).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ id: 5 }),
      {
        expectedPasswordHash: "scrypt$16384$8$1$salt$hash",
        expectedSessionVersion: 3,
      }
    );

    // Concurrent ban during login -> 403 without cookie
    recheckDisabledAt = "2026-12-06T00:00:00.000Z";
    mocks.createSession.mockRejectedValueOnce(new SessionCreationRejectedError());
    const bannedRes = await POST(
      makeLoginRequest({ username: "Alice_01", password: "password123" })
    );
    expect(bannedRes.status).toBe(403);
    expect(bannedRes.headers.get("set-cookie")).toBeNull();
    await expect(bannedRes.json()).resolves.toEqual({
      error: "该账号已被停用",
    });
  });
});
