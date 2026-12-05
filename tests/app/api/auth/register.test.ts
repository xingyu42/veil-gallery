import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  checkAuthRegisterRateLimit: vi.fn(),
  createSession: vi.fn(),
  hashPassword: vi.fn(),
  isRegistrationPaused: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/site-controls", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/site-controls")>();
  return {
    ...original,
    isRegistrationPaused: mocks.isRegistrationPaused,
  };
});

vi.mock("@/lib/rate-limit", () => ({
  checkAuthRegisterRateLimit: mocks.checkAuthRegisterRateLimit,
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
    hashPassword: mocks.hashPassword,
  };
});

import { POST, runtime } from "@/app/api/auth/register/route";

function makeRegisterRequest(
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
  return new NextRequest("http://localhost:3000/api/auth/register", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkAuthRegisterRateLimit.mockResolvedValue({
    allowed: true,
    limit: 5,
    remaining: 4,
    resetMs: 0,
  });
  mocks.hashPassword.mockResolvedValue("scrypt$16384$8$1$salt$hash");
  mocks.isRegistrationPaused.mockResolvedValue(false);
  mocks.createSession.mockResolvedValue({
    token: "session-token-123",
    tokenHash: "hash-123",
    expiresAt: "2027-01-01T00:00:00.000Z",
  });
});

describe("POST /api/auth/register", () => {
  it("enforces same-origin CSRF, JSON content-type, and rate limit before touching Neon", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const badOrigin = await POST(
      makeRegisterRequest(
        { username: "Alice_01", password: "password123" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await POST(
      makeRegisterRequest("username=Alice_01", { contentType: "text/plain" })
    );
    expect(badType.status).toBe(400);

    mocks.checkAuthRegisterRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 5,
      remaining: 0,
      resetMs: 30_000,
    });
    const limited = await POST(
      makeRegisterRequest(
        { username: "Alice_01", password: "password123" },
        { ip: "203.0.113.10" }
      )
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("30");
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.checkAuthRegisterRateLimit).toHaveBeenCalledWith("203.0.113.10");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("validates username and password format and rejects reserved usernames with 400", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const reserved = await POST(
      makeRegisterRequest({ username: "admin", password: "password123" })
    );
    expect(reserved.status).toBe(400);

    const shortPass = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "1234567" })
    );
    expect(shortPass.status).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it("creates user with null email, issues vg_session cookie, and returns 201", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [
          {
            registration_paused: false,
            id: "12",
            username: "Alice_01",
            email: null,
            email_verified_at: null,
            history_paused: false,
            created_at: "2026-10-01T00:00:00.000Z",
            session_version: 1,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await POST(
      makeRegisterRequest({
        username: "  Alice_01  ",
        password: "  password 123  ",
      })
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=session-token-123");
    expect(res.headers.get("set-cookie")).toContain("HttpOnly");
    expect(res.headers.get("set-cookie")).toMatch(/SameSite=lax/i);

    expect(mocks.hashPassword).toHaveBeenCalledWith("  password 123  ");
    expect(queries[0]!.sql).toMatch(/pg_advisory_xact_lock\(704200201\)/i);
    expect(queries[0]!.sql).toMatch(/FROM\s+sync_state/i);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+users/i);
    expect(queries[0]!.sql).toMatch(/WHERE\s+paused\s*=\s*FALSE/i);
    expect(queries[0]!.sql).toMatch(/RETURNING[\s\S]*\brole\b[\s\S]*\bmust_change_password\b/i);
    expect(queries[0]!.params).toEqual([
      "Alice_01",
      "alice_01",
      "scrypt$16384$8$1$salt$hash",
    ]);

    const body = await res.json();
    expect(body).toEqual({
      user: {
        id: 12,
        username: "Alice_01",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });
  });

  it("returns 403 when registration is atomically paused during CTE insert, 409 on duplicate username, and 503 on DB failure", async () => {
    // Concurrent pause committed after fast-path check -> CTE sees registration_paused: true and returns 403 without creating session
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([{ registration_paused: true, id: null }]),
    });
    const atomicPaused = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(atomicPaused.status).toBe(403);
    await expect(atomicPaused.json()).resolves.toEqual({
      error: "当前暂停新用户注册，请稍后再试",
    });
    expect(mocks.createSession).not.toHaveBeenCalled();

    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([{ registration_paused: false, id: null }]),
    });
    const dupConflict = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(dupConflict.status).toBe(409);

    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(
        Object.assign(new Error("duplicate key value"), { code: "23505" })
      ),
    });
    const dupUnique = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(dupUnique.status).toBe(409);

    mocks.getDb.mockReturnValue(null);
    const noDb = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(noDb.status).toBe(503);
    await expect(noDb.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon timeout")),
    });
    const dbErr = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(dbErr.status).toBe(503);
    errSpy.mockRestore();
  });

  it("returns 403 when open registration is paused without hashing passwords or inserting users", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);

    const res = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );

    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "当前暂停新用户注册，请稍后再试",
    });
    expect(mocks.isRegistrationPaused).toHaveBeenCalledWith(db);
    expect(mocks.hashPassword).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();

    // Paused check runs after rate-limit, BEFORE body validation (400) and BEFORE getDb() 503
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);
    const badJsonWhilePaused = await POST(makeRegisterRequest("{invalid-json"));
    expect(badJsonWhilePaused.status).toBe(403);
    await expect(badJsonWhilePaused.json()).resolves.toEqual({
      error: "当前暂停新用户注册，请稍后再试",
    });

    mocks.isRegistrationPaused.mockResolvedValueOnce(true);
    const invalidPayloadWhilePaused = await POST(
      makeRegisterRequest({ username: "admin", password: "123" })
    );
    expect(invalidPayloadWhilePaused.status).toBe(403);

    mocks.getDb.mockReturnValueOnce(null);
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);
    const nullDbCachedPaused = await POST(
      makeRegisterRequest({ username: "Alice_01", password: "password123" })
    );
    expect(nullDbCachedPaused.status).toBe(403);
    expect(mocks.isRegistrationPaused).toHaveBeenLastCalledWith(undefined);

    // IP rate-limit still executes before isRegistrationPaused
    mocks.isRegistrationPaused.mockClear();
    mocks.checkAuthRegisterRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 5,
      remaining: 0,
      resetMs: 10_000,
    });
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);
    const rateLimitedFirst = await POST(
      makeRegisterRequest(
        { username: "Alice_01", password: "password123" },
        { ip: "203.0.113.11" }
      )
    );
    expect(rateLimitedFirst.status).toBe(429);
    expect(mocks.isRegistrationPaused).not.toHaveBeenCalled();
  });
});
