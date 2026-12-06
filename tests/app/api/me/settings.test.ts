import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashSessionToken } from "@/lib/auth-crypto";
import { getSession, SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

import { PATCH, runtime } from "@/app/api/me/settings/route";

function makePatchRequest(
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
  return new NextRequest("http://localhost:3000/api/me/settings", {
    method: "PATCH",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function makeFakeRedis(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  return {
    store,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, val: unknown) => {
      store.set(key, val);
      return "OK";
    }),
    del: vi.fn(async (...keys: string[]) => {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted += 1;
      }
      return deleted;
    }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/me/settings", () => {
  it("runs on nodejs runtime and enforces CSRF (403), JSON content-type (400), and Member auth (401)", async () => {
    expect(runtime).toBe("nodejs");

    const badOrigin = await PATCH(
      makePatchRequest(
        { historyPaused: true },
        { origin: "https://evil.example", sessionToken: "tok" }
      )
    );
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.headers.get("Cache-Control")).toBe("private, no-store");

    const badType = await PATCH(
      makePatchRequest(
        { historyPaused: true },
        { contentType: "text/plain", sessionToken: "tok" }
      )
    );
    expect(badType.status).toBe(400);
    expect(badType.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getRedis.mockReturnValue(null);
    mocks.getDb.mockReturnValue({ query: vi.fn().mockResolvedValue([]) });
    const unauth = await PATCH(makePatchRequest({ historyPaused: true }));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("rejects malformed JSON and non-boolean historyPaused payloads with 400", async () => {
    const token = "sess-token-validate";
    const tokenHash = hashSessionToken(token);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();
    const redis = makeFakeRedis({
      [`auth:sess:${tokenHash}`]: {
        userId: 33,
        username: "Reader_33",
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 1,
      },
    });
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = { query: vi.fn() };
    mocks.getDb.mockReturnValue(db);

    for (const badBody of [
      "not-json",
      "[]",
      JSON.stringify({}),
      JSON.stringify({ historyPaused: "true" }),
      JSON.stringify({ historyPaused: 1 }),
      JSON.stringify({ historyPaused: null }),
    ]) {
      const res = await PATCH(
        makePatchRequest(badBody, { sessionToken: token })
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it("updates history_paused in Postgres, invalidates all device Redis session caches, and returns updated AuthUser", async () => {
    const tokenDevice1 = "device-1-token";
    const tokenDevice2 = "device-2-token";
    const hash1 = hashSessionToken(tokenDevice1);
    const hash2 = hashSessionToken(tokenDevice2);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();

    const userState = {
      id: 33,
      username: "Reader_33",
      email: "reader33@qq.com",
      email_lower: "reader33@qq.com",
      email_verified_at: new Date("2026-10-02T00:00:00.000Z"),
      history_paused: false,
      created_at: new Date("2026-10-01T00:00:00.000Z"),
    };

    const redis = makeFakeRedis({
      [`auth:sess:${hash1}`]: {
        userId: 33,
        username: "Reader_33",
        hasEmail: true,
        emailMasked: "re***@qq.com",
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 1,
      },
      [`auth:sess:${hash2}`]: {
        userId: 33,
        username: "Reader_33",
        hasEmail: true,
        emailMasked: "re***@qq.com",
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 1,
      },
    });
    mocks.getRedis.mockReturnValue(redis);

    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/UPDATE\s+users\s+SET\s+history_paused/i.test(sql)) {
          userState.history_paused = Boolean(params[1]);
          return [{ ...userState }];
        }
        if (/SELECT\s+token_hash\s+FROM\s+user_sessions/i.test(sql)) {
          return [{ token_hash: hash1 }, { token_hash: hash2 }];
        }
        if (/FROM\s+user_sessions\s+s\s+JOIN\s+users\s+u/i.test(sql)) {
          return [
            {
              user_id: userState.id,
              username: userState.username,
              has_email: true,
              email: userState.email,
              history_paused: userState.history_paused,
              created_at: userState.created_at,
              expires_at: future,
            },
          ];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const pauseRes = await PATCH(
      makePatchRequest({ historyPaused: true }, { sessionToken: tokenDevice1 })
    );
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(pauseRes.json()).resolves.toEqual({
      user: {
        id: 33,
        username: "Reader_33",
        role: "member",
        mustChangePassword: false,
        hasEmail: true,
        emailMasked: "re***@qq.com",
        historyPaused: true,
        createdAt: "2026-10-01T00:00:00.000Z",
      },
    });

    expect(queries[0]!.sql).toMatch(
      /UPDATE\s+users[\s\S]*SET\s+history_paused\s*=\s*\$2[\s\S]*WHERE\s+id\s*=\s*\$1[\s\S]*RETURNING/i
    );
    expect(queries[0]!.params).toEqual([33, true]);
    expect(redis.del).toHaveBeenCalledWith(
      `auth:sess:${hash1}`,
      `auth:sess:${hash2}`
    );
    expect(redis.store.has(`auth:sess:${hash1}`)).toBe(false);
    expect(redis.store.has(`auth:sess:${hash2}`)).toBe(false);

    // Device 2's next session lookup immediately sees fresh historyPaused: true
    const device2Session = await getSession(
      new NextRequest("http://localhost:3000/api/auth/me", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${tokenDevice2}` },
      })
    );
    expect(device2Session.user?.historyPaused).toBe(true);

    // Toggle back to false
    const resumeRes = await PATCH(
      makePatchRequest({ historyPaused: false }, { sessionToken: tokenDevice2 })
    );
    expect(resumeRes.status).toBe(200);
    await expect(resumeRes.json()).resolves.toMatchObject({
      user: { historyPaused: false },
    });
  });

  it("returns calm Chinese 503 when database is unavailable or update fails", async () => {
    const token = "sess-token-db-down";
    const tokenHash = hashSessionToken(token);
    const future = new Date(Date.now() + 25 * 86_400_000).toISOString();
    const redis = makeFakeRedis({
      [`auth:sess:${tokenHash}`]: {
        userId: 33,
        username: "Reader_33",
        hasEmail: false,
        emailMasked: null,
        historyPaused: false,
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: future,
        sessionVersion: 1,
      },
    });
    mocks.getRedis.mockReturnValue(redis);

    mocks.getDb.mockReturnValueOnce(null);
    const noDb = await PATCH(
      makePatchRequest({ historyPaused: true }, { sessionToken: token })
    );
    expect(noDb.status).toBe(503);
    expect(noDb.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(noDb.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("connection reset")),
    });
    const failed = await PATCH(
      makePatchRequest({ historyPaused: true }, { sessionToken: token })
    );
    expect(failed.status).toBe(503);
    errSpy.mockRestore();
  });
});
