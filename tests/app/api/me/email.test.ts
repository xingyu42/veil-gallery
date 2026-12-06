import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { hashPassword } from "@/lib/auth-crypto";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";
import {
  EmailDeliveryError,
  hashVerificationCode,
} from "@/lib/email-resend";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  invalidateUserSessionCaches: vi.fn(),
  checkAuthEmailCooldownRateLimit: vi.fn(),
  checkAuthEmailHourEmailRateLimit: vi.fn(),
  checkAuthEmailHourIpRateLimit: vi.fn(),
  checkMeSensitivePasswordRateLimit: vi.fn(),
  sendVerificationCodeEmail: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    invalidateUserSessionCaches: mocks.invalidateUserSessionCaches,
  };
});

vi.mock("@/lib/rate-limit", () => ({
  checkAuthEmailCooldownRateLimit: mocks.checkAuthEmailCooldownRateLimit,
  checkAuthEmailHourEmailRateLimit: mocks.checkAuthEmailHourEmailRateLimit,
  checkAuthEmailHourIpRateLimit: mocks.checkAuthEmailHourIpRateLimit,
  checkMeSensitivePasswordRateLimit: mocks.checkMeSensitivePasswordRateLimit,
}));

vi.mock("@/lib/email-resend", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/email-resend")>();
  return {
    ...original,
    sendVerificationCodeEmail: mocks.sendVerificationCodeEmail,
  };
});

import {
  DELETE as unbindEmailDELETE,
  runtime as unbindRuntime,
} from "@/app/api/me/email/route";
import {
  POST as requestCodePOST,
  runtime as requestCodeRuntime,
} from "@/app/api/me/email/request-code/route";
import {
  POST as verifyPOST,
  runtime as verifyRuntime,
} from "@/app/api/me/email/verify/route";

