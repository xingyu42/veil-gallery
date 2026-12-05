import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  revokeAllUserSessions: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
    revokeAllUserSessions: mocks.revokeAllUserSessions,
  };
});

import { POST, runtime } from "@/app/api/auth/logout-all/route";

function makeLogoutAllRequest(origin: string | null = "http://localhost:3000") {
  const headers: Record<string, string> = {};
  if (origin !== null) {
    headers.origin = origin;
  }
  return new NextRequest("http://localhost:3000/api/auth/logout-all", {
    method: "POST",
    headers,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/logout-all", () => {
  it("enforces same-origin CSRF and requires an authenticated Member (401)", async () => {
    expect(runtime).toBe("nodejs");

    const forbidden = await POST(makeLogoutAllRequest("https://evil.example"));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await POST(makeLogoutAllRequest());
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("revokes all sessions for the authenticated user and clears cookie", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: {
        id: 19,
        username: "Member19",
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
      tokenHash: "hash-19",
      refreshedCookieValue: null,
    });
    mocks.revokeAllUserSessions.mockResolvedValue(undefined);

    const res = await POST(makeLogoutAllRequest());

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(mocks.getSession).toHaveBeenCalledWith(expect.any(Request), {
      authoritative: true,
    });
    expect(mocks.revokeAllUserSessions).toHaveBeenCalledWith(db, 19);
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("returns 503 when session lookup or database revocation fails", async () => {
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const dbDown = await POST(makeLogoutAllRequest());
    expect(dbDown.status).toBe(503);
    await expect(dbDown.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
