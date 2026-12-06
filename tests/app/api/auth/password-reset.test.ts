import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/lib/auth-crypto";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";
import {
  EmailDeliveryError,
  hashVerificationCode,
} from "@/lib/email-resend";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getDb: vi.fn(),
  evictSessionCaches: vi.fn(),
  checkAuthEmailCooldownRateLimit: vi.fn(),
  checkAuthEmailHourEmailRateLimit: vi.fn(),
  checkAuthEmailHourIpRateLimit: vi.fn(),
  checkAuthLoginIpRateLimit: vi.fn(),
  sendVerificationCodeEmail: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return {
    ...original,
    after: mocks.after,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    evictSessionCaches: mocks.evictSessionCaches,
  };
});

vi.mock("@/lib/rate-limit", () => ({
  checkAuthEmailCooldownRateLimit: mocks.checkAuthEmailCooldownRateLimit,
  checkAuthEmailHourEmailRateLimit: mocks.checkAuthEmailHourEmailRateLimit,
  checkAuthEmailHourIpRateLimit: mocks.checkAuthEmailHourIpRateLimit,
  checkAuthLoginIpRateLimit: mocks.checkAuthLoginIpRateLimit,
}));

vi.mock("@/lib/email-resend", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/email-resend")>();
  return {
    ...original,
    sendVerificationCodeEmail: mocks.sendVerificationCodeEmail,
  };
});

import {
  POST as resetConfirmPOST,
  runtime as resetConfirmRuntime,
} from "@/app/api/auth/password-reset/confirm/route";
import {
  POST as resetRequestPOST,
  runtime as resetRequestRuntime,
} from "@/app/api/auth/password-reset/request/route";

const ORIGINAL_ENV = {
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  EMAIL_FROM: process.env.EMAIL_FROM,
};