const MEMBER_UNBOUND: AuthUser = {
  id: 21,
  username: "MailUser",
  role: "member",
  mustChangePassword: false,
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const ORIGINAL_ENV = {
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
};

function makeJsonReq(
  url: string,
  method: "POST" | "DELETE",
  body: unknown,
  opts: { origin?: string | null; contentType?: string | null } = {}
) {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.contentType !== null) {
    headers["content-type"] = opts.contentType ?? "application/json";
  }
  return new NextRequest(url, {
    method,
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function allowAllLimits() {
  mocks.checkAuthEmailCooldownRateLimit.mockResolvedValue({
    allowed: true,
    limit: 1,
    remaining: 0,
    resetMs: 0,
  });
  mocks.checkAuthEmailHourEmailRateLimit.mockResolvedValue({
    allowed: true,
    limit: 5,
    remaining: 4,
    resetMs: 0,
  });
  mocks.checkAuthEmailHourIpRateLimit.mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetMs: 0,
  });
  mocks.checkMeSensitivePasswordRateLimit.mockResolvedValue({
    allowed: true,
    limit: 10,
    remaining: 9,
    resetMs: 0,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.EMAIL_FROM = "Veil Gallery <noreply@mail.example.com>";
  allowAllLimits();
  mocks.getSession.mockResolvedValue({
    user: MEMBER_UNBOUND,
    tokenHash: "sess-hash-21",
    refreshedCookieValue: null,
  });
  mocks.invalidateUserSessionCaches.mockResolvedValue(undefined);
  mocks.sendVerificationCodeEmail.mockResolvedValue(undefined);
});

afterEach(() => {
  if (ORIGINAL_ENV.RESEND_API_KEY === undefined) {
    delete process.env.RESEND_API_KEY;
  } else {
    process.env.RESEND_API_KEY = ORIGINAL_ENV.RESEND_API_KEY;
  }
  if (ORIGINAL_ENV.EMAIL_FROM === undefined) {
    delete process.env.EMAIL_FROM;
  } else {
    process.env.EMAIL_FROM = ORIGINAL_ENV.EMAIL_FROM;
  }
});

describe("POST /api/me/email/request-code", () => {
  it("enforces runtime, CSRF, JSON body, 404 when email disabled, 401/503 auth, and email format", async () => {
    expect(requestCodeRuntime).toBe("nodejs");

    const badOrigin = await requestCodePOST(
      makeJsonReq(
        "http://localhost:3000/api/me/email/request-code",
        "POST",
        { email: "user@qq.com" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await requestCodePOST(
      makeJsonReq(
        "http://localhost:3000/api/me/email/request-code",
        "POST",
        { email: "user@qq.com" },
        { contentType: "text/plain" }
      )
    );
    expect(badType.status).toBe(400);

    delete process.env.RESEND_API_KEY;
    const disabledRes = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "user@qq.com",
      })
    );
    expect(disabledRes.status).toBe(404);
    expect(disabledRes.headers.get("Cache-Control")).toBe("private, no-store");

    process.env.RESEND_API_KEY = "re_test_key";
    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "user@qq.com",
      })
    );
    expect(unauth.status).toBe(401);

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const dbDown = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "user@qq.com",
      })
    );
    expect(dbDown.status).toBe(503);

    const badEmail = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "invalid-email",
      })
    );
    expect(badEmail.status).toBe(400);
  });

  it("requires valid currentPassword and rejects rebinding to the identical email when already bound", async () => {
    const pwHash = await hashPassword("CurrentPass123!");
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id,\s*password_hash,\s*email_lower\s+FROM\s+users/i.test(sql)) {
          return [
            {
              id: 21,
              password_hash: pwHash,
              email_lower: "old@qq.com",
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const missingPw = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "new@gmail.com",
      })
    );
    expect(missingPw.status).toBe(400);

    const wrongPw = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "new@gmail.com",
        currentPassword: "WrongPassword!",
      })
    );
    expect(wrongPw.status).toBe(403);

    const sameEmail = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "OLD@qq.com",
        currentPassword: "CurrentPass123!",
      })
    );
    expect(sameEmail.status).toBe(400);
    await expect(sameEmail.json()).resolves.toEqual({
      error: "新邮箱不能与当前邮箱相同",
    });
    expect(mocks.sendVerificationCodeEmail).not.toHaveBeenCalled();
  });

  it("rate-limits rebind password checks per account before querying DB or running scrypt", async () => {
    const pwHash = await hashPassword("CurrentPass123!");
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id,\s*password_hash,\s*email_lower\s+FROM\s+users/i.test(sql)) {
          return [
            {
              id: 21,
              password_hash: pwHash,
              email_lower: "old@qq.com",
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    mocks.getSession.mockResolvedValueOnce({
      user: { ...MEMBER_UNBOUND, hasEmail: true, emailMasked: "ol***@qq.com" },
      tokenHash: "sess-hash-21",
      refreshedCookieValue: null,
    });
    mocks.checkMeSensitivePasswordRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 31_000,
    });
    const limitedBeforeDb = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "new@gmail.com",
        currentPassword: "WrongPassword!",
      })
    );
    expect(limitedBeforeDb.status).toBe(429);
    expect(limitedBeforeDb.headers.get("Retry-After")).toBe("31");
    await expect(limitedBeforeDb.json()).resolves.toEqual({
      error: "密码校验尝试过多，请稍后再试",
    });
    expect(mocks.checkMeSensitivePasswordRateLimit).toHaveBeenCalledWith(21);
    expect(db.query).not.toHaveBeenCalled();

    mocks.checkMeSensitivePasswordRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 25_000,
    });
    const limitedAfterDbLookup = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "new@gmail.com",
        currentPassword: "WrongPassword!",
      })
    );
    expect(limitedAfterDbLookup.status).toBe(429);
    expect(limitedAfterDbLookup.headers.get("Retry-After")).toBe("25");
  });

  it("enforces cooldown and hourly IP rate limits before querying users", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    mocks.checkAuthEmailCooldownRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 1,
      remaining: 0,
      resetMs: 42_000,
    });
    const cooled = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "taken@163.com",
        currentPassword: "Pass123456!",
      })
    );
    expect(cooled.status).toBe(429);
    expect(cooled.headers.get("Retry-After")).toBe("42");
    expect(db.query).not.toHaveBeenCalled();

    mocks.checkAuthEmailHourIpRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 18_000,
    });
    const ipLimited = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "taken@163.com",
      })
    );
    expect(ipLimited.status).toBe(429);
    expect(ipLimited.headers.get("Retry-After")).toBe("18");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("rejects target emails already bound to another account with 409", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/SELECT\s+id,\s*password_hash,\s*email_lower\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, email_lower: null }];
        }
        if (/email_lower\s*=\s*\$1\s+AND\s+id\s*<>\s*\$2/i.test(sql)) {
          return params[0] === "taken@163.com" ? [{ id: 99 }] : [];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const conflict = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "taken@163.com",
      })
    );
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toEqual({
      error: "该邮箱已被其他账号使用",
    });
    expect(mocks.sendVerificationCodeEmail).not.toHaveBeenCalled();
  });

  it("invalidates prior bind_email codes, inserts a hashed code, and sends verification mail", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*password_hash,\s*email_lower\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, email_lower: null }];
        }
        if (/INSERT\s+INTO\s+verification_codes/i.test(sql)) {
          return [{ id: 701 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const okRes = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "Alice@QQ.com",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(okRes.json()).resolves.toEqual({ ok: true });

    const insertCall = queries.find((q) =>
      /INSERT\s+INTO\s+verification_codes/i.test(q.sql)
    );
    expect(insertCall).toBeDefined();
    expect(insertCall!.sql).toMatch(
      /WITH\s+locked_user\s+AS\s*\(\s*SELECT\s+id\s+FROM\s+users\s+WHERE\s+id\s*=\s*\$1\s+FOR\s+UPDATE/i
    );
    expect(insertCall!.sql).toMatch(
      /UPDATE\s+verification_codes[\s\S]*consumed_at\s*=\s*NOW\(\)/i
    );
    expect(insertCall!.params).toContain("alice@qq.com");

    expect(mocks.sendVerificationCodeEmail).toHaveBeenCalledWith({
      to: "Alice@QQ.com",
      purpose: "bind_email",
      code: expect.stringMatching(/^\d{6}$/),
      expiresMinutes: 10,
    });
  });

  it("returns calm 503 and best-effort consumes unsent code on mail delivery failure", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*password_hash,\s*email_lower\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, email_lower: null }];
        }
        if (/INSERT\s+INTO\s+verification_codes/i.test(sql)) {
          return [{ id: 701 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.sendVerificationCodeEmail.mockRejectedValueOnce(new EmailDeliveryError());

    const mailFail = await requestCodePOST(
      makeJsonReq("http://localhost:3000/api/me/email/request-code", "POST", {
        email: "Alice@QQ.com",
      })
    );
    expect(mailFail.status).toBe(503);
    const mailFailBody = await mailFail.json();
    expect(String(mailFailBody.error)).not.toMatch(/Resend|API|Neon|Postgres/i);
    expect(
      queries.some((q) => /UPDATE\s+verification_codes[\s\S]*WHERE\s+id\s*=\s*\$1/i.test(q.sql))
    ).toBe(true);
  });
});

