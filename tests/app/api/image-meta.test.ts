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
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual(meta);

    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/SELECT\s+hidden_at\s+FROM\s+galleries/i);

    const task = mocks.after.mock.calls[0]![0] as () => Promise<void>;
    await task();

    expect(queries).toHaveLength(2);
    expect(queries[1]!.sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(queries[1]!.sql).not.toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(queries[1]!.sql).toMatch(/enriched_at\s*=\s*galleries\.enriched_at/i);
    const tagsParam = queries[1]!.params.find((p) => Array.isArray(p)) as string[];
    expect(tagsParam).toEqual([
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P)",
      "丝袜",
      "Cosplay",
    ]);
    expect(queries[1]!.params).toContain("丝袜 cosplay");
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

  it.each([undefined, { id: "invalid", title: "Private title" }])(
    "returns only attribution-free metadata for an unverifiable parent (%j)",
    async (gallery) => {
      mocks.getImageMeta.mockResolvedValue({ ...makeMeta(), gallery, sort_order: 3 });
      const res = await GET(new Request("http://localhost:3000/api/image/12345/meta"), {
        params: Promise.resolve({ id: "12345" }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await res.json()).toEqual({
        id: 12345, width: 1200, height: 1800, orientation: "portrait", sort_order: 3,
      });
      expect(mocks.getDb).not.toHaveBeenCalled();
      expect(mocks.after).not.toHaveBeenCalled();
    }
  );

  it("blocks hidden or unverified galleries with 404 private, no-store without scheduling after(), while keeping async enrichment fail-open", async () => {
    const meta = makeMeta();
    mocks.getImageMeta.mockResolvedValue(meta);

    // 1. Neither DB nor Redis configured (hidden feature disabled) -> allowed 200 without scheduling after()
    mocks.getDb.mockReturnValue(null);
    const res1 = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(res1.status).toBe(200);
    await expect(res1.json()).resolves.toEqual(meta);
    expect(mocks.after).toHaveBeenCalledTimes(1);

    // 2. Hidden gallery -> blocked 404 private, no-store, no enrichment scheduled
    vi.clearAllMocks();
    mocks.getImageMeta.mockResolvedValue(meta);
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockResolvedValue([{ hidden_at: "2026-12-06T00:00:00.000Z" }]),
    });
    const hiddenRes = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(hiddenRes.status).toBe(404);
    expect(hiddenRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.after).not.toHaveBeenCalled();

    // 3. Visibility DB lookup throws -> fail-closed 404 (cannot confirm visibility)
    vi.clearAllMocks();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getImageMeta.mockResolvedValue(meta);
    mocks.getDb.mockReturnValue({
      query: vi.fn().mockRejectedValue(new Error("neon quota exceeded")),
    });
    const unknownRes = await GET(
      new Request("http://localhost:3000/api/image/12345/meta"),
      { params: Promise.resolve({ id: "12345" }) }
    );
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(mocks.after).not.toHaveBeenCalled();

    // 4. Visibility confirmed visible, then async enrichment write throws -> still 200 and fail-open in after()
    vi.clearAllMocks();
    mocks.getImageMeta.mockResolvedValue(meta);
    mocks.getDb.mockReturnValue({
      query: vi.fn(async (sql: string) => {
        if (/SELECT\s+hidden_at/i.test(sql)) return [{ hidden_at: null }];
        throw new Error("neon quota exceeded");
      }),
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
