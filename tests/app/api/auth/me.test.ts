import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDbUnavailableError } from "@/lib/auth-session";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  isRegistrationPaused: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/site-controls", () => ({
  isRegistrationPaused: mocks.isRegistrationPaused,
}));

import { GET, runtime } from "@/app/api/auth/me/route";

const ORIG_RESEND = process.env.RESEND_API_KEY;
const ORIG_FROM = process.env.EMAIL_FROM;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isRegistrationPaused.mockResolvedValue(false);
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

afterEach(() => {
  if (ORIG_RESEND === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIG_RESEND;
  if (ORIG_FROM === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = ORIG_FROM;
});

describe("GET /api/auth/me", () => {
  it("runs on nodejs runtime and returns unauthenticated visitor payload with private no-store", async () => {
    expect(runtime).toBe("nodejs");
    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });

    const res = await GET(new NextRequest("http://localhost:3000/api/auth/me"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      authenticated: false,
      emailEnabled: false,
      registrationPaused: false,
      user: null,
    });
  });

  it("exposes emailEnabled only when both RESEND_API_KEY and EMAIL_FROM are set", async () => {
    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });

    process.env.RESEND_API_KEY = "re_secret_123";
    process.env.EMAIL_FROM = "   ";
    const partialRes = await GET(
      new NextRequest("http://localhost:3000/api/auth/me")
    );
    await expect(partialRes.json()).resolves.toMatchObject({
      emailEnabled: false,
    });

    process.env.EMAIL_FROM = "Veil <noreply@veil.example>";
    const enabledRes = await GET(
      new NextRequest("http://localhost:3000/api/auth/me")
    );
    const body = await enabledRes.json();
    expect(body).toEqual({
      authenticated: false,
      emailEnabled: true,
      registrationPaused: false,
      user: null,
    });
    expect(JSON.stringify(body)).not.toContain("re_secret_123");
  });

  it("returns authenticated user and applies sliding renewal cookie when provided", async () => {
    const user = {
      id: 9,
      username: "Sakura_09",
      role: "member" as const,
      mustChangePassword: false,
      hasEmail: true,
      emailMasked: "sa***@qq.com",
      historyPaused: false,
      createdAt: "2026-10-01T00:00:00.000Z",
    };
    mocks.getSession.mockResolvedValue({
      user,
      tokenHash: "hash",
      refreshedCookieValue: "renewed-token-xyz",
    });

    const res = await GET(new NextRequest("http://localhost:3000/api/auth/me"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-token-xyz");
    expect(res.headers.get("set-cookie")).toContain("HttpOnly");
    await expect(res.json()).resolves.toEqual({
      authenticated: true,
      emailEnabled: false,
      registrationPaused: false,
      user,
    });
  });

  it("returns calm Chinese 503 when database is unavailable during session lookup", async () => {
    mocks.getSession.mockRejectedValue(new AccountDbUnavailableError());

    const res = await GET(new NextRequest("http://localhost:3000/api/auth/me"));

    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });

  it("exposes registrationPaused: true when open registration is paused", async () => {
    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    mocks.isRegistrationPaused.mockResolvedValueOnce(true);

    const res = await GET(new NextRequest("http://localhost:3000/api/auth/me"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      authenticated: false,
      emailEnabled: false,
      registrationPaused: true,
      user: null,
    });
    expect(mocks.isRegistrationPaused).toHaveBeenCalledWith(undefined, {
      cacheOnly: true,
    });

    // Cookie-bearing request uses normal DB-backed fallback path
    mocks.isRegistrationPaused.mockClear();
    mocks.isRegistrationPaused.mockResolvedValueOnce(false);
    const withCookie = await GET(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { cookie: "vg_session=tok-123" },
      })
    );
    expect(withCookie.status).toBe(200);
    expect(mocks.isRegistrationPaused).toHaveBeenCalledWith(undefined, undefined);
  });
});