describe("POST /api/me/email/verify", () => {
  it("enforces runtime, CSRF, 404 when disabled, auth 401, and email/6-digit code validation", async () => {
    expect(verifyRuntime).toBe("nodejs");

    const badOrigin = await verifyPOST(
      makeJsonReq(
        "http://localhost:3000/api/me/email/verify",
        "POST",
        { email: "alice@qq.com", code: "123456" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);

    delete process.env.EMAIL_FROM;
    const disabled = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "123456",
      })
    );
    expect(disabled.status).toBe(404);

    process.env.EMAIL_FROM = "Veil Gallery <noreply@mail.example.com>";
    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "123456",
      })
    );
    expect(unauth.status).toBe(401);

    const badCode = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "12ab56",
      })
    );
    expect(badCode.status).toBe(400);
  });

  it("tracks wrong verification attempts, locks at 5 attempts, and never writes unverified email to users", async () => {
    const validHash = hashVerificationCode("445566");
    let attempts = 3;
    let consumedAt: Date | null = null;
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          if (consumedAt) return [];
          return [
            {
              id: 88,
              code_hash: validHash,
              attempts,
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          ];
        }
        if (/UPDATE\s+verification_codes[\s\S]*attempts\s*=\s*attempts\s*\+\s*1/i.test(sql)) {
          attempts += 1;
          if (attempts >= 5) consumedAt = new Date();
          return [{ attempts }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const fourth = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "000000",
      })
    );
    expect(fourth.status).toBe(400);
    await expect(fourth.json()).resolves.toEqual({ error: "验证码错误" });

    const fifth = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "000000",
      })
    );
    expect(fifth.status).toBe(429);
    await expect(fifth.json()).resolves.toEqual({
      error: "尝试次数过多，请重新获取验证码",
    });

    const afterLock = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "alice@qq.com",
        code: "445566",
      })
    );
    expect(afterLock.status).toBe(400);
    await expect(afterLock.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });

    expect(queries.some((q) => /UPDATE\s+users/i.test(q.sql))).toBe(false);
  });

  it("returns 409 without consuming the verification code when email conflicts inside the CTE", async () => {
    const validHash = hashVerificationCode("789012");
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          return [
            {
              id: 91,
              code_hash: validHash,
              attempts: 0,
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          ];
        }
        if (/WITH\s+conflict\s+AS/i.test(sql)) {
          return [
            {
              has_conflict: true,
              has_user: true,
              code_consumed: false,
              id: null,
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const takenRes = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "taken@qq.com",
        code: "789012",
      })
    );
    expect(takenRes.status).toBe(409);
    expect(queries).toHaveLength(2);
    const cteQuery = queries[1]!;
    expect(cteQuery.sql).toMatch(/WITH\s+conflict\s+AS/i);
    expect(cteQuery.sql).toMatch(/disabled_at\s+IS\s+NULL[\s\S]*FOR\s+UPDATE/i);
    expect(cteQuery.sql).toMatch(/AND\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+consumed\s*\)/i);
    expect(cteQuery.sql).toMatch(/AND\s+NOT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+conflict\s*\)/i);
    expect(cteQuery.sql).toMatch(
      /expired_old_codes\s+AS[\s\S]*purpose\s+IN\s*\(\s*'reset_password',\s*'bind_email'\s*\)[\s\S]*id\s*<>\s*\$4/i
    );
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });
  });

  it("atomically consumes code, binds verified email, evicts session caches, and rejects replay", async () => {
    const validHash = hashVerificationCode("789012");
    let consumed = false;
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          if (consumed) return [];
          return [
            {
              id: 91,
              code_hash: validHash,
              attempts: 0,
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          ];
        }
        if (/WITH\s+conflict\s+AS/i.test(sql)) {
          consumed = true;
          return [
            {
              has_conflict: false,
              has_user: true,
              code_consumed: true,
              id: 21,
              username: "MailUser",
              email: params[1],
              email_lower: params[2],
              email_verified_at: "2026-12-06T01:00:00.000Z",
              history_paused: false,
              created_at: "2026-10-01T00:00:00.000Z",
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const okRes = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "Alice@QQ.com",
        code: "789012",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(queries).toHaveLength(2);
    await expect(okRes.json()).resolves.toEqual({
      user: {
        id: 21,
        username: "MailUser",
        role: "member",
        mustChangePassword: false,
        hasEmail: true,
        emailMasked: "Al***@QQ.com",
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });
    expect(mocks.invalidateUserSessionCaches).toHaveBeenCalledWith(db, 21);

    const replayRes = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "Alice@QQ.com",
        code: "789012",
      })
    );
    expect(replayRes.status).toBe(400);
  });

  it("returns 409 without burning the code on unique violation race (23505)", async () => {
    const validHash = hashVerificationCode("789012");
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          return [
            {
              id: 91,
              code_hash: validHash,
              attempts: 0,
              expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            },
          ];
        }
        if (/WITH\s+conflict\s+AS/i.test(sql)) {
          throw Object.assign(new Error("duplicate key"), { code: "23505" });
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const raceConflict = await verifyPOST(
      makeJsonReq("http://localhost:3000/api/me/email/verify", "POST", {
        email: "race@qq.com",
        code: "789012",
      })
    );
    expect(raceConflict.status).toBe(409);
    expect(queries).toHaveLength(2);
  });
});