function makeReq(
  url: string,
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
  return new NextRequest(url, {
    method: "POST",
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
  mocks.checkAuthLoginIpRateLimit.mockResolvedValue({
    allowed: true,
    limit: 20,
    remaining: 19,
    resetMs: 0,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.EMAIL_FROM = "Veil Gallery <noreply@mail.example.com>";
  allowAllLimits();
  mocks.evictSessionCaches.mockResolvedValue(undefined);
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

describe("POST /api/auth/password-reset/request", () => {
  it("enforces runtime, CSRF, JSON body, 404 when disabled, and email validation", async () => {
    expect(resetRequestRuntime).toBe("nodejs");

    const badOrigin = await resetRequestPOST(
      makeReq(
        "http://localhost:3000/api/auth/password-reset/request",
        { email: "a@qq.com" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await resetRequestPOST(
      makeReq(
        "http://localhost:3000/api/auth/password-reset/request",
        { email: "a@qq.com" },
        { contentType: "text/plain" }
      )
    );
    expect(badType.status).toBe(400);

    delete process.env.RESEND_API_KEY;
    const disabled = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "a@qq.com",
      })
    );
    expect(disabled.status).toBe(404);

    process.env.RESEND_API_KEY = "re_test_key";
    const badEmail = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "not-valid",
      })
    );
    expect(badEmail.status).toBe(400);
  });

  const UNIFORM_REQUEST_RESPONSE = {
    ok: true,
    message: "如果该邮箱已绑定账号，验证码已发送，请查收",
  };

  function makeResetRequestDb() {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id,\s*email\s+FROM\s+users/i.test(sql)) {
          return params[0] === "bound@qq.com"
            ? [{ id: 12, email: "Bound@qq.com" }]
            : [];
        }
        if (/INSERT\s+INTO\s+verification_codes/i.test(sql)) {
          return [{ id: 501 }];
        }
        return [];
      }),
    };
    return { db, queries };
  }

  async function flushLatestAfter() {
    const task = mocks.after.mock.calls.at(-1)?.[0] as
      | (() => Promise<void>)
      | undefined;
    if (task) {
      await task();
    }
  }

  it("enforces cooldown rate limit before querying users to prevent existence probing", async () => {
    const { db } = makeResetRequestDb();
    mocks.getDb.mockReturnValue(db);
    mocks.checkAuthEmailCooldownRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 1,
      remaining: 0,
      resetMs: 35_000,
    });

    const limited = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "unknown@qq.com",
      })
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("35");
    expect(db.query).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("returns uniform 200 and skips code issuance/email for unknown or unverified emails", async () => {
    const { db, queries } = makeResetRequestDb();
    mocks.getDb.mockReturnValue(db);

    const unknownRes = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "unknown@qq.com",
      })
    );
    expect(unknownRes.status).toBe(200);
    expect(unknownRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(unknownRes.json()).resolves.toEqual(UNIFORM_REQUEST_RESPONSE);
    expect(db.query).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);

    await flushLatestAfter();
    expect(mocks.sendVerificationCodeEmail).not.toHaveBeenCalled();
    expect(
      queries.some((q) => /INSERT\s+INTO\s+verification_codes/i.test(q.sql))
    ).toBe(false);
  });

  it("dispatches locked_user code issuance and reset_password email via after() for verified emails", async () => {
    const { db, queries } = makeResetRequestDb();
    mocks.getDb.mockReturnValue(db);

    const knownRes = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "bound@qq.com",
      })
    );
    expect(knownRes.status).toBe(200);
    await expect(knownRes.json()).resolves.toEqual(UNIFORM_REQUEST_RESPONSE);

    await flushLatestAfter();
    const issueQuery = queries.find((q) =>
      /INSERT\s+INTO\s+verification_codes/i.test(q.sql)
    );
    expect(issueQuery).toBeDefined();
    expect(issueQuery!.sql).toMatch(
      /WITH\s+locked_user\s+AS\s*\(\s*SELECT\s+id\s+FROM\s+users\s+WHERE\s+id\s*=\s*\$1\s+FOR\s+UPDATE/i
    );
    expect(issueQuery!.sql).toMatch(
      /SELECT\s+\$2,\s*locked_user\.id,\s*\$3,\s*\$4,\s*\$5::timestamptz\s+FROM\s+locked_user\s+CROSS\s+JOIN\s*\(\s*SELECT\s+COUNT\(\*\)\s+AS\s+invalidated_count\s+FROM\s+inv\s*\)\s+AS\s+_inv_done/i
    );
    expect(mocks.sendVerificationCodeEmail).toHaveBeenCalledWith({
      to: "Bound@qq.com",
      purpose: "reset_password",
      code: expect.stringMatching(/^\d{6}$/),
      expiresMinutes: 15,
    });
  });

  it("returns uniform 200 externally and invalidates code when background mail delivery fails", async () => {
    const { db, queries } = makeResetRequestDb();
    mocks.getDb.mockReturnValue(db);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.sendVerificationCodeEmail.mockRejectedValueOnce(new EmailDeliveryError());

    const mailFail = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "bound@qq.com",
      })
    );
    expect(mailFail.status).toBe(200);
    await expect(mailFail.json()).resolves.toEqual(UNIFORM_REQUEST_RESPONSE);

    await flushLatestAfter();
    expect(
      queries.some((q) =>
        /UPDATE\s+verification_codes[\s\S]*WHERE\s+id\s*=\s*\$1/i.test(q.sql)
      )
    ).toBe(true);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("falls back to direct async execution when after() throws outside request scope", async () => {
    const { db } = makeResetRequestDb();
    mocks.getDb.mockReturnValue(db);
    mocks.after.mockImplementationOnce(() => {
      throw new Error("after() called outside request scope");
    });

    const fallbackRes = await resetRequestPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/request", {
        email: "bound@qq.com",
      })
    );
    expect(fallbackRes.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.sendVerificationCodeEmail).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/auth/password-reset/confirm", () => {
  it("enforces runtime, CSRF, 404 when disabled, login IP rate limit (429), and input validation", async () => {
    expect(resetConfirmRuntime).toBe("nodejs");

    const badOrigin = await resetConfirmPOST(
      makeReq(
        "http://localhost:3000/api/auth/password-reset/confirm",
        { email: "a@qq.com", code: "123456", newPassword: "NewPassword1!" },
        { origin: "https://evil.example" }
      )
    );
    expect(badOrigin.status).toBe(403);

    delete process.env.EMAIL_FROM;
    const disabled = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "a@qq.com",
        code: "123456",
        newPassword: "NewPassword1!",
      })
    );
    expect(disabled.status).toBe(404);

    process.env.EMAIL_FROM = "Veil Gallery <noreply@mail.example.com>";
    mocks.checkAuthLoginIpRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 20,
      remaining: 0,
      resetMs: 60_000,
    });
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    const limited = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "a@qq.com",
        code: "123456",
        newPassword: "NewPassword1!",
      })
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(db.query).not.toHaveBeenCalled();

    const shortPw = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "a@qq.com",
        code: "123456",
        newPassword: "short",
      })
    );
    expect(shortPw.status).toBe(400);
  });

  it("returns uniform 400 for unknown emails, wrong codes, and 5th-attempt lockout while locking the code server-side", async () => {
    const validHash = hashVerificationCode("334455");
    let attempts = 3;
    let consumed = false;

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/SELECT\s+id\s+FROM\s+users\s+WHERE\s+email_lower/i.test(sql)) {
          return params[0] === "bound@qq.com" ? [{ id: 12 }] : [];
        }
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          if (consumed) return [];
          return [
            {
              id: 602,
              code_hash: validHash,
              attempts,
              expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            },
          ];
        }
        if (/UPDATE\s+verification_codes[\s\S]*attempts\s*=\s*attempts\s*\+\s*1/i.test(sql)) {
          attempts += 1;
          if (attempts >= 5) consumed = true;
          return [{ attempts }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const missingUser = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "nobody@qq.com",
        code: "334455",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(missingUser.status).toBe(400);
    await expect(missingUser.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });

    const fourthWrong = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "bound@qq.com",
        code: "999999",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(fourthWrong.status).toBe(400);
    await expect(fourthWrong.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });

    const lockedRes = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "bound@qq.com",
        code: "999999",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(lockedRes.status).toBe(400);
    await expect(lockedRes.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });
    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();

    const afterLock = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "bound@qq.com",
        code: "334455",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(afterLock.status).toBe(400);
    await expect(afterLock.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });
  });

  it("atomically consumes code, updates password hash, revokes all sessions, clears vg_session cookie, and rejects replay", async () => {
    const validHash = hashVerificationCode("334455");
    let consumed = false;
    let savedPasswordHash = "";
    const queries: Array<{ sql: string; params: unknown[] }> = [];

    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/SELECT\s+id\s+FROM\s+users\s+WHERE\s+email_lower/i.test(sql)) {
          return params[0] === "bound@qq.com" ? [{ id: 12 }] : [];
        }
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          if (consumed) return [];
          return [
            {
              id: 602,
              code_hash: validHash,
              attempts: 0,
              expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            },
          ];
        }
        if (/WITH\s+locked_user\s+AS/i.test(sql)) {
          if (consumed) {
            return [
              {
                code_consumed: false,
                user_updated: false,
                session_version: null,
                token_hashes: null,
              },
            ];
          }
          consumed = true;
          savedPasswordHash = String(params[2] ?? "");
          return [
            {
              code_consumed: true,
              user_updated: true,
              session_version: 3,
              token_hashes: ["reset-h1", "reset-h2"],
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const okRes = await resetConfirmPOST(
      makeReq(
        "http://localhost:3000/api/auth/password-reset/confirm",
        {
          email: "Bound@qq.com",
          code: "334455",
          newPassword: "NewStrongPassword1!",
        },
        { sessionToken: "existing-cookie-tok" }
      )
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(okRes.json()).resolves.toEqual({ ok: true });

    expect(queries).toHaveLength(3);
    expect(queries[2]!.sql).toMatch(/WITH\s+locked_user\s+AS/i);
    expect(queries[2]!.sql).toMatch(
      /email_lower\s*=\s*\$5[\s\S]*email_verified_at\s+IS\s+NOT\s+NULL[\s\S]*disabled_at\s+IS\s+NULL[\s\S]*FOR\s+UPDATE/i
    );
    expect(queries[2]!.sql).toMatch(/UPDATE\s+verification_codes/i);
    expect(queries[2]!.sql).toMatch(/UPDATE\s+users[\s\S]*password_hash/i);
    expect(queries[2]!.sql).toMatch(/must_change_password\s*=\s*FALSE/i);
    expect(queries[2]!.sql).toMatch(/session_version\s*=\s*session_version\s*\+\s*1/i);
    expect(queries[2]!.sql).toMatch(/DELETE\s+FROM\s+user_sessions/i);
    expect(queries[2]!.sql).toMatch(/AND\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+consumed\s*\)/i);
    expect(await verifyPassword("NewStrongPassword1!", savedPasswordHash)).toBe(true);
    expect(mocks.evictSessionCaches).toHaveBeenCalledWith(
      ["reset-h1", "reset-h2"],
      { userId: 12, minSessionVersion: 3 }
    );

    const replay = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "Bound@qq.com",
        code: "334455",
        newPassword: "AnotherPassword1!",
      })
    );
    expect(replay.status).toBe(400);
  });

  it("rejects password reset if account email was rebound or account was disabled before atomic CTE commit", async () => {
    const validHash = hashVerificationCode("112233");
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string): Promise<DbRow[]> => {
        if (/SELECT\s+id\s+FROM\s+users/i.test(sql)) {
          return [{ id: 12 }];
        }
        if (/SELECT\s+id,\s*code_hash,\s*attempts,\s*expires_at\s+FROM\s+verification_codes/i.test(sql)) {
          return [
            {
              id: 700,
              code_hash: validHash,
              attempts: 0,
              expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            },
          ];
        }
        return [{ code_consumed: false, user_updated: false }];
      }),
    });

    const res = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "old-bound@qq.com",
        code: "112233",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "验证码无效或已过期，请重新获取",
    });
    expect(mocks.evictSessionCaches).not.toHaveBeenCalled();
  });

  it("returns calm 503 when database is unavailable", async () => {
    mocks.getDb.mockReturnValueOnce(null);
    const res = await resetConfirmPOST(
      makeReq("http://localhost:3000/api/auth/password-reset/confirm", {
        email: "bound@qq.com",
        code: "334455",
        newPassword: "NewStrongPassword1!",
      })
    );
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
