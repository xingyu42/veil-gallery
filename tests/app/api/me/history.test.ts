import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@/lib/account-types";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient, DbRow } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  checkMeInteractRateLimit: vi.fn(),
  scheduleMissingGalleryEnrichment: vi.fn(),
  scheduleMissingGalleriesEnrichment: vi.fn(),
  isGalleryHidden: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

vi.mock("@/lib/auth-session", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/auth-session")>();
  return {
    ...original,
    getSession: mocks.getSession,
  };
});

vi.mock("@/lib/rate-limit", () => ({
  checkMeInteractRateLimit: mocks.checkMeInteractRateLimit,
}));

vi.mock("@/lib/account-galleries", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/account-galleries")>();
  return {
    ...original,
    scheduleMissingGalleryEnrichment: mocks.scheduleMissingGalleryEnrichment,
    scheduleMissingGalleriesEnrichment: mocks.scheduleMissingGalleriesEnrichment,
  };
});

vi.mock("@/lib/gallery-hidden", () => ({
  isGalleryHidden: mocks.isGalleryHidden,
}));

import { DELETE, GET, runtime } from "@/app/api/me/history/route";
import {
  DELETE as DELETE_ITEM,
  POST as POST_ITEM,
  runtime as itemRuntime,
} from "@/app/api/me/history/[galleryId]/route";

function makeMember(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 21,
    username: "Reader_21",
    role: "member",
    mustChangePassword: false,
    hasEmail: false,
    emailMasked: null,
    historyPaused: false,
    createdAt: "2026-10-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeGetHistoryRequest(query = "") {
  return new NextRequest(`http://localhost:3000/api/me/history${query}`, {
    method: "GET",
  });
}

function makeClearHistoryRequest(origin: string | null = "http://localhost:3000") {
  const headers: Record<string, string> = {};
  if (origin !== null) {
    headers.origin = origin;
  }
  return new NextRequest("http://localhost:3000/api/me/history", {
    method: "DELETE",
    headers,
  });
}

