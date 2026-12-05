import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import {
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
  upsertGalleryEnrichmentFromImageMeta,
} from "@/lib/search-enrichment";
import type { GalleryDetail, ImageMeta } from "@/lib/types";

function makeDetail(overrides: Partial<GalleryDetail> = {}): GalleryDetail {
  return {
    id: 447,
    title: "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
    series_number: "Vol.447",
    category: "XingYan星颜社",
    image_count: 70,
    uploaded_images: 70,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: 9001,
      width: 1200,
      height: 1800,
      orientation: "portrait",
    },
    model_name: " Hoshilily ",
    model_name_cn: " 星之迟迟 ",
    release_time: "2026-10-09T00:00:00.000Z",
    tags: [
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
      "丝袜",
      " 丝袜 ",
      "Cosplay",
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily",
      "白丝",
    ],
    images: [],
    ...overrides,
  };
}

function createSpyDb(impl?: (sql: string, params: unknown[]) => Promise<DbRow[]>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db: DbClient = {
    async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
      queries.push({ sql, params });
      if (impl) return impl(sql, params);
      return [];
    },
  };
  return { db, queries };
}

describe("search-enrichment", () => {
  it("upserts authoritative Gallery Enrichment from detail with normalized tags, version guard, and omitted-field handling", async () => {
    const { db, queries } = createSpyDb();
    const detail = makeDetail();

    expect(await upsertGalleryEnrichmentFromDetail(detail, db)).toBe(true);
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(sql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i);
    expect(sql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+NOW\(\)/i
    );
    expect(sql).toMatch(
      /WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+EXCLUDED\.title/i
    );
    expect(sql).toMatch(
      /WHERE\s+galleries\.enriched_at\s+IS\s+NULL\s+OR\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at/i
    );

    expect(params).toContain(447);
    expect(params).toContain(detail.title);
    expect(params).toContain("xingyan 星颜社 vol 447 coser 星之迟迟 hoshilily");
    expect(params).toContain("Hoshilily");
    expect(params).toContain("星之迟迟");
    expect(params).toContain("2026-10-09T00:00:00.000Z");
    const tagsParam = params.find((p) => Array.isArray(p)) as string[];
    expect(tagsParam).toEqual([
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
      "丝袜",
      "Cosplay",
      "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily",
      "白丝",
    ]);
    expect(params).toContain("丝袜 cosplay 白丝");

    // Non-authoritative counts/cover fall back to GREATEST / preserving galleries.cover_image_id
    queries.length = 0;
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({
        id: 91,
        model_name: null,
        cover: null,
        cover_image_id: undefined,
        uploaded_images: undefined,
        image_count: undefined,
        images: [
          {
            id: 9301,
            sort_order: 1,
            width: 800,
            height: 1200,
            orientation: "portrait",
            status: "active",
            uploaded: true,
          },
        ],
      }),
      db
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /GREATEST\(\s*galleries\.uploaded_images,\s*EXCLUDED\.uploaded_images\s*\)/i
    );
    expect(queries[0]!.sql).toMatch(
      /GREATEST\(\s*galleries\.image_count,\s*EXCLUDED\.image_count\s*\)/i
    );
    expect(queries[0]!.sql).toMatch(
      /COALESCE\(\s*galleries\.cover_image_id,\s*EXCLUDED\.cover_image_id\s*\)/i
    );

    // Detail without updated_at does not stamp fake updated_at or advance display state
    queries.length = 0;
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({ id: 93, updated_at: undefined }),
      db
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]!.params[14]).toBe("1970-01-01T00:00:00.000Z");
    expect(queries[0]!.sql).toMatch(/updated_at\s*=\s*galleries\.updated_at/i);
    expect(queries[0]!.sql).not.toMatch(/GREATEST\(\s*galleries\.updated_at/i);
  });

  it("upserts orphan galleries from ImageMeta using simple fill-missing COALESCE rules without reviving delisted or overwriting enriched rows", async () => {
    const { db, queries } = createSpyDb();
    const meta: ImageMeta = {
      id: 88801,
      width: 1000,
      height: 1500,
      orientation: "portrait",
      gallery: {
        id: 999,
        title: "[XiuRen秀人网] No.12345 模特@杨晨晨 (80P)",
        category: "XiuRen秀人网",
        image_count: 80,
      },
      model_name_cn: "杨晨晨",
      model_name: "Yang Chenchen",
      release_time: "2026-10-12T00:00:00.000Z",
      tags: [
        "[XiuRen秀人网] No.12345 模特@杨晨晨 (80P)",
        "黑丝",
        " 黑丝 ",
        "御姐",
      ],
    };

    expect(await upsertGalleryEnrichmentFromImageMeta(meta, db)).toBe(true);
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(sql).not.toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(sql).toMatch(/enriched_at\s*=\s*galleries\.enriched_at/i);
    expect(sql).toMatch(/uploaded_images\s*=\s*galleries\.uploaded_images/i);
    expect(sql).toMatch(/COALESCE\(\s*galleries\.model_name,\s*EXCLUDED\.model_name\s*\)/i);
    expect(sql).toMatch(
      /tags\s*=\s*CASE\s+WHEN\s+cardinality\(\s*galleries\.tags\s*\)\s*=\s*0\s+THEN\s+EXCLUDED\.tags/i
    );
    expect(sql).toMatch(
      /WHERE\s+galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\s+AND\s+galleries\.enriched_at\s+IS\s+NULL/i
    );
    // Single clean SQL path without inline regexp_split_to_table tag merging
    expect(sql).not.toMatch(/regexp_split_to_table/i);

    expect(params[6]).toBe(80); // image_count
    expect(params[7]).toBe(1); // lower-bound uploaded_images when summary-only
    expect(params[14]).toBe("1970-01-01T00:00:00.000Z");
    expect(params).toContain("xiuren 秀人网 no 12345 模特 杨晨晨");
    expect(params).toContain("黑丝 御姐");
  });

  it("fails open when db is null or fails, and delists authoritative zero-upload galleries", async () => {
    const detail = makeDetail();
    expect(await upsertGalleryEnrichmentFromDetail(detail, null)).toBe(false);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failingDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("connection timeout")),
    };

    await expect(upsertGalleryEnrichmentFromDetail(detail, failingDb)).resolves.toBe(
      false
    );
    await expect(
      upsertGalleryEnrichmentFromImageMeta(
        {
          id: 500,
          width: 800,
          height: 1200,
          orientation: "portrait",
          gallery: { id: 50, title: "Orphan Gallery" },
          tags: ["丝袜"],
        },
        failingDb
      )
    ).resolves.toBe(false);
    await expect(
      upsertGalleryEnrichmentFromDetail(detail, failingDb, {
        throwOnDbError: true,
      })
    ).rejects.toThrow("connection timeout");
    expect(warnSpy).toHaveBeenCalledTimes(2);
    warnSpy.mockRestore();

    const { db, queries } = createSpyDb();
    expect(
      await upsertGalleryEnrichmentFromDetail(
        makeDetail({ uploaded_images: 0, cover: null, cover_image_id: undefined }),
        db
      )
    ).toBe(false);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/^UPDATE\s+galleries/i);
    expect(queries[0]!.sql).toMatch(/enriched_at\s*=\s*NULL/i);
    expect(queries[0]!.sql).toMatch(/\$5::timestamptz\s*>=\s*updated_at/i);

    queries.length = 0;
    expect(
      await upsertGalleryEnrichmentFromDetail(
        makeDetail({
          uploaded_images: 0,
          updated_at: undefined,
          cover: null,
          cover_image_id: undefined,
        }),
        db
      )
    ).toBe(false);
    expect(queries).toHaveLength(0);

    expect(
      await upsertGalleryEnrichmentFromImageMeta(
        {
          id: 501,
          width: 800,
          height: 1200,
          orientation: "portrait",
          gallery: { id: 51, title: "Placeholder", uploaded_images: 0 },
        },
        db
      )
    ).toBe(false);
    expect(queries).toHaveLength(0);
  });

  it("updates metadata on existing displayable rows cleanly while guarding stale and versionless updates", async () => {
    const { db, queries } = createSpyDb(async () => [{ id: 92 }]);

    expect(await updateExistingEnrichmentFromDetail(makeDetail({ id: 92 }), db)).toBe(
      true
    );
    expect(queries).toHaveLength(1);
    const { sql } = queries[0]!;
    expect(sql).toMatch(/WHERE\s+id\s*=\s*\$1\s+AND\s+uploaded_images\s*>\s*0\s+AND\s+cover_image_id\s+IS\s+NOT\s+NULL/i);
    expect(sql).toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(sql).toMatch(/\$11::timestamptz\s*>=\s*updated_at/i);
    expect(sql).toMatch(/\$11::timestamptz\s+IS\s+NULL\s+AND\s+enriched_at\s+IS\s+NULL/i);
    expect(sql).toMatch(/RETURNING\s+id/i);

    // Blank title and omitted timestamp pass nulls cleanly
    queries.length = 0;
    await updateExistingEnrichmentFromDetail(
      makeDetail({ id: 920, title: "", updated_at: undefined }),
      db
    );
    expect(queries[0]!.params[1]).toBeNull();
    expect(queries[0]!.params[10]).toBeNull();
  });

  it("preserves hidden_at across detail and image-meta enrichment writes", async () => {
    const { db, queries } = createSpyDb(async () => [{ id: 447 }]);

    await upsertGalleryEnrichmentFromDetail(makeDetail({ id: 447 }), db);
    await upsertGalleryEnrichmentFromImageMeta(
      {
        id: 501,
        width: 800,
        height: 1200,
        orientation: "portrait",
        gallery: { id: 447, title: "Title", uploaded_images: 10 },
      },
      db
    );
    await updateExistingEnrichmentFromDetail(makeDetail({ id: 447 }), db);

    expect(queries).toHaveLength(3);
    for (const q of queries) {
      expect(q.sql).not.toMatch(/\bhidden_at\b/i);
    }
  });
});
