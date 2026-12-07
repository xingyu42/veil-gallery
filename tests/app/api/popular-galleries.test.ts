import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient } from "@/lib/db";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getRedis: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/redis", () => ({ getRedis: mocks.getRedis }));

import { GET } from "@/app/api/popular-galleries/route";

function makeRequest(queryString = ""): NextRequest {
  const url = queryString
    ? `http://localhost:3000/api/popular-galleries?${queryString}`
    : "http://localhost:3000/api/popular-galleries";
  return new NextRequest(url);
}

function makeBoardRedis(boards: Record<string, string[]>, hiddenSet: Set<string> = new Set()) {
  const zcardKeys: string[] = [];
  const zrangeKeys: string[] = [];
  const snapshots: Record<string, Record<string, unknown>> = {
    "101": {
      title: "[Brand] Vol.101 First",
      cover_id: 9101,
      category: "Brand",
      image_count: 40,
      updated_at: "2026-12-05T08:00:00.000Z",
    },
    "102": {
      title: "[Brand] Vol.102 Hidden",
      cover_id: 9102,
      category: "Brand",
      image_count: 30,
      updated_at: "2026-12-05T07:00:00.000Z",
    },
    "103": {
      title: "[Brand] Vol.103 Second Visible",
      cover_id: 9103,
      category: "Brand",
      image_count: 25,
      updated_at: "2026-12-05T06:00:00.000Z",
    },
  };

  const pipeline = vi.fn(() => {
    let targetKey = "";
    let start = 0;
    let stop = 0;
    const p = {
      zcard(key: string) {
        targetKey = key;
        zcardKeys.push(key);
        return p;
      },
      zrange(key: string, s: number, e: number) {
        targetKey = key;
        start = s;
        stop = e;
        zrangeKeys.push(key);
        return p;
      },
      async exec() {
        const list = boards[targetKey] ?? [];
        return [list.length, list.slice(start, stop + 1)];
      },
    };
    return p;
  });

  const smismember = vi.fn(async (_key: string, ids: string[]) =>
    ids.map((id) => (hiddenSet.has(id) ? 1 : 0))
  );
  const hmget = vi.fn(async (_hash: string, ...ids: string[]) => {
    const out: Record<string, unknown> = {};
    for (const id of ids) {
      out[id] = snapshots[id] ?? null;
    }
    return out;
  });

  return {
    redis: {
      pipeline,
      smismember,
      hmget,
      get: vi.fn(async (key: string) => key === "gallery:hidden:ready" ? "1" : null),
      ttl: vi.fn().mockResolvedValue(300),
    },
    zcardKeys,
    zrangeKeys,
    smismember,
    hmget,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  // 2026-12-06 10:00:00 UTC+8 (2026-W49, 2026-12)
  vi.setSystemTime(new Date("2026-12-06T02:00:00.000Z"));
  mocks.getDb.mockReturnValue(null);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/popular-galleries", () => {
  it("serves historical day, week, and month boards from existing Redis window keys with Hidden Gallery filtering", async () => {
    const { redis, zrangeKeys } = makeBoardRedis({
      "gallery:pv:day:2026-12-05": ["101", "102", "103"],
      "gallery:pv:week:2026-W48": ["103", "101"],
      "gallery:pv:month:2026-11": ["102", "103"],
    });
    mocks.getRedis.mockReturnValue(redis);
    const db: DbClient = {
      query: vi.fn().mockResolvedValue([{ id: 102 }]),
    };
    mocks.getDb.mockReturnValue(db);

    const dayRes = await GET(
      makeRequest("window=day&period=2026-12-05&limit=12&offset=0")
    );
    expect(dayRes.status).toBe(200);
    expect(dayRes.headers.get("Cache-Control")).toBe("private, no-store");
    const dayBody = await dayRes.json();
    expect(dayBody.period).toBe("2026-12-05");
    expect(dayBody.items.map((g: { id: number }) => g.id)).toEqual([101, 103]);

    const weekRes = await GET(makeRequest("window=week&period=2026-W48"));
    expect(weekRes.status).toBe(200);
    const weekBody = await weekRes.json();
    expect(weekBody.period).toBe("2026-W48");
    expect(weekBody.items.map((g: { id: number }) => g.id)).toEqual([103, 101]);

    const monthRes = await GET(makeRequest("window=month&period=2026-11"));
    expect(monthRes.status).toBe(200);
    const monthBody = await monthRes.json();
    expect(monthBody.period).toBe("2026-11");
    expect(monthBody.items.map((g: { id: number }) => g.id)).toEqual([103]);

    expect(zrangeKeys).toEqual([
      "gallery:pv:day:2026-12-05",
      "gallery:pv:week:2026-W48",
      "gallery:pv:month:2026-11",
    ]);
  });

  it("accepts explicit current period and omitted period cleanly", async () => {
    const { redis, zrangeKeys } = makeBoardRedis({
      "gallery:pv:day:2026-12-06": ["101"],
      "gallery:pv": ["103"],
    });
    mocks.getRedis.mockReturnValue(redis);

    const explicitCurrent = await GET(makeRequest("window=day&period=2026-12-06"));
    expect(explicitCurrent.status).toBe(200);
    expect((await explicitCurrent.json()).period).toBe("2026-12-06");

    const omittedCurrent = await GET(makeRequest("window=day"));
    expect(omittedCurrent.status).toBe(200);
    expect((await omittedCurrent.json()).period).toBe("2026-12-06");

    const allBoard = await GET(makeRequest("window=all"));
    expect(allBoard.status).toBe(200);
    const allBody = await allBoard.json();
    expect(allBody.period).toBeNull();
    expect(allBody.items.map((g: { id: number }) => g.id)).toEqual([103]);

    expect(zrangeKeys).toEqual([
      "gallery:pv:day:2026-12-06",
      "gallery:pv:day:2026-12-06",
      "gallery:pv",
    ]);
  });

  it("rejects malformed, future, out-of-retention, and all-window period parameters with HTTP 400 and no-store", async () => {
    const { redis, zrangeKeys } = makeBoardRedis({});
    mocks.getRedis.mockReturnValue(redis);

    const invalidQueries = [
      "window=all&period=2026-12-06",
      "window=day&period=2026-02-30",
      "window=day&period=2026-12-07",
      "window=day&period=2026-11-05",
      "window=week&period=2025-W53",
      "window=week&period=2026-W50",
      "window=week&period=2026-W36",
      "window=week&period=2026-12-05",
      "window=month&period=2026-13",
      "window=month&period=2027-01",
      "window=month&period=2025-12",
    ];

    for (const qs of invalidQueries) {
      const res = await GET(makeRequest(qs));
      expect(res.status, qs).toBe(400);
      expect(res.headers.get("Cache-Control"), qs).toBe("no-store");
      const body = await res.json();
      expect(body.error, qs).toBe("INVALID_PERIOD");
      expect(typeof body.message, qs).toBe("string");
      expect(body.message, qs).not.toMatch(/Redis|Neon|Postgres|API|数据库|接口/);
    }

    expect(zrangeKeys).toEqual([]);
  });
});
