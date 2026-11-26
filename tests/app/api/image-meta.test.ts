import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageMeta } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getImageMeta: vi.fn(),
  getDb: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return { ...original, after: mocks.after };
});
vi.mock("@/lib/api", () => ({
  getImageMeta: mocks.getImageMeta,
}));
vi.mock("@/lib/db", () => ({
  getDb: mocks.getDb,
}));

import { GET } from "@/app/api/image/[id]/meta/route";

function makeMeta(overrides: Partial<ImageMeta> = {}): ImageMeta {
  return {
    id: 12345,
    width: 1200,
    height: 1800,
    orientation: "portrait",
    gallery: {
      id: 447,
      title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P)",
      category: "XingYan星颜社",
    },
    model_name: "Hoshilily",
    model_name_cn: "星之迟迟",
    release_time: "2026-10-10T00:00:00.000Z",
    tags: [
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P)",
      "丝袜",
      " 丝袜 ",
      "Cosplay",
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/image/[id]/meta", () => {
  it("returns upstream ImageMeta with Cache-Control and schedules after() read-through Gallery Enrichment", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        queries.push({ sql, params });
        return [];
      }),
    });
    const meta = makeMeta();
    mocks.getImageMeta.mockResolvedValue(meta);

    const res = await GET(new Request("http://localhost:3000/api/image/12345/meta"), {
      params: Promise.resolve({ id: "12345" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, s-maxage=86400, stale-while-revalidate=604800"
    );
    await expect(res.json()).resolves.toEqual(meta);

    expect(mocks.after).toHaveBeenCalledTimes(1);
    // DB write happens inside after(), not synchronously before response
    expect(queries).toHaveLength(0);

    const task = mocks.after.mock.calls[0]![0] as () => Promise<void>;
    await task();

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(queries[0]!.sql).not.toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(queries[0]!.sql).toMatch(/enriched_at\s*=\s*galleries\.enriched_at/i);
    const tagsParam = queries[0]!.params.find((p) => Array.isArray(p)) as string[];
    expect(tagsParam).toEqual([
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P)",
      "丝袜",
      "Cosplay",
    ]);
    expect(queries[0]!.params).toContain("丝袜 cosplay");
  });

  it("does not schedule after() on invalid id or upstream failure", async () => {
    const badRes = await GET(
      new Request("http://localhost:3000/api/image/abc/meta"),
      { params: Promise.resolve({ id: "abc" }) }
    );
    expect(badRes.status).toBe(400);
    expect(mocks.after).not.toHaveBeenCalled();

    mocks.getImageMeta.mockRejectedValue(new Error("RATE_LIMIT"));
    const errRes = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(errRes.status).toBe(429);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("remains strictly fail-open when Neon is unconfigured or async write throws", async () => {
    const meta = makeMeta();
    mocks.getImageMeta.mockResolvedValue(meta);

    // 1. Unconfigured Neon
    mocks.getDb.mockReturnValue(null);
    const res1 = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(res1.status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await expect(
      (mocks.after.mock.calls[0]![0] as () => Promise<void>)()
    ).resolves.toBeUndefined();

    // 2. DB throws inside after()
    vi.clearAllMocks();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getImageMeta.mockResolvedValue(meta);
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon quota exceeded")),
    });

    const res2 = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(res2.status).toBe(200);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    await expect(
      (mocks.after.mock.calls[0]![0] as () => Promise<void>)()
    ).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});
