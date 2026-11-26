import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { GalleryListItem } from "@/lib/types";
import { normalizeSearchTitle } from "@/lib/search-normalize";
import { syncGalleries } from "@/lib/search-sync";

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

describe("syncGalleries", () => {
  it("performs baseline dense-tail sync, filters to Displayable Galleries, normalizes search_title, enforces >=3500ms delay, and saves cursor", async () => {
    // Upstream list is ordered id DESC:
    // index 0..3: sparse/un-uploaded head (ids 2009..2006)
    // index 4..9: dense tail (ids 2005..2000), with one non-displayable hole at id 2002 (no cover)
    const dataset: GalleryListItem[] = [
      makeGallery(2009, { uploaded_images: 0, cover: null }),
      makeGallery(2008, { uploaded_images: 0, cover: null }),
      makeGallery(2007, { uploaded_images: 0, cover: null }),
      makeGallery(2006, { uploaded_images: 0, cover: null }),
      makeGallery(2005, {
        title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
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

    const fetchJson = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return {
        items: dataset.slice(offset, offset + limit),
        total: dataset.length,
        offset,
        limit,
      };
    });

    let currentTime = 10_000;
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
      currentTime += ms;
    });
    const now = () => currentTime;

    const { db, queries, cursorStore } = createFakeDb();

    const result = await syncGalleries(db, {
      mode: "full",
      batchSize: 3,
      fetchJson,
      sleep,
      now,
    });

    expect(result.mode).toBe("full");
    expect(result.total).toBe(10);
    expect(result.startOffset).toBe(4);
    expect(result.upsertedCount).toBe(4);
    expect(result.skippedCount).toBe(2);
    expect(result.maxSyncedId).toBe(2005);

    // Every wait between upstream calls must be >= 3500ms when elapsed is 0
    expect(sleepCalls.length).toBeGreaterThanOrEqual(1);
    for (const ms of sleepCalls) {
      expect(ms).toBeGreaterThanOrEqual(3500);
    }

    // Never truncate or delete galleries
    const destructive = queries.filter((q) =>
      /\b(TRUNCATE|DELETE)\b/i.test(q.sql)
    );
    expect(destructive).toHaveLength(0);

    // Check upserted payloads (idempotent ON CONFLICT (id) DO UPDATE)
    const galleryUpserts = queries.filter((q) =>
      /INSERT\s+INTO\s+galleries/i.test(q.sql)
    );
    expect(galleryUpserts.length).toBeGreaterThanOrEqual(1);
    for (const q of galleryUpserts) {
      expect(q.sql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i);
    }

    // Verify exact normalized search_title and untouched display title in params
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
    expect(
      allParamsText.some((t) => t.includes("开裆丝袜 ol vol 10012"))
    ).toBe(true);
    expect(allParamsText.some((t) => t.includes("纯欲风写真 4 k"))).toBe(true);
    expect(allParamsText.some((t) => t.includes("final gallery"))).toBe(true);
    expect(
      allParamsText.some((t) => t.includes("No Cover Placeholder"))
    ).toBe(false);

    // Cursor persisted in sync_state
    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        total: 10,
        denseCount: 6,
        startOffset: 4,
        maxSyncedId: 2005,
      })
    );
  });

  it("performs incremental sync using id DESC and sync_state cursor without scanning older tail pages", async () => {
    // Previously synced up to maxSyncedId=2005 (total 10, denseCount 6).
    // Now 2010 (placeholder) was created, and 2007, 2006 finished uploading at the dense-tail boundary.
    const dataset: GalleryListItem[] = [
      makeGallery(2010, { uploaded_images: 0, cover: null }),
      makeGallery(2009, { uploaded_images: 0, cover: null }),
      makeGallery(2008, { uploaded_images: 0, cover: null }),
      makeGallery(2007),
      makeGallery(2006),
      makeGallery(2005),
      makeGallery(2004),
      makeGallery(2003),
      makeGallery(2002),
      makeGallery(2001),
      makeGallery(2000),
    ];

    const fetchedOffsets: number[] = [];
    const fetchJson = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      fetchedOffsets.push(offset);
      return {
        items: dataset.slice(offset, offset + limit),
        total: dataset.length,
        offset,
        limit,
      };
    });

    const { db, queries, cursorStore } = createFakeDb({
      total: 10,
      denseCount: 6,
      startOffset: 4,
      maxSyncedId: 2005,
    });

    const result = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson,
    });

    expect(result.mode).toBe("incremental");
    expect(result.startOffset).toBe(3);
    expect(result.maxSyncedId).toBe(2007);
    // Upserted 2007, 2006 (page 1 at offset 3) and 2005, 2004 (page 2 at offset 5), then stopped before offsets 7 and 9
    expect(result.upsertedCount).toBe(4);
    expect(fetchedOffsets).not.toContain(7);
    expect(fetchedOffsets).not.toContain(9);
    expect(queries.some((q) => /\b(TRUNCATE|DELETE)\b/i.test(q.sql))).toBe(
      false
    );
    expect(cursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        total: 11,
        denseCount: 8,
        startOffset: 3,
        maxSyncedId: 2007,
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

    const fetchJson = vi.fn(async () => {
      throw new Error("RATE_LIMIT");
    });

    const result = await syncGalleries(db, {
      mode: "incremental",
      minDelayMs: 0,
      fetchJson,
    });

    expect(result.stoppedEarly).toBe(true);
    expect(result.stoppedReason).toBe("rate_limit");
    expect(result.upsertedCount).toBe(0);
    expect(cursorStore.get("galleries_cursor")).toEqual(initialCursor);
  });

  it("persists mid-run checkpoint on 429/403/timeout/network failure and resumes cleanly on subsequent run", async () => {
    const dataset: GalleryListItem[] = [
      makeGallery(2009, { uploaded_images: 0, cover: null }),
      makeGallery(2008, { uploaded_images: 0, cover: null }),
      makeGallery(2007, { uploaded_images: 0, cover: null }),
      makeGallery(2006, { uploaded_images: 0, cover: null }),
      makeGallery(2005),
      makeGallery(2004),
      makeGallery(2003),
      makeGallery(2002),
      makeGallery(2001),
      makeGallery(2000),
    ];

    const { db, cursorStore } = createFakeDb();
    const run1Offsets: number[] = [];

    // Run 1: baseline full sync succeeds on first page (offset=4: 2005, 2004) then hits 429 on offset=6
    const run1 = await syncGalleries(db, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        run1Offsets.push(offset);
        if (offset === 6 && limit === 2) {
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
    expect(run1.upsertedCount).toBe(2);

    const savedAfterRun1 = cursorStore.get("galleries_cursor") as Record<
      string,
      unknown
    >;
    expect(savedAfterRun1.maxSyncedId).toBeNull();
    expect(savedAfterRun1.checkpoint).toEqual(
      expect.objectContaining({
        mode: "full",
        nextOffset: 6,
        startOffset: 4,
        total: 10,
        upsertedCount: 2,
        maxSyncedId: 2005,
        previousMaxSyncedId: null,
        stoppedReason: "rate_limit",
      })
    );

    // Run 2 (even when called in default incremental mode) resumes from checkpoint
    // and adapts if 1 new placeholder gallery was added at offset 0 (total 10 -> 11, shift +1 -> offset 7)
    const grownDataset = [
      makeGallery(2010, { uploaded_images: 0, cover: null }),
      ...dataset,
    ];
    const run2Offsets: number[] = [];
    const run2 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        run2Offsets.push(offset);
        if (offset === 9 && limit === 2 && run2Offsets.filter((o) => o === 9).length === 1) {
          throw new DOMException("Timed out", "TimeoutError");
        }
        return {
          items: grownDataset.slice(offset, offset + limit),
          total: grownDataset.length,
          offset,
          limit,
        };
      }),
    });

    // Stopped again on TimeoutError at offset=9 after upserting offset=7 (2003, 2002)
    expect(run2.stoppedEarly).toBe(true);
    expect(run2.stoppedReason).toBe("timeout");
    expect(run2.upsertedCount).toBe(2);
    expect(run2Offsets).toEqual([0, 7, 9]);

    // Run 3 finishes remaining page (offset=9: 2001, 2000) and clears checkpoint
    const run3Offsets: number[] = [];
    const run3 = await syncGalleries(db, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        run3Offsets.push(offset);
        return {
          items: grownDataset.slice(offset, offset + limit),
          total: grownDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(run3.stoppedEarly).toBe(false);
    expect(run3.stoppedReason).toBeNull();
    expect(run3.upsertedCount).toBe(2);
    expect(run3.maxSyncedId).toBe(2005);
    expect(run3Offsets).toEqual([0, 9]);

    const finalCursor = cursorStore.get("galleries_cursor") as Record<
      string,
      unknown
    >;
    expect(finalCursor.checkpoint).toBeNull();
    expect(finalCursor.maxSyncedId).toBe(2005);
    expect(finalCursor.lastFullSyncAt).toBeTypeOf("string");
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

  it("persists periodic mid-run checkpoints during long full syncs and exits cleanly if upstream total shrinks", async () => {
    const dataset: GalleryListItem[] = Array.from({ length: 10 }, (_, idx) =>
      makeGallery(2009 - idx)
    );
    const { db, cursorStore } = createFakeDb();
    let checkpointWrites = 0;

    const origQuery = db.query.bind(db);
    const wrappedDb: DbClient = {
      query: async (sql: string, params?: unknown[]) => {
        if (
          /INSERT\s+INTO\s+sync_state/i.test(sql) &&
          typeof params?.[1] === "string" &&
          /"checkpoint":\{/.test(params[1])
        ) {
          checkpointWrites += 1;
        }
        return origQuery(sql, params);
      },
    };

    const fullResult = await syncGalleries(wrappedDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      checkpointEveryPages: 2,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(fullResult.stoppedEarly).toBe(false);
    expect(checkpointWrites).toBeGreaterThanOrEqual(2);
    expect(
      (cursorStore.get("galleries_cursor") as Record<string, unknown>).checkpoint
    ).toBeNull();

    // Shrinking upstream total during dense-tail binary probe must never infinite-loop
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

  it("locates earliest displayable gallery across mixed windows, survives head prepends, marks non-displayable rows without inserting placeholders, and strips full-width count markers", async () => {
    expect(normalizeSearchTitle("示例（７０Ｐ）")).toBe("示例");

    // 1. Mixed window [hole, 5] must still rewind and sync earlier displayable [8, 7]
    const mixedDataset: GalleryListItem[] = [
      makeGallery(10, { uploaded_images: 0, cover: null }), // idx 0 (tail hole)
      makeGallery(9, { uploaded_images: 0, cover: null }), // idx 1 (tail hole)
      makeGallery(8), // idx 2 (earliest displayable)
      makeGallery(7), // idx 3
      makeGallery(6, { uploaded_images: 0, cover: null }), // idx 4 (interior hole)
      makeGallery(5), // idx 5
      makeGallery(4), // idx 6
      makeGallery(3), // idx 7
      makeGallery(2), // idx 8
      makeGallery(1), // idx 9
    ];

    const { db: mixedDb, queries: mixedQueries } = createFakeDb();
    const mixedResult = await syncGalleries(mixedDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: mixedDataset.slice(offset, offset + limit),
          total: mixedDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(mixedResult.startOffset).toBe(2);
    expect(mixedResult.upsertedCount).toBe(7);
    expect(mixedResult.skippedCount).toBe(1); // hole 6 during dense scan
    expect(mixedResult.maxSyncedId).toBe(8);
    expect(
      mixedQueries.some(
        (q) =>
          /UPDATE\s+galleries/i.test(q.sql) &&
          /SET\s+uploaded_images\s*=/i.test(q.sql) &&
          Array.isArray(q.params[0]) &&
          (q.params[0] as number[]).includes(6)
      )
    ).toBe(true);
    expect(
      mixedQueries.some(
        (q) =>
          /INSERT\s+INTO\s+galleries/i.test(q.sql) &&
          Array.isArray(q.params[0]) &&
          (q.params[0] as number[]).includes(6)
      )
    ).toBe(false);

    // 2. Upstream prepend during scan expands total so ID 1 is still reached and deduplicated
    const shiftDataset: GalleryListItem[] = [
      makeGallery(4),
      makeGallery(3),
      makeGallery(2),
      makeGallery(1),
    ];
    let prepended = false;
    const syncedShiftIds: number[] = [];
    const shiftDb: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          syncedShiftIds.push(...((params[0] as number[]) ?? []));
        }
        return [];
      },
    };
    const shiftResult = await syncGalleries(shiftDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!prepended && offset === 2) {
          prepended = true;
          // Simulate upstream prepend of ID 5 after page 0 (offset=0) was fetched
          shiftDataset.unshift(makeGallery(5));
        }
        return {
          items: shiftDataset.slice(offset, offset + limit),
          total: shiftDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(shiftResult.stoppedEarly).toBe(false);
    expect(syncedShiftIds).toEqual([4, 3, 2, 1, 5]);

    // 3. Full baseline verifies excluded windows before interior all-hole gaps ([6, 5])
    const interiorHoleDataset: GalleryListItem[] = [
      makeGallery(10, { uploaded_images: 0, cover: null }),
      makeGallery(9, { uploaded_images: 0, cover: null }),
      makeGallery(8),
      makeGallery(7),
      makeGallery(6, { uploaded_images: 0, cover: null }),
      makeGallery(5, { uploaded_images: 0, cover: null }),
      makeGallery(4),
      makeGallery(3),
      makeGallery(2),
      makeGallery(1),
    ];
    const interiorSyncedIds: number[] = [];
    const interiorDb: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          interiorSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        return [];
      },
    };
    const interiorResult = await syncGalleries(interiorDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: interiorHoleDataset.slice(offset, offset + limit),
          total: interiorHoleDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(interiorResult.startOffset).toBe(2);
    expect(interiorSyncedIds).toEqual([8, 7, 4, 3, 2, 1]);

    // 4. Checkpoint resume compensates when upstream deletions occurred during pause
    const deletionResumeDataset: GalleryListItem[] = [
      makeGallery(6),
      makeGallery(5),
      makeGallery(4),
      makeGallery(3),
      makeGallery(2),
      makeGallery(1),
    ];
    const { db: resumeDelDb, cursorStore: resumeDelCursor } = createFakeDb();
    let seenZeroPageCount = 0;
    const firstPass = await syncGalleries(resumeDelDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0 && limit === 2) {
          seenZeroPageCount += 1;
        }
        if (seenZeroPageCount >= 2 && offset === 2 && limit === 2) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: deletionResumeDataset.slice(offset, offset + limit),
          total: deletionResumeDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(firstPass.stoppedEarly).toBe(true);
    expect(firstPass.upsertedCount).toBe(2);

    // Delete ID 6 during pause -> [5, 4, 3, 2, 1]; ID 4 moves from offset 2 to offset 1
    const shrunkAfterPause = deletionResumeDataset.slice(1);
    const secondPass = await syncGalleries(resumeDelDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: shrunkAfterPause.slice(offset, offset + limit),
          total: shrunkAfterPause.length,
          offset,
          limit,
        };
      }),
    });

    expect(secondPass.stoppedEarly).toBe(false);
    expect(secondPass.upsertedCount).toBe(4);
    expect(
      (resumeDelCursor.get("galleries_cursor") as Record<string, unknown>)
        .checkpoint
    ).toBeNull();

    // 5. Trims categories, reconciles deleted rows inside full scan range without touching orphans outside,
    // and keeps denseBoundaryId distinct from isolated pre-dense hits (1000-item scenario).
    const bigDataset: GalleryListItem[] = Array.from({ length: 1000 }, (_, idx) => {
      const id = 1000 - idx;
      if (idx === 450) {
        return makeGallery(id, { category: "Cosplay " }); // isolated hit id=550
      }
      if (idx >= 600) {
        return makeGallery(id, { category: "XiuRen" }); // dense tail id=400..1
      }
      return makeGallery(id, { uploaded_images: 0, cover: null });
    });

    const { db: bigDb, queries: bigQueries, cursorStore: bigCursor } =
      createFakeDb();
    const bigFull = await syncGalleries(bigDb, {
      mode: "full",
      batchSize: 100,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: bigDataset.slice(offset, offset + limit),
          total: bigDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(bigFull.stoppedEarly).toBe(false);
    expect(bigFull.maxSyncedId).toBe(550);
    // Category whitespace trimmed on ingest
    expect(
      bigQueries.some(
        (q) =>
          /INSERT\s+INTO\s+galleries/i.test(q.sql) &&
          Array.isArray(q.params[4]) &&
          (q.params[4] as Array<string | null>).includes("Cosplay") &&
          !(q.params[4] as Array<string | null>).includes("Cosplay ")
      )
    ).toBe(true);
    // Deleted-gallery reconciliation scoped strictly to [minScannedId..maxScannedId]
    expect(
      bigQueries.some(
        (q) =>
          /UPDATE\s+galleries\s+AS\s+g/i.test(q.sql) &&
          /g\.id\s+BETWEEN\s+\$1\s+AND\s+\$2/i.test(q.sql) &&
          /status\s*=\s*'deleted'/i.test(q.sql)
      )
    ).toBe(true);
    expect(bigCursor.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        maxSyncedId: 550,
        denseBoundaryId: 400,
        startOffset: 600,
        denseCount: 400,
      })
    );

    // Offset 599 (id=401) now finishes uploading; incremental sync must NOT stop at isolated 550!
    bigDataset[599] = makeGallery(401, { category: "XiuRen" });
    const bigIncSyncedIds: number[] = [];
    const origBigQuery = bigDb.query.bind(bigDb);
    const trackingDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          bigIncSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        return origBigQuery(sql, params);
      },
    };
    const bigInc = await syncGalleries(trackingDb, {
      mode: "incremental",
      batchSize: 100,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: bigDataset.slice(offset, offset + limit),
          total: bigDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(bigInc.stoppedEarly).toBe(false);
    expect(bigIncSyncedIds).toContain(401);

    // 6. Mid-scan incomplete empty page preserves checkpoint instead of advancing completion cursor
    const incompleteDataset: GalleryListItem[] = Array.from(
      { length: 8 },
      (_, idx) => makeGallery(8 - idx)
    );
    const { db: incDb, cursorStore: incCursor } = createFakeDb();
    let emptyInjected = false;
    const incompleteRun = await syncGalleries(incDb, {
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
          items: incompleteDataset.slice(offset, offset + limit),
          total: 8,
          offset,
          limit,
        };
      }),
    });
    expect(incompleteRun.stoppedEarly).toBe(true);
    expect(incompleteRun.stoppedReason).toBe("incomplete");
    expect(incompleteRun.nextOffset).toBe(2);
    const incSaved = incCursor.get("galleries_cursor") as Record<string, unknown>;
    expect(incSaved.lastFullSyncAt).toBeUndefined();
    expect(incSaved.checkpoint).toEqual(
      expect.objectContaining({ nextOffset: 2, stoppedReason: "incomplete" })
    );

    // Resume succeeds on remaining 6 items
    const recoveredRun = await syncGalleries(incDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: incompleteDataset.slice(offset, offset + limit),
          total: 8,
          offset,
          limit,
        };
      }),
    });
    expect(recoveredRun.stoppedEarly).toBe(false);
    expect(recoveredRun.upsertedCount).toBe(6);

    // 7. Probed galleries that became non-displayable (8, 7) are delisted via markNonDisplayableExisting
    const delistDataset: GalleryListItem[] = [
      makeGallery(8, { uploaded_images: 0, cover: null }),
      makeGallery(7, { uploaded_images: 0, cover: null }),
      makeGallery(6),
      makeGallery(5),
      makeGallery(4),
      makeGallery(3),
      makeGallery(2),
      makeGallery(1),
    ];
    const { db: delistDb, queries: delistQueries } = createFakeDb();
    await syncGalleries(delistDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: delistDataset.slice(offset, offset + limit),
          total: delistDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(
      delistQueries.some(
        (q) =>
          /UPDATE\s+galleries\s+AS\s+g/i.test(q.sql) &&
          /updated_at\s*=\s*COALESCE\(t\.updated_at,\s*g\.updated_at\)/i.test(
            q.sql
          ) &&
          /\(t\.updated_at\s+IS\s+NULL\s+OR\s+g\.updated_at\s+IS\s+NULL\s+OR\s+t\.updated_at\s*>=\s*g\.updated_at\)/i.test(
            q.sql
          ) &&
          Array.isArray(q.params[0]) &&
          (q.params[0] as number[]).includes(8) &&
          (q.params[0] as number[]).includes(7)
      )
    ).toBe(true);

    // 8. Non-contiguous full baseline with >4 consecutive empty windows ([400..449] + 10 empty windows + [550..999])
    const splitDataset: GalleryListItem[] = Array.from({ length: 1000 }, (_, idx) => {
      const id = 1000 - idx;
      if ((idx >= 400 && idx <= 449) || idx >= 550) {
        return makeGallery(id);
      }
      return makeGallery(id, { uploaded_images: 0, cover: null });
    });
    const splitSyncedIds: number[] = [];
    const splitDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          splitSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        return [];
      },
    };
    const splitRes = await syncGalleries(splitDb, {
      mode: "full",
      batchSize: 10,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: splitDataset.slice(offset, offset + limit),
          total: splitDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(splitRes.stoppedEarly).toBe(false);
    expect(splitSyncedIds).toHaveLength(500);

    // 9. Checkpoint resume preserves denseBoundaryId / startOffset / denseCount and reconciles deleted galleries
    const allDense20: GalleryListItem[] = Array.from({ length: 20 }, (_, i) =>
      makeGallery(20 - i)
    );
    const { db: resBoundaryDb, queries: resBoundaryQueries, cursorStore: resBoundaryCursor } =
      createFakeDb();
    let seenP0 = false;
    await syncGalleries(resBoundaryDb, {
      mode: "full",
      batchSize: 10,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0 && limit === 10) seenP0 = true;
        if (seenP0 && offset === 10 && limit === 10) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: allDense20.slice(offset, offset + limit),
          total: 20,
          offset,
          limit,
        };
      }),
    });
    await syncGalleries(resBoundaryDb, {
      mode: "incremental",
      batchSize: 10,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: allDense20.slice(offset, offset + limit),
          total: 20,
          offset,
          limit,
        };
      }),
    });
    expect(resBoundaryCursor.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        startOffset: 0,
        denseCount: 20,
        denseBoundaryId: 20,
      })
    );
    expect(
      resBoundaryQueries.some(
        (q) =>
          /UPDATE\s+galleries\s+AS\s+g/i.test(q.sql) &&
          /status\s*=\s*'deleted'/i.test(q.sql)
      )
    ).toBe(true);

    // 10. Isolated displayable head.items[0], periodic prefix checkpoints, prefix overlap preservation,
    // and updated_at version guard on upsertGalleryBatch
    const headIsoDataset: GalleryListItem[] = [
      makeGallery(20), // isolated displayable at offset 0!
      ...Array.from({ length: 14 }, (_, idx) =>
        makeGallery(19 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 5 }, (_, idx) => makeGallery(5 - idx)),
    ];
    let headPrepended = false;
    const headSyncedIds: number[] = [];
    const prefixCheckpoints: unknown[] = [];
    const { db: headBaseDb } = createFakeDb();
    const origHeadQuery = headBaseDb.query.bind(headBaseDb);
    let headUpsertSql = "";
    const headDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          headUpsertSql = sql;
          headSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        if (/INSERT\s+INTO\s+sync_state/i.test(sql) && typeof params[1] === "string") {
          const parsed = JSON.parse(params[1]);
          if (parsed.checkpoint?.pendingPrefixRanges?.length > 0) {
            prefixCheckpoints.push(parsed.checkpoint.pendingPrefixRanges);
          }
        }
        return origHeadQuery(sql, params);
      },
    };

    let sawPrefixPage0 = false;
    const headRes = await syncGalleries(headDb, {
      mode: "full",
      batchSize: 2,
      checkpointEveryPages: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 0 && limit === 2) sawPrefixPage0 = true;
        if (!headPrepended && sawPrefixPage0 && offset === 2 && limit === 2) {
          headPrepended = true;
          headIsoDataset.unshift(makeGallery(21));
        }
        return {
          items: headIsoDataset.slice(offset, offset + limit),
          total: headIsoDataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(headRes.stoppedEarly).toBe(false);
    expect(headSyncedIds).toContain(20); // head.items[0] WAS synced!
    expect(prefixCheckpoints.length).toBeGreaterThanOrEqual(2); // periodic checkpoints persisted during prefix verification
    expect(headUpsertSql).toMatch(
      /WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+EXCLUDED\.title/i
    );

    // 11. Prefix loop handles pDelta > 0, inter-page gaps (900 -> 898 missing 899), and maxDurationMs time_budget pause/resume
    // Dataset: [1000..997] (4 dense-prefix holes), [996..995] (2 displayable), [994..983] (12 holes so prefix range [0, 6) stays queued), [982..975] (dense tail)
    // Wait: make holes in [0, 6) actually displayable [10..5] followed by 10 holes [4..-5] and dense tail so prefix [0, 6) has [1000, 999, 998, 997, 996, 995] (with 998 missing -> 1000, 999, 997, ... wait, let's test prefix inter-page gap directly):
    const prefixDataset: GalleryListItem[] = [
      makeGallery(901),
      makeGallery(900),
      // 899 is deleted upstream between page 0 [901, 900] and page 1 [898, 897]
      makeGallery(898),
      makeGallery(897),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeGallery(896 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 6 }, (_, idx) => makeGallery(884 - idx)),
    ];
    let prefixPrependDone = false;
    let sawPrefixSecondChunk = false;
    const prefixSyncedIds: number[] = [];
    const deletedReconcileBounds: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: pBaseDb, cursorStore: pCursorStore } = createFakeDb();
    const origPQuery = pBaseDb.query.bind(pBaseDb);
    const pDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          prefixSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
          deletedReconcileBounds.push({
            min: Number(params[0]),
            max: Number(params[1]),
            seen: (params[2] as number[]) ?? [],
          });
        }
        return origPQuery(sql, params);
      },
    };

    const prefixFetch = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "2");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (offset === 0 && limit === 2) {
        sawPrefixSecondChunk = false;
      }
      if (!prefixPrependDone && offset === 2 && limit === 2 && prefixSyncedIds.includes(884)) {
        // Right before second prefix chunk [2, 4), prepend 902 at head so 897 shifts out past rEnd=4 -> 5!
        prefixPrependDone = true;
        prefixDataset.unshift(makeGallery(902));
      }
      if (offset === 2 && limit === 2 && prefixPrependDone) {
        sawPrefixSecondChunk = true;
      }
      return {
        items: prefixDataset.slice(offset, offset + limit),
        total: prefixDataset.length,
        offset,
        limit,
      };
    });

    let fakeClockMs = 0;
    const budgetRun1 = await syncGalleries(pDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      maxDurationMs: 50,
      now: () => {
        fakeClockMs += 10;
        return fakeClockMs;
      },
      fetchJson: prefixFetch,
    });
    expect(budgetRun1.stoppedEarly).toBe(true);
    expect(budgetRun1.stoppedReason).toBe("time_budget");
    expect(pCursorStore.get("galleries_cursor")).toEqual(
      expect.objectContaining({
        checkpoint: expect.objectContaining({ stoppedReason: "time_budget" }),
      })
    );

    const budgetRun2 = await syncGalleries(pDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: prefixFetch,
    });
    expect(budgetRun2.stoppedEarly).toBe(false);
    expect(sawPrefixSecondChunk).toBe(true);
    expect(prefixSyncedIds).toContain(897);
    expect(
      deletedReconcileBounds.some(
        (b) => b.min <= 898 && b.max >= 900 && !b.seen.includes(899)
      )
    ).toBe(true);

    // 12. P1: Dense-tail prepend shifts pendingPrefixRanges (47 -> 48 into checked [48..51]),
    // P2: upsertGalleryBatch clears enriched_at on newer updated_at, incremental reconciles deleted IDs,
    // and checkpoints only reconcile newly scanned segments (no O(N^2) cumulative resends).
    const driftDataset: GalleryListItem[] = Array.from({ length: 100 }, (_, idx) => {
      const id = 2000 - idx;
      if (idx === 47 || idx >= 80) {
        return makeGallery(id);
      }
      return makeGallery(id, { uploaded_images: 0, cover: null });
    });
    const driftSyncedIds: number[] = [];
    const driftUpsertSqls: string[] = [];
    let driftPrependDone = false;
    const { db: driftBaseDb } = createFakeDb();
    const origDriftQuery = driftBaseDb.query.bind(driftBaseDb);
    const driftDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          driftUpsertSqls.push(sql);
          driftSyncedIds.push(...((params[0] as number[]) ?? []));
        }
        return origDriftQuery(sql, params);
      },
    };

    const driftRes = await syncGalleries(driftDb, {
      mode: "full",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        // After the first dense-tail page (80..83) is scanned, prepend a displayable item at head
        // so the isolated gallery at offset 47 shifts to offset 48 (previously probed hole boundary).
        if (!driftPrependDone && offset === 84 && limit === 4) {
          driftPrependDone = true;
          driftDataset.unshift(makeGallery(2001));
        }
        return {
          items: driftDataset.slice(offset, offset + limit),
          total: driftDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(driftRes.stoppedEarly).toBe(false);
    expect(driftSyncedIds).toContain(2000 - 47); // isolated gallery at old offset 47 -> 48 MUST NOT be missed!
    expect(driftSyncedIds.length).toBeGreaterThanOrEqual(21);
    expect(
      driftUpsertSqls.some((sql) =>
        /enriched_at\s*=\s*CASE\s+WHEN\s+galleries\.updated_at\s+IS\s+NOT\s+NULL\s+AND\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at\s+THEN\s+NULL\s+ELSE\s+galleries\.enriched_at\s+END/i.test(
          sql
        )
      )
    ).toBe(true);

    // Segmented checkpoint reconciliation + incremental deletion reconciliation
    const segReconcileSeenSizes: number[] = [];
    const segDataset: GalleryListItem[] = Array.from({ length: 12 }, (_, idx) =>
      makeGallery(100 - idx)
    );
    const { db: segBaseDb } = createFakeDb({
      total: 10,
      denseCount: 10,
      startOffset: 0,
      maxSyncedId: 90,
      denseBoundaryId: 90,
    });
    const origSegQuery = segBaseDb.query.bind(segBaseDb);
    const segDeletedCalls: Array<{ min: number; max: number; seen: number[] }> = [];
    const segDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
          const seen = (params[2] as number[]) ?? [];
          segReconcileSeenSizes.push(seen.length);
          segDeletedCalls.push({ min: Number(params[0]), max: Number(params[1]), seen });
        }
        return origSegQuery(sql, params);
      },
    };
    await syncGalleries(segDb, {
      mode: "full",
      batchSize: 2,
      checkpointEveryPages: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: segDataset.slice(offset, offset + limit),
          total: segDataset.length,
          offset,
          limit,
        };
      }),
    });
    // Each checkpoint reconciles only its newly scanned 2-item segment (never cumulative 4, 6, 8, ...)
    expect(segReconcileSeenSizes.length).toBeGreaterThanOrEqual(3);
    for (const sz of segReconcileSeenSizes) {
      expect(sz).toBeLessThanOrEqual(2);
    }

    // Incremental mode also reconciles missing ID 99 when upstream returns [100, 98, 97, ...]
    segDeletedCalls.length = 0;
    const incDelDataset = [makeGallery(100), makeGallery(98), makeGallery(97), makeGallery(90)];
    await syncGalleries(segDb, {
      mode: "incremental",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: incDelDataset.slice(offset, offset + limit),
          total: incDelDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(
      segDeletedCalls.some(
        (c) => c.min <= 98 && c.max >= 100 && !c.seen.includes(99)
      )
    ).toBe(true);

    // 13. Full sync with 80 holes at head (including offset 0!) and dense last 20 items:
    // verifies head item #0 is delisted and every probed prefix window is reconciled (no stale un-delisted head items)
    const headHoleDataset: GalleryListItem[] = [
      ...Array.from({ length: 80 }, (_, idx) =>
        makeGallery(3100 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 20 }, (_, idx) => makeGallery(3020 - idx)),
    ];
    const delistedBatches: number[][] = [];
    let markNonDisplayableSql = "";
    const { db: hhBaseDb } = createFakeDb();
    const origHhQuery = hhBaseDb.query.bind(hhBaseDb);
    const hhDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (
          /UPDATE\s+galleries\s+AS\s+g[\s\S]*SET\s+uploaded_images\s*=\s*t\.uploaded_images/i.test(
            sql
          )
        ) {
          markNonDisplayableSql = sql;
          delistedBatches.push([...((params[0] as number[]) ?? [])]);
        }
        return origHhQuery(sql, params);
      },
    };
    await syncGalleries(hhDb, {
      mode: "full",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: headHoleDataset.slice(offset, offset + limit),
          total: headHoleDataset.length,
          offset,
          limit,
        };
      }),
    });
    const allDelisted = delistedBatches.flat();
    expect(allDelisted).toContain(3100); // offset 0 head item MUST be delisted!
    expect(markNonDisplayableSql).toMatch(/t\.updated_at\s*>\s*g\.updated_at/i);

    // 14. P1: Incremental sync upserts newly displayable head gallery separated by holes without moving denseBoundaryId
    const incHeadDataset: GalleryListItem[] = [
      makeGallery(5000), // newly completed head item before holes
      ...Array.from({ length: 10 }, (_, idx) =>
        makeGallery(4999 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 10 }, (_, idx) => makeGallery(4989 - idx)),
    ];
    const incHeadUpserted: number[] = [];
    const { db: ihBaseDb, cursorStore: ihCursorStore } = createFakeDb({
      total: 20,
      denseCount: 10,
      startOffset: 10,
      maxSyncedId: 4988,
      denseBoundaryId: 4989,
    });
    const origIhQuery = ihBaseDb.query.bind(ihBaseDb);
    const ihDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          incHeadUpserted.push(...((params[0] as number[]) ?? []));
        }
        return origIhQuery(sql, params);
      },
    };
    const ihRes = await syncGalleries(ihDb, {
      mode: "incremental",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: incHeadDataset.slice(offset, offset + limit),
          total: incHeadDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(ihRes.stoppedEarly).toBe(false);
    expect(incHeadUpserted).toContain(5000);
    expect(
      (ihCursorStore.get("galleries_cursor") as { denseBoundaryId?: number })
        .denseBoundaryId
    ).toBe(4989);

    // 15. P2: Head prepend during prefix scan re-enqueues [0, delta) AND prefix<->dense boundary bridges deleted gap 22 (23 -> 21)
    const bridgeDataset: GalleryListItem[] = [
      makeGallery(40),
      makeGallery(39),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeGallery(38 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(24, { uploaded_images: 0, cover: null }),
      makeGallery(23, { uploaded_images: 0, cover: null }),
      // 22 is deleted upstream right at the prefix[last]=23 <-> dense[first]=21 boundary!
      ...Array.from({ length: 8 }, (_, idx) => makeGallery(21 - idx)),
    ];
    let bridgePrepended = false;
    const bridgeSynced: number[] = [];
    const bridgeReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: brBaseDb } = createFakeDb();
    const origBrQuery = brBaseDb.query.bind(brBaseDb);
    const brDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          bridgeSynced.push(...((params[0] as number[]) ?? []));
        }
        if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
          bridgeReconciled.push({
            min: Number(params[0]),
            max: Number(params[1]),
            seen: (params[2] as number[]) ?? [],
          });
        }
        return origBrQuery(sql, params);
      },
    };
    await syncGalleries(brDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!bridgePrepended && offset === 2 && limit === 2 && bridgeSynced.includes(21)) {
          bridgePrepended = true;
          bridgeDataset.unshift(makeGallery(41));
        }
        return {
          items: bridgeDataset.slice(offset, offset + limit),
          total: bridgeDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(bridgeSynced).toContain(41); // newly prepended displayable item during prefix loop MUST be synced!
    expect(
      bridgeReconciled.some(
        (b) => b.min <= 21 && b.max >= 23 && !b.seen.includes(22)
      )
    ).toBe(true);

    // 16. P1: Contiguous incremental head scan captures multiple simultaneous new head items (1002 & 1001)
    // across 1000-item catalog with 800 holes, reconciles deleted boundary 200->199,
    // full scan re-enqueues prepends from empty pendingPrefixRanges, and upsertGalleryBatch skips no-ops.
    const incMultiDataset: GalleryListItem[] = [
      makeGallery(1002),
      makeGallery(1001),
      ...Array.from({ length: 800 }, (_, idx) =>
        makeGallery(1000 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 200 }, (_, idx) => makeGallery(200 - idx)),
    ];
    const incMultiSynced: number[] = [];
    let incMultiUpsertSql = "";
    const { db: imBaseDb, cursorStore: imCursorStore } = createFakeDb({
      total: 1000,
      denseCount: 200,
      startOffset: 800,
      maxSyncedId: 200,
      denseBoundaryId: 200,
      headMaxId: 1000,
    });
    const origImQuery = imBaseDb.query.bind(imBaseDb);
    const imDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          incMultiUpsertSql = sql;
          incMultiSynced.push(...((params[0] as number[]) ?? []));
        }
        return origImQuery(sql, params);
      },
    };
    const imRes = await syncGalleries(imDb, {
      mode: "incremental",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "4");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: incMultiDataset.slice(offset, offset + limit),
          total: incMultiDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(imRes.stoppedEarly).toBe(false);
    expect(incMultiSynced).toContain(1002);
    expect(incMultiSynced).toContain(1001);
    expect(incMultiUpsertSql).toMatch(
      /WHERE\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at[\s\S]*IS\s+DISTINCT\s+FROM/i
    );
    expect(
      (imCursorStore.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(1002);

    // P2: Incremental deleted boundary reconciliation (old denseBoundaryId = 200 deleted, now 199 at boundary)
    const delBoundaryDataset: GalleryListItem[] = [
      makeGallery(205, { uploaded_images: 0, cover: null }),
      makeGallery(204, { uploaded_images: 0, cover: null }),
      makeGallery(203, { uploaded_images: 0, cover: null }),
      makeGallery(202, { uploaded_images: 0, cover: null }),
      makeGallery(201, { uploaded_images: 0, cover: null }),
      ...Array.from({ length: 10 }, (_, idx) => makeGallery(199 - idx)),
    ];
    const delBReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: dbBase } = createFakeDb({
      total: 16,
      denseCount: 11,
      startOffset: 5,
      maxSyncedId: 200,
      denseBoundaryId: 200,
      headMaxId: 205,
    });
    const origDbQuery = dbBase.query.bind(dbBase);
    await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            delBReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origDbQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 4,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "4");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          return {
            items: delBoundaryDataset.slice(offset, offset + limit),
            total: delBoundaryDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(
      delBReconciled.some(
        (b) => b.min <= 199 && b.max >= 200 && !b.seen.includes(200)
      )
    ).toBe(true);

    // P2: Full dense-from-0 baseline re-queues prepends after page 0 even when pendingPrefixRanges was empty
    const dense0Dataset: GalleryListItem[] = Array.from({ length: 8 }, (_, idx) =>
      makeGallery(108 - idx)
    );
    let dense0Prepended = false;
    const dense0Synced: number[] = [];
    await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            dense0Synced.push(...((params[0] as number[]) ?? []));
          }
          return [];
        },
      },
      {
        mode: "full",
        batchSize: 4,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "4");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          if (!dense0Prepended && offset === 4 && limit === 4) {
            dense0Prepended = true;
            dense0Dataset.unshift(makeGallery(110), makeGallery(109));
          }
          return {
            items: dense0Dataset.slice(offset, offset + limit),
            total: dense0Dataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(dense0Synced).toContain(110);
    expect(dense0Synced).toContain(109);

    // 17. Round 13 regressions:
    // - readCursor preserves headMaxId so unchanged 800-hole prefix uses O(1) requests
    // - incremental headScan saves phase="head" checkpoint & resumes cleanly
    // - incremental resume captures items (107, 106) prepended while paused
    // - incremental boundary deletion probe preserves old denseBoundaryId=200 on 429
    const steady800Dataset: GalleryListItem[] = [
      ...Array.from({ length: 800 }, (_, idx) =>
        makeGallery(1000 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 200 }, (_, idx) => makeGallery(200 - idx)),
    ];
    const { db: steadyDb } = createFakeDb({
      total: 1000,
      denseCount: 200,
      startOffset: 800,
      maxSyncedId: 200,
      denseBoundaryId: 200,
      headMaxId: 1000,
    });
    const steadyFetch = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "100");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return {
        items: steady800Dataset.slice(offset, offset + limit),
        total: steady800Dataset.length,
        offset,
        limit,
      };
    });
    const steadyRes = await syncGalleries(steadyDb, {
      mode: "incremental",
      batchSize: 100,
      minDelayMs: 0,
      fetchJson: steadyFetch,
    });
    expect(steadyRes.stoppedEarly).toBe(false);
    // Unchanged headMaxId=1000 MUST NOT re-scan the 800-hole prefix (bounded logarithmic locate + tail scan)!
    expect(steadyFetch.mock.calls.length).toBeLessThanOrEqual(12);
    expect(
      steadyFetch.mock.calls.some(([p]) => String(p).includes("offset=0&limit=100"))
    ).toBe(false);

    // Incremental head scan time_budget checkpoint & resume + prepends during main pause
    const headCkptDataset: GalleryListItem[] = [
      makeGallery(107),
      makeGallery(106),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(105 - idx, { uploaded_images: 0, cover: null })
      ),
      ...Array.from({ length: 4 }, (_, idx) => makeGallery(101 - idx)),
    ];
    const { db: hcDb, cursorStore: hcStore } = createFakeDb({
      total: 8,
      denseCount: 4,
      startOffset: 4,
      maxSyncedId: 100,
      denseBoundaryId: 101,
      headMaxId: 105,
    });
    const hcFetch = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "2");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      return {
        items: headCkptDataset.slice(offset, offset + limit),
        total: headCkptDataset.length,
        offset,
        limit,
      };
    });
    let hcClock = 0;
    const hcRun1 = await syncGalleries(hcDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      maxDurationMs: 25,
      now: () => {
        hcClock += 10;
        return hcClock;
      },
      fetchJson: hcFetch,
    });
    expect(hcRun1.stoppedEarly).toBe(true);
    expect(hcRun1.stoppedReason).toBe("time_budget");
    const hcSaved = hcStore.get("galleries_cursor") as {
      headMaxId?: number;
      checkpoint?: { phase?: string; headScanOffset?: number };
    };
    expect(hcSaved.headMaxId).toBe(105);
    expect(hcSaved.checkpoint?.phase).toBe("head");

    const hcRun2 = await syncGalleries(hcDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      fetchJson: hcFetch,
    });
    expect(hcRun2.stoppedEarly).toBe(false);
    expect(
      (hcStore.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(107);

    // Incremental main pause + prepends (107, 106) while paused
    const pauseIncDataset: GalleryListItem[] = [
      makeGallery(105, { uploaded_images: 0, cover: null }),
      makeGallery(104),
      makeGallery(103),
      makeGallery(102),
    ];
    const pauseIncSynced: number[] = [];
    const { db: piBaseDb, cursorStore: piStore } = createFakeDb({
      total: 4,
      denseCount: 3,
      startOffset: 1,
      maxSyncedId: 102,
      denseBoundaryId: 102,
      headMaxId: 105,
    });
    const origPiQuery = piBaseDb.query.bind(piBaseDb);
    const piDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          pauseIncSynced.push(...((params[0] as number[]) ?? []));
        }
        return origPiQuery(sql, params);
      },
    };
    const piRun1 = await syncGalleries(piDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 2) throw new Error("RATE_LIMIT");
        return {
          items: pauseIncDataset.slice(offset, offset + limit),
          total: pauseIncDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(piRun1.stoppedEarly).toBe(true);
    pauseIncDataset.unshift(makeGallery(107), makeGallery(106));
    const piRun2 = await syncGalleries(piDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: pauseIncDataset.slice(offset, offset + limit),
          total: pauseIncDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(piRun2.stoppedEarly).toBe(false);
    expect(pauseIncSynced).toContain(107);
    expect(pauseIncSynced).toContain(106);
    expect(
      (piStore.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(107);

    // Bridge probe 429 must retain denseBoundaryId=200 until reconciled
    const bridgeErrDataset: GalleryListItem[] = [
      makeGallery(205, { uploaded_images: 0, cover: null }),
      makeGallery(204, { uploaded_images: 0, cover: null }),
      makeGallery(203, { uploaded_images: 0, cover: null }),
      makeGallery(202, { uploaded_images: 0, cover: null }),
      makeGallery(201, { uploaded_images: 0, cover: null }),
      ...Array.from({ length: 5 }, (_, idx) => makeGallery(199 - idx)),
    ];
    const { db: beDb, cursorStore: beStore } = createFakeDb({
      total: 11,
      denseCount: 6,
      startOffset: 5,
      maxSyncedId: 200,
      denseBoundaryId: 200,
      headMaxId: 205,
    });
    const beFetch = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "4");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      // Fail backward bridge window [1, 5) at offset=1 with RATE_LIMIT
      if (offset === 1 && limit === 4) {
        throw new Error("RATE_LIMIT");
      }
      return {
        items: bridgeErrDataset.slice(offset, offset + limit),
        total: bridgeErrDataset.length,
        offset,
        limit,
      };
    });
    const beRes = await syncGalleries(beDb, {
      mode: "incremental",
      batchSize: 4,
      minDelayMs: 0,
      fetchJson: beFetch,
    });
    expect(beRes.stoppedEarly).toBe(true);
    expect(beRes.stoppedReason).toBe("rate_limit");
    expect(
      (beStore.get("galleries_cursor") as { denseBoundaryId?: number })
        .denseBoundaryId
    ).toBe(200);

    // 18. Round 14 P1 regressions:
    // - P1 #1: incremental head prepend ([0, 1]) MUST NOT bridge-delete live galleries [51..200] between head (201) and dense tail (50)
    const liveGapDataset: GalleryListItem[] = [
      ...Array.from({ length: 150 }, (_, idx) =>
        makeGallery(200 - idx, {
          uploaded_images: idx === 40 ? 20 : 0, // id=160 is a live displayable prefix gallery!
          cover:
            idx === 40
              ? { image_id: 1600, width: 800, height: 1200, orientation: "portrait" }
              : null,
        })
      ),
      ...Array.from({ length: 50 }, (_, idx) => makeGallery(50 - idx)),
    ];
    let liveGapPrepended = false;
    const liveGapDeletedRanges: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: lgBaseDb } = createFakeDb({
      total: 200,
      denseCount: 50,
      startOffset: 150,
      maxSyncedId: 50,
      denseBoundaryId: 50,
      headMaxId: 200,
    });
    const origLgQuery = lgBaseDb.query.bind(lgBaseDb);
    const lgRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            liveGapDeletedRanges.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origLgQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 50,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "50");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          if (!liveGapPrepended && offset >= 150) {
            liveGapPrepended = true;
            liveGapDataset.unshift(makeGallery(201));
          }
          return {
            items: liveGapDataset.slice(offset, offset + limit),
            total: liveGapDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(lgRes.stoppedEarly).toBe(false);
    // Gallery 160 in the unscanned [51..200] prefix must NEVER be covered/deleted by a head prepend bridge!
    expect(
      liveGapDeletedRanges.some(
        (r) => r.min <= 160 && r.max >= 160 && !r.seen.includes(160)
      )
    ).toBe(false);

    // - P1 #2: main checkpoint resume with simultaneous +2 head prepends & -2 tail deletions (resumeDelta === 0)
    // MUST still scan new head [202, 201] down to prior headMaxId=200 before advancing headMaxId.
    const simDataset: GalleryListItem[] = Array.from({ length: 10 }, (_, idx) =>
      makeGallery(200 - idx)
    ); // 200..191 (dense from offset 0)
    const simSynced: number[] = [];
    const { db: simBaseDb, cursorStore: simCursor } = createFakeDb();
    const origSimQuery = simBaseDb.query.bind(simBaseDb);
    const simDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          simSynced.push(...((params[0] as number[]) ?? []));
        }
        return origSimQuery(sql, params);
      },
    };
    const simRun1 = await syncGalleries(simDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 2 && limit === 2) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: simDataset.slice(offset, offset + limit),
          total: simDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(simRun1.stoppedEarly).toBe(true);
    // Pause: +2 at head (202, 201) AND -2 at tail (192, 191) -> total stays 10 (resumeDelta === 0!)
    simDataset.unshift(makeGallery(202), makeGallery(201));
    simDataset.splice(-2, 2);
    simSynced.length = 0;
    const simRun2 = await syncGalleries(simDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: simDataset.slice(offset, offset + limit),
          total: simDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(simRun2.stoppedEarly).toBe(false);
    expect(simSynced).toContain(202);
    expect(simSynced).toContain(201);
    expect(
      (simCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(202);

    // 19. Commit-only Codex regressions:
    // - P1 #1 + P2 #5: resuming phase="head" checkpoint (verified saved as phase="head", offset=1)
    // after prepends (22, 21) during pause captures 22 & 21 before advancing headMaxId.
    const hrDataset: GalleryListItem[] = [
      makeGallery(20),
      makeGallery(19),
      makeGallery(18, { uploaded_images: 0, cover: null }),
      makeGallery(17, { uploaded_images: 0, cover: null }),
      makeGallery(16, { uploaded_images: 0, cover: null }),
      makeGallery(15, { uploaded_images: 0, cover: null }),
      makeGallery(14),
      makeGallery(13),
      makeGallery(12),
      makeGallery(11),
    ];
    const hrSynced: number[] = [];
    const { db: hrBaseDb, cursorStore: hrCursor } = createFakeDb({
      total: 8,
      denseCount: 4,
      startOffset: 4,
      maxSyncedId: 14,
      denseBoundaryId: 14,
      headMaxId: 18,
    });
    const origHrQuery = hrBaseDb.query.bind(hrBaseDb);
    const hrDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          hrSynced.push(...((params[0] as number[]) ?? []));
        }
        return origHrQuery(sql, params);
      },
    };
    const hrRun1 = await syncGalleries(hrDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        // Fail on offset=1 inside head scan after capturing 20 at offset=0
        if (offset === 1 && limit === 1 && hrSynced.includes(20)) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: hrDataset.slice(offset, offset + limit),
          total: hrDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(hrRun1.stoppedEarly).toBe(true);
    const hrSaved1 = hrCursor.get("galleries_cursor") as {
      checkpoint?: { phase?: string; headScanOffset?: number; headScanTopId?: number | null };
    };
    expect(hrSaved1.checkpoint?.phase).toBe("head");
    expect(hrSaved1.checkpoint?.headScanOffset).toBe(1);
    expect(hrSaved1.checkpoint?.headScanTopId).toBe(20);
    // Pause prepends 22, 21 while checkpoint is paused in phase="head"
    hrDataset.unshift(makeGallery(22), makeGallery(21));
    hrSynced.length = 0;
    const hrRun2 = await syncGalleries(hrDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: hrDataset.slice(offset, offset + limit),
          total: hrDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(hrRun2.stoppedEarly).toBe(false);
    expect(hrSynced).toContain(22);
    expect(hrSynced).toContain(21);
    expect(hrSynced).toContain(19);
    expect(
      (hrCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(22);

    // - P1 #2 (starvation resistance): repeated +1 prepends between low-budget phase="head" resumes
    // MUST still advance preserved headScanOffset past old progress instead of resetting to 0 forever.
    const stvDataset: GalleryListItem[] = [
      makeGallery(60),
      makeGallery(59),
      makeGallery(58),
      makeGallery(57),
      makeGallery(56),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeGallery(55 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(43),
      makeGallery(42),
      makeGallery(41),
      makeGallery(40),
    ];
    const stvSynced: number[] = [];
    const { db: stvBaseDb, cursorStore: stvCursor } = createFakeDb({
      total: 16,
      denseCount: 4,
      startOffset: 12,
      maxSyncedId: 43,
      denseBoundaryId: 43,
      headMaxId: 55,
    });
    const origStvQuery = stvBaseDb.query.bind(stvBaseDb);
    const stvDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          stvSynced.push(...((params[0] as number[]) ?? []));
        }
        return origStvQuery(sql, params);
      },
    };
    // Pause after scanning 2 items (offsets 0, 1) on run 1, then +1 prepend (61) before run 2
    const stvRun1 = await syncGalleries(stvDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (limit === 1 && offset === 2 && stvSynced.includes(59)) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: stvDataset.slice(offset, offset + limit),
          total: stvDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(stvRun1.stoppedEarly).toBe(true);
    const stvCkpt1 = (
      stvCursor.get("galleries_cursor") as {
        checkpoint?: { phase?: string; headScanOffset?: number };
      }
    ).checkpoint!;
    expect(stvCkpt1.phase).toBe("head");
    expect(stvCkpt1.headScanOffset).toBe(2);

    // Prepend 61 before Run 2, pause after advancing preserved segment past 2 -> offset MUST advance strictly past 3!
    stvDataset.unshift(makeGallery(61));
    const stvRun2 = await syncGalleries(stvDb, {
      mode: "incremental",
      batchSize: 1,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "1");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset >= 5 && limit === 1 && stvSynced.includes(57)) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: stvDataset.slice(offset, offset + limit),
          total: stvDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(stvRun2.stoppedEarly).toBe(true);
    const stvCkpt2 = (
      stvCursor.get("galleries_cursor") as {
        checkpoint?: { headScanOffset?: number };
      }
    ).checkpoint!;
    expect(stvCkpt2.headScanOffset).toBeGreaterThan(3);

    // - P2 #1: Legacy phase="head" checkpoint without headScanTopId + simultaneous +2/-2 prepends
    const legDataset: GalleryListItem[] = [
      makeGallery(22),
      makeGallery(21),
      makeGallery(20),
      makeGallery(19),
      makeGallery(18, { uploaded_images: 0, cover: null }),
      makeGallery(17, { uploaded_images: 0, cover: null }),
      makeGallery(16, { uploaded_images: 0, cover: null }),
      makeGallery(15, { uploaded_images: 0, cover: null }),
      makeGallery(14),
      makeGallery(13),
    ]; // paused with headScanOffset=2, headMaxId=18, NO headScanTopId, +2 prepended & -2 deleted -> resumeDelta=0
    const legSynced: number[] = [];
    const { db: legBaseDb, cursorStore: legCursor } = createFakeDb({
      total: 10,
      denseCount: 4,
      startOffset: 6,
      maxSyncedId: 14,
      denseBoundaryId: 14,
      headMaxId: 18,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 6,
        startOffset: 6,
        total: 10,
        pagesFetched: 2,
        upsertedCount: 2,
        skippedCount: 0,
        maxSyncedId: 20,
        denseBoundaryId: 14,
        headScanOffset: 2,
        headScanPreviousHeadId: 18,
        previousMaxSyncedId: 14,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origLegQuery = legBaseDb.query.bind(legBaseDb);
    const legRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            legSynced.push(...((params[0] as number[]) ?? []));
          }
          return origLegQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          return {
            items: legDataset.slice(offset, offset + limit),
            total: legDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(legRes.stoppedEarly).toBe(false);
    expect(legSynced).toContain(22);
    expect(legSynced).toContain(21);
    expect(
      (legCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(22);

    // - P1 #2: catchup head scan exceeding startOffset=3 persists headScanCatchup across nested pause
    const catDataset: GalleryListItem[] = [
      makeGallery(200),
      makeGallery(199),
      makeGallery(198, { uploaded_images: 0, cover: null }),
      ...Array.from({ length: 12 }, (_, idx) => makeGallery(197 - idx)),
    ]; // startOffset = 3 (wait: offset 0 is displayable, make holes 200..198? Wait: use startOffset=3 dense=197..186!)
    catDataset[0] = makeGallery(200, { uploaded_images: 0, cover: null });
    catDataset[1] = makeGallery(199, { uploaded_images: 0, cover: null });
    const catSynced: number[] = [];
    const { db: catBaseDb, cursorStore: catCursor } = createFakeDb();
    const origCatQuery = catBaseDb.query.bind(catBaseDb);
    const catDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          catSynced.push(...((params[0] as number[]) ?? []));
        }
        return origCatQuery(sql, params);
      },
    };
    const catRun1 = await syncGalleries(catDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (offset === 5 && limit === 2 && catSynced.includes(197)) {
          throw new Error("RATE_LIMIT");
        }
        return {
          items: catDataset.slice(offset, offset + limit),
          total: catDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(catRun1.stoppedEarly).toBe(true);
    // Pause prepends 206..201 (+6) and deletes 6 tail records (-6) -> startOffset=3, resumeDelta=0
    catDataset.unshift(
      makeGallery(206),
      makeGallery(205),
      makeGallery(204),
      makeGallery(203),
      makeGallery(202),
      makeGallery(201)
    );
    catDataset.splice(-6, 6);
    catSynced.length = 0;
    let catPauseTriggered = false;
    const catRun2 = await syncGalleries(catDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (!catPauseTriggered && offset === 2 && limit === 2) {
          catPauseTriggered = true;
          throw new Error("RATE_LIMIT");
        }
        return {
          items: catDataset.slice(offset, offset + limit),
          total: catDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(catRun2.stoppedEarly).toBe(true);
    expect(catSynced).toEqual(expect.arrayContaining([206, 205]));
    const catRun3 = await syncGalleries(catDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: catDataset.slice(offset, offset + limit),
          total: catDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(catRun3.stoppedEarly).toBe(false);
    expect(catSynced).toEqual(expect.arrayContaining([204, 203, 202, 201]));
    expect(
      (catCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId
    ).toBe(206);

    // - P2 #3: interrupted prefix-dense adjacency check retries on next resume even when pendingPrefixRanges is empty
    const adjDataset: GalleryListItem[] = [
      makeGallery(40),
      makeGallery(39),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeGallery(38 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(24, { uploaded_images: 0, cover: null }),
      makeGallery(23, { uploaded_images: 0, cover: null }),
      // 22 missing between 23 and 21
      ...Array.from({ length: 8 }, (_, idx) => makeGallery(21 - idx)),
    ];
    let adjPrepended = false;
    let adjCheckFailed = false;
    const adjSynced: number[] = [];
    const adjReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: adjBaseDb } = createFakeDb();
    const origAdjQuery = adjBaseDb.query.bind(adjBaseDb);
    const adjDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          adjSynced.push(...((params[0] as number[]) ?? []));
        }
        if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
          adjReconciled.push({
            min: Number(params[0]),
            max: Number(params[1]),
            seen: (params[2] as number[]) ?? [],
          });
        }
        return origAdjQuery(sql, params);
      },
    };
    const adjFetch = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "2");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      if (!adjPrepended && offset === 2 && limit === 2 && adjSynced.includes(21)) {
        adjPrepended = true;
        adjDataset.unshift(makeGallery(41));
      }
      if (!adjCheckFailed && adjPrepended && offset === 16 && limit === 3) {
        adjCheckFailed = true;
        throw new Error("RATE_LIMIT");
      }
      return {
        items: adjDataset.slice(offset, offset + limit),
        total: adjDataset.length,
        offset,
        limit,
      };
    });
    const adjRun1 = await syncGalleries(adjDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: adjFetch,
    });
    expect(adjRun1.stoppedEarly).toBe(true);
    const adjRun2 = await syncGalleries(adjDb, {
      mode: "full",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: adjFetch,
    });
    expect(adjRun2.stoppedEarly).toBe(false);
    expect(
      adjReconciled.some((r) => r.min <= 21 && r.max >= 23 && !r.seen.includes(22))
    ).toBe(true);

    // - P1 #1 + P2 #5 negative check: prefix ends at 23 (without seeing live 22);
    // right before boundaryCheck, head deletions shift [22, 21, 20] into window without 23 -> 22 is NEVER deleted.
    const shiftAdjDataset: GalleryListItem[] = [
      makeGallery(40),
      makeGallery(39),
      ...Array.from({ length: 12 }, (_, idx) =>
        makeGallery(38 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(24, { uploaded_images: 0, cover: null }),
      makeGallery(23, { uploaded_images: 0, cover: null }),
      ...Array.from({ length: 8 }, (_, idx) => makeGallery(21 - idx)),
    ];
    let shiftAdjPrepended = false;
    let shiftAdjDeletedHead = false;
    const shiftAdjSynced: number[] = [];
    const shiftAdjReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: shiftAdjBaseDb } = createFakeDb();
    const origShiftAdjQuery = shiftAdjBaseDb.query.bind(shiftAdjBaseDb);
    await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            shiftAdjSynced.push(...((params[0] as number[]) ?? []));
          }
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            shiftAdjReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origShiftAdjQuery(sql, params);
        },
      },
      {
        mode: "full",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          if (!shiftAdjPrepended && offset === 2 && limit === 2 && shiftAdjSynced.includes(21)) {
            shiftAdjPrepended = true;
            shiftAdjDataset.unshift(makeGallery(41));
          }
          // Boundary check requests offset=16, limit=3 (checkStart = startOffset - 1 = 16);
          // delete 41 & 40 and restore live 22 right before 21 -> window returns [22, 21, 20] (missing 23!).
          if (!shiftAdjDeletedHead && shiftAdjPrepended && offset === 16 && limit === 3) {
            shiftAdjDeletedHead = true;
            shiftAdjDataset.splice(0, 2); // delete 41, 40
            const idx21 = shiftAdjDataset.findIndex((g) => g.id === 21);
            shiftAdjDataset.splice(idx21, 0, makeGallery(22, { uploaded_images: 0, cover: null }));
          }
          return {
            items: shiftAdjDataset.slice(offset, offset + limit),
            total: shiftAdjDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(shiftAdjDeletedHead).toBe(true);
    expect(
      shiftAdjReconciled.some(
        (r) => r.min <= 22 && r.max >= 22 && !r.seen.includes(22)
      )
    ).toBe(false);

    // 20. Commit-only Codex regressions for 7627254:
    // - P1 #1 (unexpected empty page in head scan) + P2 #1 (reconcile deleted 28 before pause)
    const empHeadDataset: GalleryListItem[] = [
      makeGallery(30),
      makeGallery(29),
      // 28 deleted upstream between 29 and 27
      makeGallery(27),
      makeGallery(26),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(25 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(21),
      makeGallery(20),
      makeGallery(19),
      makeGallery(18),
    ];
    const empHeadReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: ehBaseDb, cursorStore: ehCursor } = createFakeDb({
      total: 8,
      denseCount: 4,
      startOffset: 4,
      maxSyncedId: 21,
      denseBoundaryId: 21,
      headMaxId: 25,
    });
    const origEhQuery = ehBaseDb.query.bind(ehBaseDb);
    const ehRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            empHeadReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origEhQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          // After reading offset=0 ([30, 29]) and offset=2 ([27, 26]), return incomplete empty page at offset=4
          if (offset === 4 && limit === 2) {
            return { items: [], total: empHeadDataset.length, offset: 4, limit: 2 };
          }
          return {
            items: empHeadDataset.slice(offset, offset + limit),
            total: empHeadDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(empHeadReconciled.some((r) => r.min <= 28 && r.max >= 28 && !r.seen.includes(28))).toBe(true);
    expect(ehRes.stoppedEarly).toBe(true);
    expect(ehRes.stoppedReason).toBe("incomplete");
    expect((ehCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId).toBe(25);

    // - P1 #2 (catchup offset=0 observes headDelta=-1 -> trailing preserved segment shifts left & captures 25)
    const tdDataset: GalleryListItem[] = [
      makeGallery(32),
      makeGallery(31),
      makeGallery(30),
      // 29 will be deleted on catchup offset=0 fetch!
      makeGallery(29),
      makeGallery(28),
      makeGallery(27),
      makeGallery(26),
      makeGallery(25),
      ...Array.from({ length: 6 }, (_, idx) =>
        makeGallery(24 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(18),
      makeGallery(17),
      makeGallery(16),
      makeGallery(15),
    ];
    let tdDeleted29 = false;
    const tdSynced: number[] = [];
    const { db: tdBaseDb, cursorStore: tdCursor } = createFakeDb({
      total: 16,
      denseCount: 4,
      startOffset: 12,
      maxSyncedId: 18,
      denseBoundaryId: 18,
      headMaxId: 24,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 12,
        startOffset: 12,
        total: 16,
        pagesFetched: 5,
        upsertedCount: 5,
        skippedCount: 0,
        maxSyncedId: 30,
        denseBoundaryId: 18,
        headScanOffset: 5, // 30,29,28,27,26 already scanned when total=16 (with 32,31 added -> savedOffset=7)
        headScanPreviousHeadId: 24,
        headScanTopId: 30,
        previousMaxSyncedId: 18,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origTdQuery = tdBaseDb.query.bind(tdBaseDb);
    const tdRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            tdSynced.push(...((params[0] as number[]) ?? []));
          }
          return origTdQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          // First page of catchup at offset=0 deletes id 29 -> headDelta = -1
          if (!tdDeleted29 && offset === 0 && limit === 2) {
            tdDeleted29 = true;
            const idx29 = tdDataset.findIndex((g) => g.id === 29);
            if (idx29 >= 0) tdDataset.splice(idx29, 1);
          }
          return {
            items: tdDataset.slice(offset, offset + limit),
            total: tdDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(tdRes.stoppedEarly).toBe(false);
    expect(tdSynced).toContain(25);
    expect((tdCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId).toBe(32);

    // - P2 #2 (rawHeadOffset === 0 + resumeDelta > 0 does not split into phantom unstarted segment)
    const rawZeroDataset: GalleryListItem[] = [
      makeGallery(22),
      makeGallery(21),
      makeGallery(20),
      makeGallery(19),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(18 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(14),
      makeGallery(13),
    ];
    const rzSynced: number[] = [];
    const { db: rzBaseDb, cursorStore: rzCursor } = createFakeDb({
      total: 8,
      denseCount: 2,
      startOffset: 6,
      maxSyncedId: 14,
      denseBoundaryId: 14,
      headMaxId: 18,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 6,
        startOffset: 6,
        total: 8,
        pagesFetched: 0,
        upsertedCount: 0,
        skippedCount: 0,
        maxSyncedId: 14,
        denseBoundaryId: 14,
        headScanOffset: 0,
        headScanPreviousHeadId: 18,
        headScanTopId: 20,
        previousMaxSyncedId: 14,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origRzQuery = rzBaseDb.query.bind(rzBaseDb);
    const rzBatchOffsets: number[] = [];
    const rzRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            rzSynced.push(...((params[0] as number[]) ?? []));
          }
          return origRzQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          if (limit === 2) {
            rzBatchOffsets.push(offset);
          }
          return {
            items: rawZeroDataset.slice(offset, offset + limit),
            total: rawZeroDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(rzRes.stoppedEarly).toBe(false);
    expect(rzSynced).toEqual(expect.arrayContaining([22, 21, 20, 19]));
    // Single contiguous head pass [0, 2, 4] without re-scanning offset 0/2 twice!
    expect(rzBatchOffsets.slice(0, 3)).toEqual([0, 2, 4]);
    expect(rzBatchOffsets.filter((o) => o === 0)).toHaveLength(1);
    expect((rzCursor.get("galleries_cursor") as { headMaxId?: number }).headMaxId).toBe(22);

    // - P2 #2: savedOffset === 0 (rawHeadOffset=2 with net -2 shrinkage & +2 head prepends) coalesces into one offset=0 scan
    const szDataset: GalleryListItem[] = [
      makeGallery(24),
      makeGallery(23),
      makeGallery(22),
      makeGallery(21),
      makeGallery(20),
      makeGallery(19),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(18 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(14),
      makeGallery(13),
    ]; // was total=12, deleted 4 tail/old (-4) + added 24,23 (+2) -> total=10 (resumeDelta=-2, savedOffset=0)
    szDataset.splice(-2, 2); // total=10 -> savedOffset = max(0, 2 + (-2)) = 0
    const szOffsets: number[] = [];
    const { db: szDb } = createFakeDb({
      total: 12,
      denseCount: 4,
      startOffset: 8,
      maxSyncedId: 14,
      denseBoundaryId: 14,
      headMaxId: 18,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 8,
        startOffset: 8,
        total: 12,
        pagesFetched: 1,
        upsertedCount: 2,
        skippedCount: 0,
        maxSyncedId: 22,
        denseBoundaryId: 14,
        headScanOffset: 2,
        headScanPreviousHeadId: 18,
        headScanTopId: 22,
        previousMaxSyncedId: 14,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    await syncGalleries(szDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (limit === 2) szOffsets.push(offset);
        return {
          items: szDataset.slice(offset, offset + limit),
          total: szDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(szOffsets.filter((o) => o === 0)).toHaveLength(1);

    // - P2 #3 (batchSize=1 full sync with >4 holes & streamShifted still fetches limit>=2 on boundaryCheck and reconciles 18)
    const b1Dataset: GalleryListItem[] = [
      makeGallery(26),
      makeGallery(25),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeGallery(24 - idx, { uploaded_images: 0, cover: null })
      ),
      makeGallery(20, { uploaded_images: 0, cover: null }),
      makeGallery(19, { uploaded_images: 0, cover: null }),
      // 18 missing between 19 and 17
      ...Array.from({ length: 4 }, (_, idx) => makeGallery(17 - idx)),
    ];
    let b1Prepended = false;
    const b1Requests: Array<{ offset: number; limit: number }> = [];
    const b1Synced: number[] = [];
    const b1Reconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: b1BaseDb } = createFakeDb();
    const origB1Query = b1BaseDb.query.bind(b1BaseDb);
    await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
            b1Synced.push(...((params[0] as number[]) ?? []));
          }
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            b1Reconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origB1Query(sql, params);
        },
      },
      {
        mode: "full",
        batchSize: 1,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "1");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          b1Requests.push({ offset, limit });
          if (!b1Prepended && offset === 2 && limit === 1 && b1Synced.includes(17)) {
            b1Prepended = true;
            b1Dataset.unshift(makeGallery(27));
          }
          return {
            items: b1Dataset.slice(offset, offset + limit),
            total: b1Dataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(b1Prepended).toBe(true);
    expect(b1Requests.some((r) => r.limit >= 2 && r.offset > 0)).toBe(true);
    expect(
      b1Reconciled.some((r) => r.min <= 17 && r.max >= 19 && !r.seen.includes(18))
    ).toBe(true);

    // - P1 #1 (rewind limit >= 10 during head scan flushes only prior verified segment and stops safely without deleting live 188)
    const rwDataset: GalleryListItem[] = Array.from({ length: 30 }, (_, idx) =>
      makeGallery(200 - idx)
    ); // 200..171
    let rwFetchCount = 0;
    const rwReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: rwBaseDb } = createFakeDb({
      total: 30,
      denseCount: 4,
      startOffset: 26,
      maxSyncedId: 174,
      denseBoundaryId: 174,
      headMaxId: 180,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 26,
        startOffset: 26,
        total: 30,
        pagesFetched: 0,
        upsertedCount: 0,
        skippedCount: 0,
        maxSyncedId: 174,
        denseBoundaryId: 174,
        headScanOffset: 0,
        headScanPreviousHeadId: 180,
        headScanTopId: 200,
        previousMaxSyncedId: 174,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origRwQuery = rwBaseDb.query.bind(rwBaseDb);
    const rwRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            rwReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origRwQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          rwFetchCount += 1;
          // After head probe (1) + page 0 ([200, 199]) + page 1 ([198, 197]), delete 1 head item before each next 11 fetches!
          if (rwFetchCount >= 3 && rwDataset.length > 10) {
            rwDataset.shift();
          }
          return {
            items: rwDataset.slice(offset, offset + limit),
            total: rwDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(rwRes.stoppedEarly).toBe(true);
    expect(rwRes.stoppedReason).toBe("incomplete");
    // ID 183 is still live in rwDataset in the unverified gap (between [185,184] and [182,181]) and MUST NOT be marked deleted!
    expect(rwDataset.some((g) => g.id === 183)).toBe(true);
    expect(
      rwReconciled.some((r) => r.min <= 183 && r.max >= 183 && !r.seen.includes(183))
    ).toBe(false);

    // 21. Commit-only Codex regressions for 9bde453:
    // - P1 #1: non-zero headScanOffset resume + tail shrinkage backward rewind across unread gap must NEVER delete live [179..185]
    const tdRwDataset: GalleryListItem[] = Array.from({ length: 40 }, (_, idx) =>
      makeGallery(200 - idx)
    ); // 200..161
    let tdRwFetches = 0;
    const tdRwReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: tdRwDb } = createFakeDb({
      total: 40,
      denseCount: 4,
      startOffset: 36,
      maxSyncedId: 164,
      denseBoundaryId: 164,
      headMaxId: 168,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 36,
        startOffset: 36,
        total: 40,
        pagesFetched: 11,
        upsertedCount: 22,
        skippedCount: 0,
        maxSyncedId: 200,
        denseBoundaryId: 164,
        headScanOffset: 22,
        headScanPreviousHeadId: 168,
        headScanTopId: 200,
        previousMaxSyncedId: 164,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origTdRwQuery = tdRwDb.query.bind(tdRwDb);
    const tdRwRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            tdRwReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origTdRwQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          tdRwFetches += 1;
          // Starting after first resumed head page (fetch 3), delete from tail so rewinds jump left toward 185..179
          if (tdRwFetches >= 3 && tdRwDataset.length > 10) {
            tdRwDataset.pop();
          }
          return {
            items: tdRwDataset.slice(offset, offset + limit),
            total: tdRwDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(tdRwRes.stoppedEarly).toBe(true);
    expect(tdRwRes.stoppedReason).toBe("incomplete");
    for (let liveId = 179; liveId <= 185; liveId += 1) {
      expect(tdRwDataset.some((g) => g.id === liveId)).toBe(true);
      expect(
        tdRwReconciled.some(
          (r) => r.min <= liveId && r.max >= liveId && !r.seen.includes(liveId)
        )
      ).toBe(false);
    }

    // - P1 #2: headDelta < 0 shifts pendingPrefixRanges left before persisting rewind checkpoint
    // so next run (with resumeDelta=0) still scans all 10 shifted galleries.
    const prShiftDataset: GalleryListItem[] = Array.from({ length: 50 }, (_, idx) =>
      makeGallery(150 - idx, { uploaded_images: 0, cover: null })
    ); // 150..101 (holes initially)
    for (let idx = 35; idx < 45; idx += 1) {
      prShiftDataset[idx] = makeGallery(150 - idx); // offsets [35..45) = IDs 115..106 are displayable!
    }
    for (let idx = 46; idx < 50; idx += 1) {
      prShiftDataset[idx] = makeGallery(150 - idx);
    }
    let prFetchIdx = 0;
    const prSynced: number[] = [];
    const { db: prBaseDb, cursorStore: prCursor } = createFakeDb({
      total: 50,
      denseCount: 4,
      startOffset: 46,
      maxSyncedId: 104,
      denseBoundaryId: 104,
      headMaxId: 105,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 46,
        startOffset: 46,
        total: 50,
        pagesFetched: 0,
        upsertedCount: 0,
        skippedCount: 0,
        maxSyncedId: 104,
        denseBoundaryId: 104,
        headScanOffset: 10,
        headScanPreviousHeadId: 105,
        headScanTopId: 150,
        pendingPrefixRanges: [[35, 45]],
        previousMaxSyncedId: 104,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origPrQuery = prBaseDb.query.bind(prBaseDb);
    const prDb: DbClient = {
      async query(sql: string, params: unknown[] = []) {
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          prSynced.push(...((params[0] as number[]) ?? []));
        }
        return origPrQuery(sql, params);
      },
    };
    const prRun1 = await syncGalleries(prDb, {
      mode: "incremental",
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        prFetchIdx += 1;
        // First 2 calls succeed (head probe + first page at offset 10), next 11 delete 1 item from head each
        if (prFetchIdx >= 3 && prFetchIdx <= 13) {
          prShiftDataset.shift();
        }
        return {
          items: prShiftDataset.slice(offset, offset + limit),
          total: prShiftDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(prRun1.stoppedEarly).toBe(true);
    const prSavedRange = (
      prCursor.get("galleries_cursor") as {
        checkpoint?: { pendingPrefixRanges?: Array<[number, number]> };
      }
    ).checkpoint?.pendingPrefixRanges?.[0];
    expect(prSavedRange).toEqual([24, 39]);

    const prRun2 = await syncGalleries(prDb, {
      mode: "incremental",
      batchSize: 10,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        return {
          items: prShiftDataset.slice(offset, offset + limit),
          total: prShiftDataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(prRun2.stoppedEarly).toBe(false);
    for (let id = 106; id <= 115; id += 1) {
      expect(prSynced).toContain(id);
    }

    // - P2 #1: Coalesced savedOffset===0 when prevTopId=40 was deleted still crosses 40 past adjusted startOffset=2 and deletes 40
    const coalDataset: GalleryListItem[] = [
      makeGallery(43),
      makeGallery(42),
      // 40 deleted upstream!
      makeGallery(39),
      makeGallery(38),
      makeGallery(37),
      makeGallery(36),
    ];
    const coalReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: coalBaseDb } = createFakeDb({
      total: 8,
      denseCount: 4,
      startOffset: 4,
      maxSyncedId: 39,
      denseBoundaryId: 39,
      headMaxId: 39,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 4,
        startOffset: 4,
        total: 8,
        pagesFetched: 1,
        upsertedCount: 2,
        skippedCount: 0,
        maxSyncedId: 40,
        denseBoundaryId: 39,
        headScanOffset: 2,
        headScanPreviousHeadId: 39,
        headScanTopId: 40,
        previousMaxSyncedId: 39,
        stoppedReason: "rate_limit",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origCoalQuery = coalBaseDb.query.bind(coalBaseDb);
    const coalRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            coalReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origCoalQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          return {
            items: coalDataset.slice(offset, offset + limit),
            total: coalDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(coalRes.stoppedEarly).toBe(false);
    expect(
      coalReconciled.some((r) => r.min <= 40 && r.max >= 40 && !r.seen.includes(40))
    ).toBe(true);

    // - P2 #2: Resume from headScanLastProcessedId=184 verifies overlap when 183 is deleted and page starts at [182, 181]
    const ovDataset: GalleryListItem[] = [
      makeGallery(190),
      makeGallery(189),
      makeGallery(185),
      makeGallery(184),
      // 183 deleted upstream!
      makeGallery(182),
      makeGallery(181),
      makeGallery(180),
      makeGallery(179),
    ];
    const ovReconciled: Array<{ min: number; max: number; seen: number[] }> = [];
    const { db: ovBaseDb } = createFakeDb({
      total: 8,
      denseCount: 2,
      startOffset: 6,
      maxSyncedId: 180,
      denseBoundaryId: 180,
      headMaxId: 180,
      checkpoint: {
        mode: "incremental",
        phase: "head",
        nextOffset: 6,
        startOffset: 6,
        total: 8,
        pagesFetched: 2,
        upsertedCount: 4,
        skippedCount: 0,
        maxSyncedId: 190,
        denseBoundaryId: 180,
        headScanOffset: 4,
        headScanPreviousHeadId: 180,
        headScanTopId: 190,
        headScanLastProcessedId: 184,
        previousMaxSyncedId: 180,
        stoppedReason: "incomplete",
        stoppedAt: "2026-10-05T00:00:00.000Z",
      },
    });
    const origOvQuery = ovBaseDb.query.bind(ovBaseDb);
    const ovRes = await syncGalleries(
      {
        async query(sql: string, params: unknown[] = []) {
          if (/UPDATE\s+galleries\s+AS\s+g[\s\S]*status\s*=\s*'deleted'/i.test(sql)) {
            ovReconciled.push({
              min: Number(params[0]),
              max: Number(params[1]),
              seen: (params[2] as number[]) ?? [],
            });
          }
          return origOvQuery(sql, params);
        },
      },
      {
        mode: "incremental",
        batchSize: 2,
        minDelayMs: 0,
        fetchJson: vi.fn(async (path: string) => {
          const url = new URL(path, "https://veil.ortlinde.com");
          const limit = Number(url.searchParams.get("limit") ?? "2");
          const offset = Number(url.searchParams.get("offset") ?? "0");
          return {
            items: ovDataset.slice(offset, offset + limit),
            total: ovDataset.length,
            offset,
            limit,
          };
        }),
      }
    );
    expect(ovRes.stoppedEarly).toBe(false);
    expect(
      ovReconciled.some((r) => r.min <= 183 && r.max >= 183 && !r.seen.includes(183))
    ).toBe(true);
  });
});
