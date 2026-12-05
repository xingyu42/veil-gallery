import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountDbUnavailableError } from "@/lib/auth-session";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getSession: vi.fn(),
  checkMeInteractRateLimit: vi.fn(),
  scheduleMissingGalleryEnrichment: vi.fn(),
  isGalleryHidden: vi.fn(),
  recordGalleryView: vi.fn(),
  adjustGalleryPopularityScore: vi.fn(),
  redisIncr: vi.fn(),
  redisZincrby: vi.fn(),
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

vi.mock("@/lib/account-galleries", () => ({
  scheduleMissingGalleryEnrichment: mocks.scheduleMissingGalleryEnrichment,
}));

vi.mock("@/lib/gallery-hidden", () => ({
  isGalleryHidden: mocks.isGalleryHidden,
}));

vi.mock("@/lib/gallery-views", () => ({
  recordGalleryView: mocks.recordGalleryView,
  adjustGalleryPopularityScore: mocks.adjustGalleryPopularityScore,
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => ({
    incr: mocks.redisIncr,
    zincrby: mocks.redisZincrby,
  }),
}));

import {
  DELETE,
  PUT,
  runtime,
} from "@/app/api/me/bookmarks/[galleryId]/route";

const MEMBER_USER = {
  id: 21,
  username: "Lina_21",
  hasEmail: false,
  emailMasked: null,
  historyPaused: false,
  createdAt: "2026-10-01T00:00:00.000Z",
};

function makeRequest(
  method: "PUT" | "DELETE",
  galleryId: string,
  options?: { origin?: string | null; body?: string }
) {
  const headers: Record<string, string> = {};
  if (options?.origin !== null) {
    headers.origin = options?.origin ?? "http://localhost:3000";
  }
  return new NextRequest(
    `http://localhost:3000/api/me/bookmarks/${galleryId}`,
    {
      method,
      headers,
      ...(options?.body ? { body: options.body } : {}),
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkMeInteractRateLimit.mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 59,
    resetMs: 60_000,
  });
  mocks.scheduleMissingGalleryEnrichment.mockResolvedValue(undefined);
  mocks.isGalleryHidden.mockResolvedValue(false);
});

