import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import { normalizeSearchTitle } from "@/lib/search-normalize";
import { syncGalleries } from "@/lib/search-sync";
import type { GalleryListItem } from "@/lib/types";

function makeGallery(
  id: number,
  overrides: Partial<GalleryListItem> = {}
): GalleryListItem {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category: "Cosplay",
    image_count: 50,
    uploaded_images: 50,
    status: "ready",
    updated_at: "2026-10-01T00:00:00.000Z",
    cover: {
      image_id: id * 10,
      width: 800,
      height: 1200,
      orientation: "portrait",
    },
    ...overrides,
  };
}

function createFakeDb(initialCursor?: Record<string, unknown>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const cursorStore = new Map<string, unknown>();
  if (initialCursor) {
    cursorStore.set("galleries_cursor", initialCursor);
  }

  const db: DbClient = {
    async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
      queries.push({ sql, params });
      if (/SELECT\s+value\s+FROM\s+sync_state/i.test(sql)) {
        const key = String(params[0] ?? "");
        const value = cursorStore.get(key);
        return value !== undefined ? [{ value }] : [];
      }
      if (/INSERT\s+INTO\s+sync_state/i.test(sql)) {
        const key = String(params[0] ?? "");
        const rawValue = params[1];
        cursorStore.set(
          key,
          typeof rawValue === "string" ? JSON.parse(rawValue) : rawValue
        );
        return [];
      }
      return [];
    },
  };

  return { db, queries, cursorStore };
}

function createDatasetFetcher(
  getDataset: () => GalleryListItem[],
  onRequest?: (offset: number, limit: number) => void
) {
  return vi.fn(async (path: string) => {
    const url = new URL(path, "https://veil.ortlinde.com");
    const limit = Number(url.searchParams.get("limit") ?? "100");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    onRequest?.(offset, limit);
    const data = getDataset();
    return {
      items: data.slice(offset, offset + limit),
      total: data.length,
      offset,
      limit,
    };
  });
}

