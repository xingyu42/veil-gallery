import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { GalleryListItem } from "@/lib/types";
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
    expect(allParamsText.some((t) => t.includes("纯欲风写真 4k"))).toBe(true);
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

  it("aborts cleanly on upstream 429 rate limit without overwriting sync_state cursor", async () => {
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

    await expect(
      syncGalleries(db, {
        mode: "incremental",
        minDelayMs: 0,
        fetchJson,
      })
    ).rejects.toThrow("RATE_LIMIT");

    expect(cursorStore.get("galleries_cursor")).toEqual(initialCursor);
  });
});
