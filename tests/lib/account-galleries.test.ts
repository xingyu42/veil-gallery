import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { GalleryDetail } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getGallery: vi.fn(),
  upsertGalleryEnrichmentFromDetail: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/server")>();
  return { ...original, after: mocks.after };
});

vi.mock("@/lib/api", () => ({
  getGallery: mocks.getGallery,
}));

vi.mock("@/lib/search-enrichment", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/search-enrichment")>();
  return {
    ...original,
    upsertGalleryEnrichmentFromDetail: mocks.upsertGalleryEnrichmentFromDetail,
  };
});

import {
  mapJoinedGalleryRow,
  scheduleMissingGalleriesEnrichment,
  scheduleMissingGalleryEnrichment,
} from "@/lib/account-galleries";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("account-galleries", () => {
  it("maps joined galleries rows to full GalleryListItem and falls back minimally when missing", () => {
    const full = mapJoinedGalleryRow({
      gallery_id: 447,
      id: 447,
      title: "[XingYan] Vol.447 Model",
      series_number: "Vol.447",
      category: "XingYan",
      image_count: 70,
      uploaded_images: 68,
      status: "ready",
      updated_at: new Date("2026-10-10T12:00:00.000Z"),
      cover_image_id: 9001,
      cover_width: 1200,
      cover_height: 1800,
      cover_orientation: "portrait",
      cover_file_name: "001.jpg",
    });

    expect(full).toEqual({
      id: 447,
      title: "[XingYan] Vol.447 Model",
      series_number: "Vol.447",
      category: "XingYan",
      image_count: 70,
      uploaded_images: 68,
      status: "ready",
      updated_at: "2026-10-10T12:00:00.000Z",
      cover: {
        image_id: 9001,
        width: 1200,
        height: 1800,
        orientation: "portrait",
        file_name: "001.jpg",
      },
    });

    const minimal = mapJoinedGalleryRow({
      gallery_id: 888,
      id: null,
      title: null,
      cover_image_id: null,
    });

    expect(minimal).toEqual({
      id: 888,
      title: "图集 #888",
      series_number: null,
      category: null,
      image_count: 0,
      uploaded_images: 0,
      status: "ready",
      updated_at: "",
      cover: null,
    });
  });

  it("skips after() enrichment when gallery already exists in galleries", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        queries.push({ sql, params });
        return [{ exists: 1 }];
      },
    };

    await scheduleMissingGalleryEnrichment(db, 447);

    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/SELECT\s+1\s+FROM\s+galleries\s+WHERE\s+id\s*=\s*\$1\s+LIMIT\s+1/i);
    expect(queries[0]!.params).toEqual([447]);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("schedules after() server-side enrichment when gallery is absent and fails open on errors", async () => {
    const detail: GalleryDetail = {
      id: 555,
      title: "Server Fetched Title",
      series_number: null,
      category: "Cat",
      image_count: 20,
      uploaded_images: 20,
      status: "ready",
      updated_at: "2026-10-12T00:00:00.000Z",
      cover: {
        image_id: 1234,
        width: 800,
        height: 1200,
        orientation: "portrait",
      },
      tags: [],
      images: [],
    };
    mocks.getGallery.mockResolvedValue(detail);
    mocks.upsertGalleryEnrichmentFromDetail.mockResolvedValue(true);

    const db: DbClient = {
      async query(): Promise<DbRow[]> {
        return [];
      },
    };

    await scheduleMissingGalleryEnrichment(db, 555);
    expect(mocks.after).toHaveBeenCalledTimes(1);

    const task = mocks.after.mock.calls[0]![0] as () => Promise<void>;
    await task();

    expect(mocks.getGallery).toHaveBeenCalledWith("555");
    expect(mocks.upsertGalleryEnrichmentFromDetail).toHaveBeenCalledWith(detail, db);

    // Fail-open when DB check rejects
    const failingDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("db down")),
    };
    await expect(
      scheduleMissingGalleryEnrichment(failingDb, 556)
    ).resolves.toBeUndefined();

    // Fail-open when getGallery rejects inside after()
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getGallery.mockRejectedValueOnce(new Error("upstream 404"));
    await scheduleMissingGalleryEnrichment(db, 557);
    const failTask = mocks.after.mock.calls[1]![0] as () => Promise<void>;
    await expect(failTask()).resolves.toBeUndefined();
    warnSpy.mockRestore();
  });

  it("schedules bounded, deduplicated after() enrichment for list rows where row.id == null without extra SELECT queries", async () => {
    const db: DbClient = {
      query: vi.fn(),
    };

    // All rows present -> zero after() tasks
    scheduleMissingGalleriesEnrichment(db, [
      { gallery_id: 447, id: 447 },
      { gallery_id: 448, id: 448 },
    ]);
    expect(mocks.after).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();

    const detail: GalleryDetail = {
      id: 555,
      title: "Server Fetched Title",
      series_number: null,
      category: "Cat",
      image_count: 20,
      uploaded_images: 20,
      status: "ready",
      updated_at: "2026-10-12T00:00:00.000Z",
      cover: {
        image_id: 1234,
        width: 800,
        height: 1200,
        orientation: "portrait",
      },
      tags: [],
      images: [],
    };
    mocks.getGallery.mockResolvedValue(detail);
    mocks.upsertGalleryEnrichmentFromDetail.mockResolvedValue(true);

    // Duplicate missing IDs, invalid IDs, existing ID, and 6 distinct missing IDs -> capped at 5
    scheduleMissingGalleriesEnrichment(db, [
      { gallery_id: 100, id: 100 },
      { gallery_id: 0, id: null },
      { gallery_id: -3, id: null },
      { gallery_id: 555, id: null },
      { gallery_id: 555, id: undefined },
      { gallery_id: 556, id: null },
      { gallery_id: 557, id: null },
      { gallery_id: 558, id: null },
      { gallery_id: 559, id: null },
      { gallery_id: 560, id: null },
    ]);

    expect(db.query).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(5);

    for (const call of mocks.after.mock.calls) {
      const task = call[0] as () => Promise<void>;
      await task();
    }
    expect(mocks.getGallery.mock.calls.map((c) => c[0])).toEqual([
      "555",
      "556",
      "557",
      "558",
      "559",
    ]);
    expect(mocks.upsertGalleryEnrichmentFromDetail).toHaveBeenCalledTimes(5);
  });
});
