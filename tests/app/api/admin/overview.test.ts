import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: mocks.getRedis,
}));

import { GET, runtime } from "@/app/api/admin/overview/route";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  role: "admin",
  mustChangePassword: false,
  hasEmail: true,
  emailMasked: "ad***@example.com",
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const MEMBER_USER: AuthUser = {
  ...ADMIN_USER,
  id: 7,
  username: "Alice_01",
  role: "member",
};

const ORIG_RESEND = process.env.RESEND_API_KEY;
const ORIG_FROM = process.env.EMAIL_FROM;

function makeReq(): NextRequest {
  return new NextRequest("http://localhost:3000/api/admin/overview");
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
});

afterEach(() => {
  if (ORIG_RESEND === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIG_RESEND;
  if (ORIG_FROM === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = ORIG_FROM;
});

describe("GET /api/admin/overview", () => {
  it("runs on nodejs runtime and enforces stealth 404 for Visitor and non-admin Member", async () => {
    expect(runtime).toBe("nodejs");
    const db: DbClient = { query: vi.fn() };
    const redis = { ping: vi.fn() };
    mocks.getDb.mockReturnValue(db);
    mocks.getRedis.mockReturnValue(redis);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const visitor = await GET(makeReq());
    expect(visitor.status).toBe(404);
    expect(visitor.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(visitor.json()).resolves.toEqual({ error: "Not Found" });

    mocks.getSession.mockResolvedValueOnce({
      user: MEMBER_USER,
      tokenHash: "member-hash",
      refreshedCookieValue: null,
    });
    const member = await GET(makeReq());
    expect(member.status).toBe(404);
    expect(member.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(member.json()).resolves.toEqual({ error: "Not Found" });

    expect(db.query).not.toHaveBeenCalled();
    expect(redis.ping).not.toHaveBeenCalled();
  });

  it("probes Neon, Redis, Resend, sync_state, and aggregates member/catalog metrics with Asia/Shanghai today filter", async () => {
    process.env.RESEND_API_KEY = "re_test_secret";
    process.env.EMAIL_FROM = "Veil <noreply@veil.example>";

    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: "renewed-admin-tok",
    });

    const redis = {
      ping: vi.fn().mockResolvedValue("PONG"),
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
    };
    mocks.getRedis.mockReturnValue(redis);

    const queries: string[] = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push(sql);
        if (/^\s*SELECT\s+1\b/i.test(sql)) {
          return [{ ok: 1 }];
        }
        if (/SELECT\s+value\s+FROM\s+sync_state\s+WHERE\s+key\s*=\s*\$1/i.test(sql)) {
          return params[0] === "site_controls"
            ? [{ value: { registrationPaused: true } }]
            : [];
        }
        if (/FROM\s+sync_state/i.test(sql)) {
          return [
            {
              key: "galleries_cursor",
              value: {
                total: 1200,
                denseCount: 1180,
                maxSyncedId: 4050,
                lastIncrementalSyncAt: "2026-12-06T00:00:00.000Z",
              },
              updated_at: "2026-12-06T00:00:00.000Z",
            },
            {
              key: "site_controls",
              value: { registrationPaused: true },
              updated_at: "2026-12-06T01:00:00.000Z",
            },
            {
              key: "tags_cursor",
              value: {
                total: 500,
                staleCandidateIds: [1, 2, 3, 4],
                checkpoint: {
                  nextOffset: 200,
                  stoppedReason: "rate_limit",
                  stoppedAt: "2026-12-06T01:30:00.000Z",
                },
              },
              updated_at: new Date("2026-12-06T01:30:00.000Z"),
            },
          ];
        }
        if (/generate_series/i.test(sql)) {
          return [
            { day: "2026-12-05", users: 1, bookmarks: 4, likes: 3, views: 12 },
            { day: "2026-12-06", users: 3, bookmarks: 8, likes: 5, views: 20 },
          ];
        }
        if (/GROUP\s+BY\s+BTRIM\(category\)/i.test(sql)) {
          return [
            { category: "XingYan", count: 420 },
            { category: "MyGirl", count: 280 },
          ];
        }
        return [
          {
            users_total: 42,
            users_today: 3,
            users_disabled: 2,
            users_verified_email: 15,
            active_sessions: 11,
            bookmarks_total: 120,
            likes_total: 85,
            view_history_total: 340,
            galleries_displayable: 1150,
            galleries_enriched: 900,
            galleries_displayable_enriched: 896,
            galleries_hidden: 4,
            tags_total: 500,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);

    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain(
      `${SESSION_COOKIE_NAME}=renewed-admin-tok`
    );

    const body = await res.json();
    expect(body.services).toEqual({
      db: {
        ok: true,
        configured: true,
        latencyMs: expect.any(Number),
      },
      redis: {
        ok: true,
        configured: true,
        latencyMs: expect.any(Number),
      },
      emailEnabled: true,
      registrationPaused: true,
    });
    expect(body.metrics).toEqual({
      usersTotal: 42,
      usersToday: 3,
      usersDisabled: 2,
      usersVerifiedEmail: 15,
      activeSessions: 11,
      bookmarksTotal: 120,
      likesTotal: 85,
      viewHistoryTotal: 340,
      galleriesDisplayable: 1150,
      galleriesEnriched: 900,
      galleriesHidden: 4,
      tagsTotal: 500,
    });
    expect(body.charts).toEqual({
      activitySeries: [
        { date: "2026-12-05", users: 1, bookmarks: 4, likes: 3, views: 12 },
        { date: "2026-12-06", users: 3, bookmarks: 8, likes: 5, views: 20 },
      ],
      topCategories: [
        { category: "XingYan", count: 420 },
        { category: "MyGirl", count: 280 },
      ],
      catalogBreakdown: {
        displayableEnriched: 896,
        displayableUnenriched: 254,
        hidden: 4,
      },
    });

    // Compacts staleCandidateIds array into staleCandidateCount rather than sending huge arrays
    const tagsRow = body.syncStates.find(
      (s: { key: string }) => s.key === "tags_cursor"
    );
    expect(tagsRow).toBeDefined();
    expect(tagsRow.summary.staleCandidateCount).toBe(4);
    expect(tagsRow.summary.staleCandidateIds).toBeUndefined();

    // Ensures Asia/Shanghai UTC+8 daily calculation and hidden_at IS NULL exclusion
    const metricsSql = queries.find((sql) => /users_today/i.test(sql));
    expect(metricsSql).toBeDefined();
    expect(metricsSql).toContain("Asia/Shanghai");
    expect(metricsSql).toMatch(/hidden_at\s+IS\s+NULL/i);
    expect(metricsSql).not.toMatch(/hidden_at\s+IS\s+NULL\)\s+AND\s+hidden_at\s+IS\s+NULL/i);
    expect(metricsSql).toMatch(/hidden_at\s+IS\s+NOT\s+NULL/i);
    expect(JSON.stringify(body)).not.toContain("re_test_secret");
  });

  it("reports unconfigured or degraded Redis and DB probe failure gracefully without leaking secrets", async () => {
    mocks.getSession.mockResolvedValue({
      user: ADMIN_USER,
      tokenHash: "admin-hash",
      refreshedCookieValue: null,
    });

    // Unconfigured Redis + failed DB probe
    mocks.getRedis.mockReturnValue(null);
    mocks.getDb.mockReturnValue({
      query: vi
        .fn()
        .mockRejectedValue(
          new Error("postgres://user:supersecret@db.host/app connection refused")
        ),
    });

    const res = await GET(makeReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.services.db.ok).toBe(false);
    expect(body.services.db.configured).toBe(true);
    expect(body.services.db.error).not.toContain("supersecret");
    expect(body.services.redis).toEqual({
      ok: false,
      configured: false,
      latencyMs: null,
    });
    expect(body.services.registrationPaused).toBe(false);
    expect(body.charts).toEqual({
      activitySeries: [],
      topCategories: [],
      catalogBreakdown: {
        displayableEnriched: 0,
        displayableUnenriched: 0,
        hidden: 0,
      },
    });

    // Configured Redis throwing on ping
    mocks.getRedis.mockReturnValue({
      ping: vi.fn().mockRejectedValue(new Error("redis timeout")),
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/^\s*SELECT\s+1\b/i.test(sql)) return [{ ok: 1 }];
        if (/FROM\s+sync_state/i.test(sql)) return [];
        if (/generate_series/i.test(sql)) return [];
        if (/GROUP\s+BY\s+BTRIM\(category\)/i.test(sql)) return [];
        return [{}];
      }),
    });
    const redisErrRes = await GET(makeReq());
    expect(redisErrRes.status).toBe(200);
    const redisErrBody = await redisErrRes.json();
    expect(redisErrBody.services.redis).toMatchObject({
      ok: false,
      configured: true,
    });
    expect(redisErrBody.services.db.ok).toBe(true);

    // Degraded DB still resolves registrationPaused accurately from Redis site:controls cache
    mocks.getRedis.mockReturnValue({
      ping: vi.fn().mockResolvedValue("PONG"),
      get: vi.fn().mockResolvedValue(JSON.stringify({ registrationPaused: true })),
    });
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("db offline")),
    });
    const degradedWithRedisRes = await GET(makeReq());
    expect(degradedWithRedisRes.status).toBe(200);
    const degradedWithRedisBody = await degradedWithRedisRes.json();
    expect(degradedWithRedisBody.services.db.ok).toBe(false);
    expect(degradedWithRedisBody.services.redis.ok).toBe(true);
    expect(degradedWithRedisBody.services.registrationPaused).toBe(true);
  });
});