function makeItemHistoryRequest(
  method: "POST" | "DELETE",
  galleryId: string,
  origin: string | null = "http://localhost:3000",
  body?: string
) {
  const headers: Record<string, string> = {};
  if (origin !== null) {
    headers.origin = origin;
  }
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  return new NextRequest(`http://localhost:3000/api/me/history/${galleryId}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkMeInteractRateLimit.mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 59,
    resetMs: 0,
  });
  mocks.scheduleMissingGalleryEnrichment.mockResolvedValue(undefined);
  mocks.isGalleryHidden.mockResolvedValue(false);
});

describe("GET /api/me/history", () => {
  it("runs on nodejs runtime, enforces authentication (401), and returns calm 503 on outage", async () => {
    expect(runtime).toBe("nodejs");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await GET(makeGetHistoryRequest());
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.getDb).not.toHaveBeenCalled();

    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const dbDown = await GET(makeGetHistoryRequest());
    expect(dbDown.status).toBe(503);
    expect(dbDown.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(dbDown.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });

  it("queries joined gallery rows sorted by last_viewed_at DESC, clamps pagination, and includes viewed_at + paused", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)/i.test(sql)) {
          return [{ total: 30 }];
        }
        return [
          {
            gallery_id: 447,
            last_viewed_at: new Date("2026-10-12T09:15:30.000Z"),
            id: 447,
            title: "[XingYan] Vol.447 Model",
            series_number: "Vol.447",
            category: "XingYan",
            image_count: 70,
            uploaded_images: 70,
            status: "ready",
            updated_at: new Date("2026-10-10T12:00:00.000Z"),
            cover_image_id: 9001,
            cover_width: 1200,
            cover_height: 1800,
            cover_orientation: "portrait",
            cover_file_name: "001.jpg",
          },
          {
            gallery_id: 888,
            last_viewed_at: "2026-10-11T08:00:00.000Z",
            id: null,
            title: null,
            cover_image_id: null,
          },
        ];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember({ historyPaused: true }),
      tokenHash: "hash-21",
      refreshedCookieValue: "renewed-token-21",
    });

    const res = await GET(makeGetHistoryRequest("?limit=99&offset=0"));

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-token-21");
    expect(queries).toHaveLength(2);

    const listQuery = queries.find((q) => /LEFT\s+JOIN\s+galleries/i.test(q.sql) && /LIMIT/i.test(q.sql));
    expect(listQuery).toBeDefined();
    expect(listQuery!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);
    expect(listQuery!.sql).toMatch(
      /ORDER\s+BY\s+h\.last_viewed_at\s+DESC,\s*h\.gallery_id\s+DESC\s+LIMIT\s+\$2\s+OFFSET\s+\$3/i
    );
    expect(listQuery!.params).toEqual([21, 48, 0]);

    const countQuery = queries.find((q) => /COUNT\(\*\)/i.test(q.sql));
    expect(countQuery).toBeDefined();
    expect(countQuery!.sql).toMatch(/LEFT\s+JOIN\s+galleries\s+g\s+ON\s+g\.id\s*=\s*h\.gallery_id/i);
    expect(countQuery!.sql).toMatch(/g\.id\s+IS\s+NULL\s+OR\s+g\.hidden_at\s+IS\s+NULL/i);

    const body = await res.json();
    expect(body).toEqual({
      items: [
        {
          id: 447,
          title: "[XingYan] Vol.447 Model",
          series_number: "Vol.447",
          category: "XingYan",
          image_count: 70,
          uploaded_images: 70,
          status: "ready",
          updated_at: "2026-10-10T12:00:00.000Z",
          cover: {
            image_id: 9001,
            width: 1200,
            height: 1800,
            orientation: "portrait",
            file_name: "001.jpg",
          },
          viewed_at: "2026-10-12T09:15:30.000Z",
        },
        {
          id: 888,
          title: "图集 #888",
          series_number: null,
          category: null,
          image_count: 0,
          uploaded_images: 0,
          status: "ready",
          updated_at: "",
          cover: null,
          viewed_at: "2026-10-11T08:00:00.000Z",
        },
      ],
      total: 30,
      has_next: true,
      next_offset: 2,
      paused: true,
    });
    expect(mocks.scheduleMissingGalleriesEnrichment).toHaveBeenCalledWith(
      db,
      expect.arrayContaining([expect.objectContaining({ gallery_id: 888, id: null })])
    );
  });

  it("defaults limit to 24, rejects invalid or oversized paging params with 400, and marks has_next=false on last/empty page", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)/i.test(sql)) {
          return [{ total: 2 }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const defaultRes = await GET(makeGetHistoryRequest());
    expect(defaultRes.status).toBe(200);
    expect(queries.find((q) => /LIMIT/i.test(q.sql))!.params).toEqual([21, 24, 0]);
    await expect(defaultRes.json()).resolves.toEqual({
      items: [],
      total: 2,
      has_next: false,
      next_offset: 0,
      paused: false,
    });

    queries.length = 0;
    for (const badQuery of [
      "?limit=0&offset=10",
      "?offset=-5",
      "?offset=100001",
      "?offset=999999999999999999999",
    ]) {
      const badRes = await GET(makeGetHistoryRequest(badQuery));
      expect(badRes.status).toBe(400);
      await expect(badRes.json()).resolves.toEqual({ error: "无效的分页参数" });
    }
    expect(queries).toHaveLength(0);
  });
});

describe("DELETE /api/me/history", () => {
  it("enforces same-origin CSRF (403) and session authentication (401)", async () => {
    const forbidden = await DELETE(makeClearHistoryRequest("https://evil.example"));
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await DELETE(makeClearHistoryRequest());
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("clears all view history rows for the authenticated Member and handles DB failures with 503", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const res = await DELETE(makeClearHistoryRequest());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(queries).toEqual([
      {
        sql: "DELETE FROM user_view_history WHERE user_id = $1",
        params: [21],
      },
    ]);
    await expect(res.json()).resolves.toEqual({ ok: true });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("db outage")),
    });
    const failed = await DELETE(makeClearHistoryRequest());
    expect(failed.status).toBe(503);
    await expect(failed.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
    errSpy.mockRestore();
  });
});

describe("POST /api/me/history/[galleryId]", () => {
  it("runs on nodejs runtime and enforces CSRF (403) and Member auth (401)", async () => {
    expect(itemRuntime).toBe("nodejs");

    const forbidden = await POST_ITEM(
      makeItemHistoryRequest("POST", "447", "https://evil.example"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("does not short-circuit on stale cached user.historyPaused and relies on the authoritative FOR SHARE DB CTE", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    let dbAllowsRecording = true;
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/INSERT\s+INTO\s+user_view_history/i.test(sql)) {
          return [{ recorded: dbAllowsRecording }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember({ historyPaused: true }),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    // Cached historyPaused=true, but DB resumed -> records history & enriches
    const resumedRes = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(resumedRes.status).toBe(204);
    expect(resumedRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.checkMeInteractRateLimit).toHaveBeenCalledWith(21);
    expect(queries.some((q) => /history_paused\s*=\s*FALSE[\s\S]*FOR\s+SHARE/i.test(q.sql))).toBe(
      true
    );
    expect(mocks.scheduleMissingGalleryEnrichment).toHaveBeenCalledWith(db, 447);

    // DB confirms history_paused=true (recorded: false) -> returns 204 without trimming or enriching
    queries.length = 0;
    mocks.scheduleMissingGalleryEnrichment.mockClear();
    dbAllowsRecording = false;
    const pausedRes = await POST_ITEM(makeItemHistoryRequest("POST", "448"), {
      params: Promise.resolve({ galleryId: "448" }),
    });
    expect(pausedRes.status).toBe(204);
    expect(queries).toHaveLength(1);
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();

    // Invalid galleryId still fails fast with 400 before rate limit or DB
    mocks.checkMeInteractRateLimit.mockClear();
    queries.length = 0;
    for (const badId of ["0", "abc", "-1"]) {
      const badPausedRes = await POST_ITEM(makeItemHistoryRequest("POST", badId), {
        params: Promise.resolve({ galleryId: badId }),
      });
      expect(badPausedRes.status).toBe(400);
      expect(badPausedRes.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(mocks.checkMeInteractRateLimit).not.toHaveBeenCalled();
    expect(queries).toHaveLength(0);
  });

  it("enforces checkMeInteractRateLimit (429 + Retry-After) and validates positive integer galleryId (400)", async () => {
    mocks.getSession.mockResolvedValue({
      user: makeMember({ historyPaused: false }),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.checkMeInteractRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 60,
      remaining: 0,
      resetMs: 12_500,
    });

    const limited = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(limited.headers.get("Retry-After")).toBe("13");
    expect(mocks.checkMeInteractRateLimit).toHaveBeenCalledWith(21);
    expect(mocks.getDb).not.toHaveBeenCalled();

    for (const badId of ["0", "-5", "abc", "12abc", "999999999999"]) {
      const badRes = await POST_ITEM(makeItemHistoryRequest("POST", badId), {
        params: Promise.resolve({ galleryId: badId }),
      });
      expect(badRes.status).toBe(400);
      expect(badRes.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("upserts view history idempotently, trims beyond 500 cap, triggers missing gallery enrichment, and ignores client metadata", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/INSERT\s+INTO\s+user_view_history/i.test(sql)) {
          return [{ recorded: true }];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const poisonedBody = JSON.stringify({
      title: "Poisoned Title",
      coverId: 999999,
      last_image_index: 42,
    });
    const res = await POST_ITEM(
      makeItemHistoryRequest("POST", "447", "http://localhost:3000", poisonedBody),
      { params: Promise.resolve({ galleryId: "447" }) }
    );

    expect(res.status).toBe(204);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(queries).toHaveLength(2);
    expect(queries[0]!.sql).toMatch(/WITH\s+user_state\s+AS/i);
    expect(queries[0]!.sql).toMatch(/history_paused\s*=\s*FALSE[\s\S]*FOR\s+SHARE/i);
    expect(queries[0]!.sql).toMatch(
      /INSERT\s+INTO\s+user_view_history[\s\S]*ON\s+CONFLICT\s*\(user_id,\s*gallery_id\)\s*DO\s+UPDATE\s+SET\s+last_viewed_at\s*=\s*NOW\(\)/i
    );
    expect(queries[0]!.params).toEqual([21, 447]);
    expect(queries[0]!.params).not.toContain("Poisoned Title");
    expect(queries[1]!.sql).toMatch(
      /DELETE\s+FROM\s+user_view_history[\s\S]*ORDER\s+BY\s+last_viewed_at\s+DESC,\s*gallery_id\s+DESC\s+OFFSET\s+500/i
    );
    expect(queries[1]!.params).toEqual([21]);
    expect(mocks.scheduleMissingGalleryEnrichment).toHaveBeenCalledWith(db, 447);
  });

  it("skips trim and enrichment cleanly with 204 when DB user_state shows history_paused became true concurrently", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [{ recorded: false }];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember({ historyPaused: false }),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const res = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(res.status).toBe(204);
    expect(queries).toHaveLength(1);
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();
  });

  it("caps stored history at 500 entries per Member when inserting more than 500 galleries", async () => {
    let clock = 1_700_000_000_000;
    const store = new Map<number, number>();
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        if (/INSERT\s+INTO\s+user_view_history/i.test(sql)) {
          const gid = Number(params[1]);
          store.set(gid, ++clock);
          return [{ recorded: true }];
        }
        if (/DELETE\s+FROM\s+user_view_history[\s\S]*OFFSET\s+500/i.test(sql)) {
          const sorted = [...store.entries()].sort(
            (a, b) => b[1] - a[1] || b[0] - a[0]
          );
          for (const [gid] of sorted.slice(500)) {
            store.delete(gid);
          }
          return [];
        }
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    for (let gid = 1; gid <= 503; gid += 1) {
      const res = await POST_ITEM(makeItemHistoryRequest("POST", String(gid)), {
        params: Promise.resolve({ galleryId: String(gid) }),
      });
      expect(res.status).toBe(204);
    }

    expect(store.size).toBe(500);
    expect(store.has(1)).toBe(false);
    expect(store.has(2)).toBe(false);
    expect(store.has(3)).toBe(false);
    expect(store.has(4)).toBe(true);
    expect(store.has(503)).toBe(true);
  });

  it("returns 503 when database is unavailable or upsert fails", async () => {
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValueOnce(null);

    const noDb = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(noDb.status).toBe(503);
    await expect(noDb.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("neon quota")),
    });
    const queryErr = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(queryErr.status).toBe(503);
    errSpy.mockRestore();
  });

  it("blocks POST with 404 before DB write or enrichment when gallery is hidden, while leaving DELETE idempotent", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.isGalleryHidden.mockResolvedValueOnce(true);

    const hiddenPost = await POST_ITEM(makeItemHistoryRequest("POST", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(hiddenPost.status).toBe(404);
    expect(hiddenPost.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(hiddenPost.json()).resolves.toEqual({ error: "图集不存在" });
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447, db);
    expect(queries).toHaveLength(0);
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();

    mocks.isGalleryHidden.mockResolvedValue(true);
    const delRes = await DELETE_ITEM(makeItemHistoryRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(delRes.status).toBe(200);
    await expect(delRes.json()).resolves.toEqual({ ok: true });
  });
});

describe("DELETE /api/me/history/[galleryId]", () => {
  it("enforces CSRF (403), auth (401), and positive galleryId validation (400)", async () => {
    const forbidden = await DELETE_ITEM(
      makeItemHistoryRequest("DELETE", "447", "https://evil.example"),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(forbidden.status).toBe(403);

    mocks.getSession.mockResolvedValueOnce({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await DELETE_ITEM(makeItemHistoryRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(unauth.status).toBe(401);

    mocks.getSession.mockResolvedValueOnce({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    const invalid = await DELETE_ITEM(makeItemHistoryRequest("DELETE", "0"), {
      params: Promise.resolve({ galleryId: "0" }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("idempotently deletes the single gallery history row and returns 200 { ok: true }", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: makeMember(),
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const res = await DELETE_ITEM(makeItemHistoryRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(queries).toEqual([
      {
        sql: "DELETE FROM user_view_history WHERE user_id = $1 AND gallery_id = $2",
        params: [21, 447],
      },
    ]);
    await expect(res.json()).resolves.toEqual({ ok: true });

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockReturnValueOnce({
      query: vi.fn().mockRejectedValue(new Error("db error")),
    });
    const failed = await DELETE_ITEM(makeItemHistoryRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(failed.status).toBe(503);
    errSpy.mockRestore();
  });
});