describe("DELETE /api/me/email", () => {
  it("enforces runtime, CSRF, auth, and currentPassword validation before unbinding", async () => {
    expect(unbindRuntime).toBe("nodejs");

    const badOrigin = await unbindEmailDELETE(
      makeJsonReq(
        "http://localhost:3000/api/me/email",
        "DELETE",
        { currentPassword: "Pass123456!" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {
        currentPassword: "Pass123456!",
      })
    );
    expect(unauth.status).toBe(401);

    const pwHash = await hashPassword("Pass123456!");
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id,\s*password_hash,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, disabled_at: null }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const missingPw = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {})
    );
    expect(missingPw.status).toBe(400);

    const wrongPw = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {
        currentPassword: "WrongPassword!",
      })
    );
    expect(wrongPw.status).toBe(403);
  });

  it("clears bound email, expires pending codes in one atomic CTE, and invalidates session caches even when email delivery is disabled", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*password_hash,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, disabled_at: null }];
        }
        if (/WITH\s+locked_user\s+AS/i.test(sql)) {
          return [
            {
              id: 21,
              username: "MailUser",
              email: null,
              email_lower: null,
              email_verified_at: null,
              history_paused: false,
              created_at: "2026-10-01T00:00:00.000Z",
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    delete process.env.RESEND_API_KEY;

    const okRes = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {
        currentPassword: "Pass123456!",
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getSession).toHaveBeenLastCalledWith(expect.any(Request), {
      authoritative: true,
    });
    await expect(okRes.json()).resolves.toEqual({
      user: {
        id: 21,
        username: "MailUser",
        role: "member",
        mustChangePassword: false,
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });
    expect(queries).toHaveLength(2);
    expect(queries[1]!.sql).toMatch(/WITH\s+locked_user\s+AS/i);
    expect(queries[1]!.sql).toMatch(/u\.password_hash\s*=\s*\$2[\s\S]*FOR\s+UPDATE/i);
    expect(queries[1]!.sql).toMatch(
      /UPDATE\s+users[\s\S]*email\s*=\s*NULL[\s\S]*email_lower\s*=\s*NULL/i
    );
    expect(queries[1]!.sql).toMatch(
      /UPDATE\s+verification_codes[\s\S]*consumed_at\s*=\s*NOW\(\)/i
    );
    expect(queries[1]!.params).toEqual([21, pwHash, "sess-hash-21"]);
    expect(mocks.invalidateUserSessionCaches).toHaveBeenCalledWith(db, 21);
  });

  it("returns 401 and clears cookie when concurrent credential or session change fails the FOR UPDATE guard", async () => {
    const pwHash = await hashPassword("Pass123456!");
    const db: DbClient = {
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id,\s*password_hash,\s*disabled_at\s+FROM\s+users/i.test(sql)) {
          return [{ id: 21, password_hash: pwHash, disabled_at: null }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const staleRes = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {
        currentPassword: "Pass123456!",
      })
    );
    expect(staleRes.status).toBe(401);
    expect(staleRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(staleRes.json()).resolves.toEqual({
      error: "登录状态或凭据已变更，请重新登录",
    });
    expect(mocks.invalidateUserSessionCaches).not.toHaveBeenCalled();
  });

  it("rate-limits email unbind password checks per account BEFORE querying DB", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.checkMeSensitivePasswordRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 10,
      remaining: 0,
      resetMs: 19_000,
    });

    const res = await unbindEmailDELETE(
      makeJsonReq("http://localhost:3000/api/me/email", "DELETE", {
        currentPassword: "Pass123456!",
      })
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("19");
    await expect(res.json()).resolves.toEqual({
      error: "密码校验尝试过多，请稍后再试",
    });
    expect(mocks.checkMeSensitivePasswordRateLimit).toHaveBeenCalledWith(21);
    expect(db.query).not.toHaveBeenCalled();
  });
});