describe("PUT / DELETE /api/me/bookmarks/[galleryId]", () => {
  it("enforces nodejs runtime, same-origin CSRF, authentication, and interaction rate limit before DB work", async () => {
    expect(runtime).toBe("nodejs");

    const crossOriginPut = await PUT(
      makeRequest("PUT", "447", { origin: "https://evil.example" }),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(crossOriginPut.status).toBe(403);
    expect(crossOriginPut.headers.get("Cache-Control")).toBe("private, no-store");

    const missingOriginDel = await DELETE(
      makeRequest("DELETE", "447", { origin: null }),
      { params: Promise.resolve({ galleryId: "447" }) }
    );
    expect(missingOriginDel.status).toBe(403);

    mocks.getSession.mockResolvedValue({
      user: null,
      tokenHash: null,
      refreshedCookieValue: null,
    });
    const unauth = await PUT(makeRequest("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("Cache-Control")).toBe("private, no-store");

    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.checkMeInteractRateLimit.mockResolvedValueOnce({
      allowed: false,
      limit: 60,
      remaining: 0,
      resetMs: 12_300,
    });
    const rateLimited = await PUT(makeRequest("PUT", "not-an-id"), {
      params: Promise.resolve({ galleryId: "not-an-id" }),
    });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers.get("Cache-Control")).toBe("private, no-store");
    expect(rateLimited.headers.get("Retry-After")).toBe("13");
    expect(mocks.checkMeInteractRateLimit).toHaveBeenCalledWith(21);
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("rejects invalid galleryId values with 400 before touching Postgres", async () => {
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    for (const badId of ["0", "-1", "abc", "12.5", "2147483648"]) {
      const res = await PUT(makeRequest("PUT", badId), {
        params: Promise.resolve({ galleryId: badId }),
      });
      expect(res.status).toBe(400);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it("idempotently bookmarks with empty body, schedules server-only missing enrichment, and NEVER touches gallery-views or Redis popularity", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: "renewed-21",
    });

    const res = await PUT(
      makeRequest("PUT", "447", {
        body: JSON.stringify({ title: "Poison Title", cover_image_id: 999999 }),
      }),
      { params: Promise.resolve({ galleryId: "447" }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("set-cookie")).toContain("vg_session=renewed-21");
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      bookmarked: true,
    });

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /INSERT\s+INTO\s+user_bookmarks\s*\(user_id,\s*gallery_id\)[\s\S]*ON\s+CONFLICT[\s\S]*DO\s+NOTHING/i
    );
    expect(queries[0]!.params).toEqual([21, 447]);
    expect(mocks.scheduleMissingGalleryEnrichment).toHaveBeenCalledWith(db, 447);

    // Private isolation check: bookmarks must NEVER affect /popular or Redis gallery:pv*
    expect(mocks.recordGalleryView).not.toHaveBeenCalled();
    expect(mocks.adjustGalleryPopularityScore).not.toHaveBeenCalled();
    expect(mocks.redisIncr).not.toHaveBeenCalled();
    expect(mocks.redisZincrby).not.toHaveBeenCalled();

    const routeSrc = readFileSync(
      resolve(process.cwd(), "src/app/api/me/bookmarks/[galleryId]/route.ts"),
      "utf8"
    );
    expect(routeSrc).not.toContain("gallery-views");
    expect(routeSrc).not.toContain("gallery:pv");
  });

  it("blocks PUT with 404 before DB write or enrichment when gallery is hidden, while leaving DELETE idempotent", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.isGalleryHidden.mockResolvedValueOnce(true);

    const hiddenPut = await PUT(makeRequest("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(hiddenPut.status).toBe(404);
    expect(hiddenPut.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(hiddenPut.json()).resolves.toEqual({ error: "图集不存在" });
    expect(mocks.isGalleryHidden).toHaveBeenCalledWith(447, db);
    expect(queries).toHaveLength(0);
    expect(mocks.scheduleMissingGalleryEnrichment).not.toHaveBeenCalled();

    mocks.isGalleryHidden.mockResolvedValue(true);
    const delRes = await DELETE(makeRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(delRes.status).toBe(200);
    await expect(delRes.json()).resolves.toEqual({
      galleryId: 447,
      bookmarked: false,
    });
  });

  it("idempotently deletes bookmarks and never touches gallery-views", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    };
    mocks.getDb.mockReturnValue(db);
    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });

    const res = await DELETE(makeRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      galleryId: 447,
      bookmarked: false,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /DELETE\s+FROM\s+user_bookmarks\s+WHERE\s+user_id\s*=\s*\$1\s+AND\s+gallery_id\s*=\s*\$2/i
    );
    expect(queries[0]!.params).toEqual([21, 447]);
    expect(mocks.recordGalleryView).not.toHaveBeenCalled();
    expect(mocks.redisZincrby).not.toHaveBeenCalled();
  });

  it("returns calm Chinese 503 when session or database fails", async () => {
    mocks.getSession.mockRejectedValueOnce(new AccountDbUnavailableError());
    const res1 = await PUT(makeRequest("PUT", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(res1.status).toBe(503);
    await expect(res1.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });

    mocks.getSession.mockResolvedValue({
      user: MEMBER_USER,
      tokenHash: "hash-21",
      refreshedCookieValue: null,
    });
    mocks.getDb.mockReturnValue(null);
    const res2 = await DELETE(makeRequest("DELETE", "447"), {
      params: Promise.resolve({ galleryId: "447" }),
    });
    expect(res2.status).toBe(503);
    await expect(res2.json()).resolves.toEqual({
      error: "账号服务暂时繁忙，请稍后再试",
    });
  });
});
