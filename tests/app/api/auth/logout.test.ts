import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSessionToken } from "@/lib/auth-crypto";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  revokeSessionByHash: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    revokeSessionByHash: mocks.revokeSessionByHash,
  };
});

import { POST, runtime } from "@/app/api/auth/logout/route";

function makeLogoutRequest(opts: {
  origin?: string | null;
  cookie?: string;
} = {}): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.origin !== null) {
    headers.origin = opts.origin ?? "http://localhost:3000";
  }
  if (opts.cookie !== undefined) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${opts.cookie}`;
  }
  return new NextRequest("http://localhost:3000/api/auth/logout", {
    method: "POST",
    headers,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/auth/logout", () => {
  it("enforces same-origin CSRF and succeeds idempotently with 0 DB calls when cookie is absent", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    const forbidden = await POST(
      makeLogoutRequest({ origin: "https://evil.example", cookie: "tok" })
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("Cache-Control")).toBe("private, no-store");

    const okRes = await POST(makeLogoutRequest());
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(okRes.headers.get("set-cookie")).toContain("vg_session=;");
    expect(okRes.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(okRes.json()).resolves.toEqual({ ok: true });
    expect(mocks.revokeSessionByHash).not.toHaveBeenCalled();
  });

  it("revokes hashed session in Neon + Redis and clears cookie when cookie is present", async () => {
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.revokeSessionByHash.mockResolvedValue(undefined);

    const res = await POST(makeLogoutRequest({ cookie: "raw-token-1" }));

    expect(res.status).toBe(200);
    expect(mocks.revokeSessionByHash).toHaveBeenCalledWith(
      db,
      hashSessionToken("raw-token-1")
    );
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    await expect(res.json()).resolves.toEqual({ ok: true });
  });

  it("returns 503 when cookie is present and database is unavailable or fails", async () => {
    mocks.getDb.mockReturnValue(null);
    const noDb = await POST(makeLogoutRequest({ cookie: "raw-token-1" }));
    expect(noDb.status).toBe(503);
    await expect(noDb.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValue({ query: vi.fn() });
    mocks.revokeSessionByHash.mockRejectedValueOnce(new Error("neon down"));
    const dbFail = await POST(makeLogoutRequest({ cookie: "raw-token-1" }));
    expect(dbFail.status).toBe(503);
    errSpy.mockRestore();
  });
});