describe("syncGalleries", () => {
  it("performs baseline dense-tail sync, normalizes titles & categories, enforces >=3500ms delay, and avoids destructive SQL", async () => {
    expect(normalizeSearchTitle("示例（７０Ｐ）")).toBe("示例");

    const dataset: GalleryListItem[] = [
      makeGallery(2009, { uploaded_images: 0, cover: null }),
      makeGallery(2008, { uploaded_images: 0, cover: null }),
      makeGallery(2007, { uploaded_images: 0, cover: null }),
      makeGallery(2006, { uploaded_images: 0, cover: null }),
      makeGallery(2005, {
        title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
        category: "Cosplay ",
      }),
      makeGallery(2004, {
        title: "开裆丝袜OL Ｖｏｌ．１００１２ (77P)",
      }),
      makeGallery(2003, {
        title: "纯欲风写真 (4K)",
      }),
      makeGallery(2002, {
        title: "No Cover Placeholder",
        uploaded_images: 10,
        cover: null,
      }),
      makeGallery(2001, {
        title: "Zero Uploaded Placeholder",
        uploaded_images: 0,
      }),
      makeGallery(2000, {
        title: "Final Gallery [12P]",
      }),
    ];

    let currentTime = 10_000;
    const sleepCalls: number[] = [];
    const { db, queries, cursorStore } = createFakeDb();

    const result = await syncGalleries(db, {
      mode: "full",
      batchSize: 3,
      fetchJson: createDatasetFetcher(() => dataset),
      sleep: vi.fn(async (ms: number) => {
        sleepCalls.push(ms);
        currentTime += ms;
      }),
      now: () => currentTime,
    });

    expect(result.mode).toBe("full");
    expect(result.total).toBe(10);
    expect(result.startOffset).toBe(4);
    expect(result.upsertedCount).toBe(4);
    expect(result.skippedCount).toBe(2);
    expect(result.maxSyncedId).toBe(2005);

    expect(sleepCalls.length).toBeGreaterThanOrEqual(1);
    for (const ms of sleepCalls) {
      expect(ms).toBeGreaterThanOrEqual(3500);
    }

    // Never truncate, delete, or heuristically range-delete galleries
    expect(queries.some((q) => /\b(TRUNCATE|DELETE)\b/i.test(q.sql))).toBe(false);
    expect(queries.some((q) => /status\s*=\s*'deleted'/i.test(q.sql))).toBe(false);

    const galleryUpserts = queries.filter((q) =>
      /INSERT\s+INTO\s+galleries/i.test(q.sql)
    );
    expect(galleryUpserts.length).toBeGreaterThanOrEqual(1);
    const allParamsText = galleryUpserts.flatMap((q) =>
      q.params.map((p) => (Array.isArray(p) ? p.join(" | ") : String(p)))
    );
    expect(
      allParamsText.some((t) =>
        t.includes("[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)")
      )
    ).toBe(true);
    expect(
      allParamsText.some((t) =>
        t.includes("xingyan 星颜社 vol 447 coser 星之迟迟 hoshilily")
      )
    ).toBe(true);
    expect(allParamsText.some((t) => t.includes("开裆丝袜 ol vol 10012"))).toBe(
      true
    );
    expect(allParamsText.some((t) => t.includes("纯欲风写真 4 k"))).toBe(true);
    expect(allParamsText.some((t) => t.includes("final gallery"))).toBe(true);
    expect(
      galleryUpserts.some((q) =>
        (q.params[4] as Array<string | null>).includes("Cosplay ")
      )
    ).toBe(false);
    expect(allParamsText.some((t) => t.includes("No Cover Placeholder"))).toBe(
      false
    );

    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        total: 10,
        denseCount: 6,
        startOffset: 4,
        maxSyncedId: 2005,
        headMaxId: 2009,
        checkpoint: null,
      })
    );
  });

  it("performs incremental sync using sync_state cursor, keeps denseBoundaryId anchored, and skips unchanged large hole prefixes", async () => {
    const dataset: GalleryListItem[] = [
      ...Array.from({ length: 800 }, (_, idx) =>
        makeGallery(1000 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(201),
      ...Array.from({ length: 200 }, (_, idx) => makeGallery(200 - idx)),
    ];

    const fetchedOffsets: number[] = [];
    const { db, queries, cursorStore } = createFakeDb({
      total: 1000,
      denseCount: 200,
      startOffset: 800,
      maxSyncedId: 550, // isolated pre-dense hit must not short-circuit denseBoundaryId=200
      denseBoundaryId: 200,
      headMaxId: 1000,
    });

    const fetchJson = createDatasetFetcher(
      () => dataset,
      (offset) => fetchedOffsets.push(offset)
    );

    const result = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 100,
      minDelayMs: 0,
      fetchJson,
    });

    expect(result.stoppedEarly).toBe(false);
    expect(result.startOffset).toBe(800);
    expect(fetchJson.mock.calls.length).toBeLessThanOrEqual(12);
    expect(
      fetchJson.mock.calls.some(([p]) => String(p).includes("offset=0&limit=100"))
    ).toBe(false);
    expect(fetchedOffsets).not.toContain(901);

    const upsertedIds = queries
      .filter((q) => /INSERT\s+INTO\s+galleries/i.test(q.sql))
      .flatMap((q) => (q.params[0] as number[]) ?? []);
    expect(upsertedIds).toContain(201);

    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        denseBoundaryId: 201,
        maxSyncedId: 550,
      })
    );
  });

  it("scans new incremental head galleries without moving denseBoundaryId and resumes head checkpoint cleanly", async () => {
    const dataset: GalleryListItem[] = [
      makeGallery(108),
      makeGallery(107),
      makeGallery(106),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(105 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 4 }, (_, idx) => makeGallery(101 - idx)),
    ];

    const { db, queries, cursorStore } = createFakeDb({
      total: 8,
      denseCount: 4,
      startOffset: 4,
      maxSyncedId: 101,
      denseBoundaryId: 101,
      headMaxId: 105,
    });

    let clock = 0;
    const run1 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      maxDurationMs: 25,
      now: () => {
        clock += 10;
        return clock;
      },
      fetchJson: createDatasetFetcher(() => dataset),
    });

    expect(run1.stoppedEarly).toBe(true);
    expect(run1.stoppedReason).toBe("time_budget");
    const savedRun1 = cursorStore.get("galleries_cursor") as {
      headMaxId?: number;
      denseBoundaryId?: number;
      checkpoint?: { phase?: string };
    };
    expect(savedRun1.headMaxId).toBe(105);
    expect(savedRun1.checkpoint?.phase).toBe("head");

    const run2 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: createDatasetFetcher(() => dataset),
    });

    expect(run2.stoppedEarly).toBe(false);
    const upsertedIds = queries
      .filter((q) => /INSERT\s+INTO\s+galleries/i.test(q.sql))
      .flatMap((q) => (q.params[0] as number[]) ?? []);
    expect(upsertedIds).toEqual(expect.arrayContaining([108, 107, 106]));
    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        headMaxId: 108,
        denseBoundaryId: 101,
        checkpoint: null,
      })
    );
  });

  it("stops gracefully on upstream 429 before scan without overwriting existing sync_state cursor", async () => {
    const initialCursor = {
      total: 10,
      denseCount: 6,
      startOffset: 4,
      maxSyncedId: 2005,
    };
    const { db, cursorStore } = createFakeDb(initialCursor);

    const result = await syncGalleries(db, {
      mode: "incremental",
      minDelayMs: 0,
      fetchJson: vi.fn(async () => {
        throw new Error("RATE_LIMIT");
      }),
    });

    expect(result.stoppedEarly).toBe(true);
    expect(result.stoppedReason).toBe("rate_limit");
    expect(result.upsertedCount).toBe(0);
    expect(cursorStore.get("galleries_cursor")).toEqual(initialCursor);
  });

  it("persists mid-run checkpoints on 429/TimeoutError and adapts on resume to head prepends, zero-delta churn, and deletions", async () => {
    const dataset: GalleryListItem[] = Array.from({ length: 10 }, (_, idx) =>
      makeGallery(2009 - idx)
    );
    const { db, queries, cursorStore } = createFakeDb();

    // Run 1 pauses on 429 at offset 4 during forward scan (after upserting 2009..2006)
    let seenLocateZero = false;
    const run1 = await syncGalleries(db, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0 && limit === 2) seenLocateZero = true;
        if (seenLocateZero && offset === 4 && limit === 2) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(run1.stoppedEarly).toBe(true);
    expect(run1.stoppedReason).toBe("rate_limit");
    expect(run1.upsertedCount).toBe(4);
    expect(
      (cursorStore.get("galleries_cursor") as Record<string, unknown>).checkpoint
    ).toEqual(
      expect.objectContaining({ nextOffset: 4, stoppedReason: "rate_limit" })
    );

    // During pause: prepend +2 at head (2011, 2010) and delete -2 at tail (2001, 2000) -> resumeDelta === 0
    dataset.unshift(makeGallery(2011), makeGallery(2010));
    dataset.splice(-2, 2);

    // Run 2 resumes, hits TimeoutError at offset 6 after head scan + offset 4, then Run 3 finishes cleanly
    let timeoutHit = false;
    const run2 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!timeoutHit && offset === 6 && limit === 2) {
          timeoutHit = true;
          throw new DOMException("Timed out", "TimeoutError");
        }
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(run2.stoppedEarly).toBe(true);
    expect(run2.stoppedReason).toBe("timeout");

    const run3 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: createDatasetFetcher(() => dataset),
    });
    expect(run3.stoppedEarly).toBe(false);

    const upsertedIds = new Set(
      queries
        .filter((q) => /INSERT\s+INTO\s+galleries/i.test(q.sql))
        .flatMap((q) => (q.params[0] as number[]) ?? [])
    );
    for (const id of [2011, 2010, 2009, 2008, 2007, 2006, 2005, 2004, 2003, 2002]) {
      expect(upsertedIds.has(id)).toBe(true);
    }
    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        headMaxId: 2011,
        checkpoint: null,
      })
    );
  });

  it("persists periodic checkpoints during long full syncs and exits cleanly when upstream shrinks to 0", async () => {
    const dataset: GalleryListItem[] = Array.from({ length: 10 }, (_, idx) =>
      makeGallery(2009 - idx)
    );
    const { db, queries, cursorStore } = createFakeDb();

    const fullResult = await syncGalleries(db, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      checkpointEveryPages: 2,
      fetchJson: createDatasetFetcher(() => dataset),
    });

    expect(fullResult.stoppedEarly).toBe(false);
    const checkpointWrites = queries.filter(
      (q) =>
        /INSERT\s+INTO\s+sync_state/i.test(q.sql) &&
        typeof q.params[1] === "string" &&
        /"checkpoint":\{/.test(q.params[1])
    );
    expect(checkpointWrites.length).toBeGreaterThanOrEqual(2);
    expect(
      (cursorStore.get("galleries_cursor") as Record<string, unknown>).checkpoint
    ).toBeNull();

    const { db: shrinkDb } = createFakeDb();
    let probeCalls = 0;
    const shrinkResult = await syncGalleries(shrinkDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        probeCalls += 1;
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (probeCalls === 1) {
          return {
            items: [makeGallery(999, { uploaded_images: 0, cover: null })],
            total: 10,
            offset: 0,
            limit: 1,
          };
        }
        return {
          items: [],
          total: 0,
          offset,
          limit: 2,
        };
      }),
    });

    expect(shrinkResult.stoppedEarly).toBe(false);
    expect(probeCalls).toBeLessThan(10);
  });

  it("rethrows non-recoverable errors such as invalid upstream payload", async () => {
    const { db } = createFakeDb();
    await expect(
      syncGalleries(db, {
        minDelayMs: 0,
        fetchJson: vi.fn(async () => ({ bad: true })),
      })
    ).rejects.toThrow("INVALID_UPSTREAM_GALLERY_PAGE");
  });

  it("covers mixed dense-tail boundaries, non-contiguous pre-tail galleries across >4 empty windows, and head prepends during full scan", async () => {
    // 1. Mixed window + non-contiguous split baseline ([50..99] pre-tail separated by >4 empty windows from [10..49])
    const splitDataset: GalleryListItem[] = Array.from({ length: 100 }, (_, idx) => {
      const id = 100 - idx;
      if ((idx >= 15 && idx <= 24) || idx >= 80) {
        return makeGallery(id);
      }
      return makeGallery(id, { uploaded_images: 0, cover: null });
    });

    let prepended = false;
    const { db, queries } = createFakeDb();
    const res = await syncGalleries(db, {
      mode: "full",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!prepended && offset === 84 && limit === 4) {
          prepended = true;
          splitDataset.unshift(makeGallery(101));
        }
        return {
          items: splitDataset.slice(offset, offset + limit),
          total: splitDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(res.stoppedEarly).toBe(false);
    const syncedIds = new Set(
      queries
        .filter((q) => /INSERT\s+INTO\s+galleries/i.test(q.sql))
        .flatMap((q) => (q.params[0] as number[]) ?? [])
    );
    expect(syncedIds.has(101)).toBe(true); // prepended during full scan
    expect(syncedIds.has(85)).toBe(true); // isolated segment before >4 empty windows
    expect(syncedIds.size).toBe(31); // 1 prepended + 10 pre-tail + 20 dense tail
  });

  it("delists probed and scanned non-displayable rows (including offset 0) without inserting placeholders", async () => {
    const dataset: GalleryListItem[] = [
      makeGallery(10, { uploaded_images: 0, cover: null }),
      makeGallery(9, { uploaded_images: 0, cover: null }),
      makeGallery(8),
      makeGallery(7),
      makeGallery(6, { uploaded_images: 0, cover: null }),
      makeGallery(5),
      makeGallery(4),
    ];

    const { db, queries } = createFakeDb();
    await syncGalleries(db, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: createDatasetFetcher(() => dataset),
    });

    const delistUpdates = queries.filter(
      (q) =>
        /UPDATE\s+galleries\s+AS\s+g/i.test(q.sql) &&
        /SET\s+uploaded_images\s*=\s*t\.uploaded_images/i.test(q.sql)
    );
    const delistedIds = delistUpdates.flatMap(
      (q) => (q.params[0] as number[]) ?? []
    );
    expect(delistedIds).toContain(10);
    expect(delistedIds).toContain(6);
    expect(delistUpdates[0]?.sql).toMatch(/t\.updated_at\s*>\s*g\.updated_at/i);

    const insertedIds = queries
      .filter((q) => /INSERT\s+INTO\s+galleries/i.test(q.sql))
      .flatMap((q) => (q.params[0] as number[]) ?? []);
    expect(insertedIds).not.toContain(10);
    expect(insertedIds).not.toContain(6);
  });

  it("pauses on incomplete empty page before total with checkpoint saved and resumes cleanly", async () => {
    const dataset: GalleryListItem[] = Array.from({ length: 8 }, (_, idx) =>
      makeGallery(8 - idx)
    );
    const { db, cursorStore } = createFakeDb();
    let emptyInjected = false;

    const run1 = await syncGalleries(db, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!emptyInjected && offset === 2 && limit === 2) {
          emptyInjected = true;
          return { items: [], total: 8, offset: 2, limit: 2 };
        }
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(run1.stoppedEarly).toBe(true);
    expect(run1.stoppedReason).toBe("incomplete");
    expect(run1.nextOffset).toBe(2);
    const saved = cursorStore.get("galleries_cursor") as Record<string, unknown>;
    expect(saved.lastFullSyncAt).toBeUndefined();
    expect(saved.checkpoint).toEqual(
      expect.objectContaining({ nextOffset: 2, stoppedReason: "incomplete" })
    );

    const run2 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: createDatasetFetcher(() => dataset),
    });
    expect(run2.stoppedEarly).toBe(false);
    expect(run2.upsertedCount).toBe(6);
  });

  it("emits updated_at monotonicity, enriched_at reset, and IS DISTINCT FROM no-op guards in upsertGalleryBatch", async () => {
    const dataset = [makeGallery(2), makeGallery(1)];
    const { db, queries } = createFakeDb();

    await syncGalleries(db, {
      mode: "full",
      batchSize: 10,
      minDelayMs: 0,
      fetchJson: createDatasetFetcher(() => dataset),
    });

    const upsertSql = queries.find((q) =>
      /INSERT\s+INTO\s+galleries/i.test(q.sql)
    )?.sql;
    expect(upsertSql).toBeDefined();
    expect(upsertSql).toMatch(
      /WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+EXCLUDED\.title/i
    );
    expect(upsertSql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+galleries\.updated_at\s+IS\s+NOT\s+NULL\s+AND\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at\s+THEN\s+NULL\s+ELSE\s+galleries\.enriched_at\s+END/i
    );
    expect(upsertSql).toMatch(
      /WHERE\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at[\s\S]*IS\s+DISTINCT\s+FROM/i
    );
    // Incremental/full sync must never overwrite or clear hidden_at
    expect(upsertSql).not.toMatch(/\bhidden_at\b/i);
  });
});
