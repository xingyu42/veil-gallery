import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { GalleryDetail, ImageMeta } from "@/lib/types";
import {
  updateExistingEnrichmentFromDetail,
  upsertGalleryEnrichmentFromDetail,
  upsertGalleryEnrichmentFromImageMeta,
} from "@/lib/search-enrichment";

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
  it("upserts Gallery Enrichment from detail, stripping duplicate and redundant title tags and setting enriched_at", async () => {
    const { db, queries } = createSpyDb();
    const detail = makeDetail();

    const ok = await upsertGalleryEnrichmentFromDetail(detail, db);

    expect(ok).toBe(true);
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(sql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i);
    expect(sql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+NOW\(\)/i
    );
    expect(sql).toMatch(/WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+EXCLUDED\.title/i);
    expect(sql).toMatch(/galleries\.enriched_at\s+IS\s+NULL\s+OR\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at/i);
    expect(sql).toMatch(/EXCLUDED\.updated_at\s*>\s*galleries\.updated_at/i);
    expect(sql).toMatch(/THEN\s+EXCLUDED\.uploaded_images/i);
    expect(sql).toMatch(/THEN\s+EXCLUDED\.image_count/i);

    // Raw display title preserved; search_title normalized; redundant title tags stripped; tags deduplicated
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
  });

  it("idempotently upserts an orphan Displayable Gallery from ImageMeta without clobbering existing summary fields", async () => {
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

    const ok = await upsertGalleryEnrichmentFromImageMeta(meta, db);

    expect(ok).toBe(true);
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).toMatch(/INSERT\s+INTO\s+galleries/i);
    expect(sql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i);
    // Partial ImageMeta never sets enriched_at (preserves existing enrichment timestamp)
    expect(sql).not.toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(sql).toMatch(/enriched_at\s*=\s*galleries\.enriched_at/i);
    // Preserve existing gallery summary cover/counts on conflict (do not inflate uploaded_images from image_count)
    expect(sql).toMatch(/COALESCE\(\s*galleries\.cover_image_id/i);
    expect(sql).toMatch(/uploaded_images\s*=\s*galleries\.uploaded_images/i);
    expect(sql).not.toMatch(/GREATEST\(\s*galleries\.uploaded_images/i);
    expect(sql).toMatch(/WHEN\s+galleries\.enriched_at\s+IS\s+NOT\s+NULL\s+THEN\s+galleries\.tags/i);
    expect(sql).toMatch(/WHEN\s+galleries\.enriched_at\s+IS\s+NOT\s+NULL\s+THEN\s+galleries\.search_tags/i);
    expect(sql).toMatch(/unnest\(\s*galleries\.tags\s*\|\|\s*EXCLUDED\.tags\s*\)/i);
    expect(sql).toMatch(/regexp_split_to_table/i);

    expect(params).toContain(999);
    expect(params).toContain(88801);
    expect(params).toContain("xiuren 秀人网 no 12345 模特 杨晨晨");
    expect(params).toContain("杨晨晨");
    expect(params).toContain("Yang Chenchen");
    expect(params).toContain("黑丝 御姐");
    const tagsParam = params.find((p) => Array.isArray(p)) as string[];
    expect(tagsParam).toEqual([
      "[XiuRen秀人网] No.12345 模特@杨晨晨 (80P)",
      "黑丝",
      "御姐",
    ]);
  });

  it("leaves enriched_at NULL/unchanged and uses lower bound 1 for summary-only ImageMeta", async () => {
    const { db, queries } = createSpyDb();
    const ok = await upsertGalleryEnrichmentFromImageMeta(
      {
        id: 77701,
        width: 1200,
        height: 1800,
        orientation: "portrait",
        gallery: {
          id: 777,
          title: "Summary Only Gallery (50P)",
          category: "Cosplay",
          image_count: 50,
        },
        tags: ["Summary Only Gallery (50P)"],
      },
      db
    );

    expect(ok).toBe(true);
    expect(queries).toHaveLength(1);
    const { sql, params } = queries[0]!;
    expect(sql).not.toMatch(/enriched_at\s*=\s*NOW\(\)/i);
    expect(sql).toMatch(/enriched_at\s*=\s*galleries\.enriched_at/i);
    expect(sql).toMatch(/uploaded_images\s*=\s*galleries\.uploaded_images/i);
    // image_count=50 ($7), uploaded_images=1 ($8), provisional updatedAt ($15) when gallery.updated_at is omitted
    expect(params[6]).toBe(50);
    expect(params[7]).toBe(1);
    expect(params[14]).toBe("1970-01-01T00:00:00.000Z");
  });

  it("fails open when db is null, db throws, or gallery is non-displayable", async () => {
    const detail = makeDetail();
    expect(await upsertGalleryEnrichmentFromDetail(detail, null)).toBe(false);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failingDb: DbClient = {
      query: vi.fn().mockRejectedValue(new Error("connection timeout")),
    };

    await expect(
      upsertGalleryEnrichmentFromDetail(detail, failingDb)
    ).resolves.toBe(false);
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
    // Authoritative uploaded_images: 0 with timestamp executes ONLY version-gated delisting UPDATE (no INSERT);
    // without updated_at online, preserves existing display state (0 writes).
    expect(
      await upsertGalleryEnrichmentFromDetail(
        makeDetail({ uploaded_images: 0, cover: null, cover_image_id: undefined, images: [] }),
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
          images: [],
        }),
        db
      )
    ).toBe(false);
    expect(queries).toHaveLength(0);

    queries.length = 0;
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
    expect(
      await upsertGalleryEnrichmentFromDetail(
        makeDetail({
          uploaded_images: undefined,
          cover: null,
          cover_image_id: undefined,
          images: [
            {
              id: 7001,
              sort_order: 1,
              width: 800,
              height: 1200,
              orientation: "portrait",
              status: "active",
              uploaded: false,
            },
            {
              id: 7002,
              sort_order: 2,
              width: 800,
              height: 1200,
              orientation: "portrait",
              status: "deleted",
              uploaded: true,
            },
          ],
        }),
        db
      )
    ).toBe(false);
    expect(queries).toHaveLength(0);

    // Falls back strictly to active+uploaded images when explicit uploaded_images & cover are omitted
    expect(
      await upsertGalleryEnrichmentFromDetail(
        makeDetail({
          uploaded_images: undefined,
          cover: null,
          cover_image_id: undefined,
          images: [
            { id: 8001, sort_order: 1, width: 800, height: 1200, orientation: "portrait", status: "active", uploaded: false },
            { id: 8002, sort_order: 2, width: 800, height: 1200, orientation: "portrait", status: "active", uploaded: true },
            { id: 8003, sort_order: 3, width: 800, height: 1200, orientation: "portrait", status: "active", uploaded: true },
          ],
        }),
        db
      )
    ).toBe(true);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.params[7]).toBe(2); // uploaded_images from availableImages
    expect(queries[0]!.params[9]).toBe(8002); // cover_image_id from first usable image
    expect(queries[0]!.sql).toMatch(/GREATEST\(\s*galleries\.uploaded_images,\s*EXCLUDED\.uploaded_images\s*\)/i);
  });

  it("gates enriched_at by EXCLUDED.updated_at, clears explicit null model/time, and blocks ImageMeta revival", async () => {
    const { db, queries } = createSpyDb();
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({
        id: 88,
        model_name: null,
        model_name_cn: null,
        release_time: null,
        uploaded_images: undefined,
        images: [
          {
            id: 9001,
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
    const detailSql = queries[0]!.sql;
    expect(detailSql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+NOW\(\)\s+ELSE\s+galleries\.enriched_at\s+END/i
    );
    expect(detailSql).toMatch(
      /model_name\s*=\s*CASE\s+WHEN\s+EXCLUDED\.updated_at\s*>=\s*galleries\.updated_at\s+THEN\s+EXCLUDED\.model_name/i
    );
    expect(detailSql).toMatch(
      /uploaded_images\s*=\s*CASE[\s\S]*THEN\s+GREATEST\(\s*galleries\.uploaded_images,\s*EXCLUDED\.uploaded_images\s*\)/i
    );
    expect(detailSql).toMatch(
      /ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE[\s\S]*WHERE\s*\(\s*galleries\.enriched_at\s+IS\s+NULL\s+OR\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at/i
    );

    await upsertGalleryEnrichmentFromImageMeta(
      {
        id: 9101,
        width: 800,
        height: 1200,
        orientation: "portrait",
        gallery: {
          id: 89,
          title: "Partial Meta",
          uploaded_images: 12,
        },
      },
      db
    );
    expect(queries).toHaveLength(2);
    const metaSql = queries[1]!.sql;
    expect(metaSql).toMatch(/uploaded_images\s*=\s*galleries\.uploaded_images/i);
    expect(metaSql).toMatch(
      /image_count\s*=\s*CASE\s+WHEN\s+\(galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\)\s+AND\s+galleries\.image_count\s*<=\s*0/i
    );
    expect(metaSql).toMatch(
      /cover_image_id\s*=\s*CASE\s+WHEN\s+\(galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\)/i
    );

    // ImageMeta without explicit counts & with model fields protects enriched rows and known image_count
    queries.length = 0;
    await upsertGalleryEnrichmentFromImageMeta(
      {
        id: 9201,
        width: 800,
        height: 1200,
        orientation: "portrait",
        gallery: {
          id: 90,
          title: "Timestamped Meta Without Counts",
          updated_at: "2026-11-01T00:00:00.000Z",
        },
        model_name: "Stale Model",
        model_name_cn: "旧模特",
        release_time: "2026-10-01T00:00:00.000Z",
      },
      db
    );
    expect(queries).toHaveLength(1);
    const metaGuardSql = queries[0]!.sql;
    expect(metaGuardSql).not.toMatch(/WHEN\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at[\s\S]*THEN\s+EXCLUDED\.image_count/i);
    expect(metaGuardSql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+\(galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\)\s+AND\s+EXCLUDED\.updated_at\s*>\s*galleries\.updated_at\s+THEN\s+NULL\s+ELSE\s+galleries\.enriched_at\s+END/i
    );
    expect(metaGuardSql).toMatch(
      /updated_at\s*=\s*CASE\s+WHEN\s+\(galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\)\s+THEN\s+GREATEST\(galleries\.updated_at,\s*EXCLUDED\.updated_at\)/i
    );
    expect(metaGuardSql).toMatch(
      /cover_width\s*=\s*CASE[\s\S]*galleries\.cover_image_id\s+IS\s+NULL\s+OR\s+galleries\.cover_image_id\s*=\s*EXCLUDED\.cover_image_id/i
    );
    expect(metaGuardSql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE[\s\S]*WHERE\s*\(galleries\.uploaded_images\s*>\s*0\s+AND\s+galleries\.cover_image_id\s+IS\s+NOT\s+NULL\)/i);
    expect(metaGuardSql).toMatch(/model_name\s*=\s*CASE\s+WHEN\s+galleries\.enriched_at\s+IS\s+NOT\s+NULL\s+THEN\s+galleries\.model_name/i);
    expect(metaGuardSql).toMatch(/model_name_cn\s*=\s*CASE\s+WHEN\s+galleries\.enriched_at\s+IS\s+NOT\s+NULL\s+THEN\s+galleries\.model_name_cn/i);
    expect(metaGuardSql).toMatch(/release_time\s*=\s*CASE\s+WHEN\s+galleries\.enriched_at\s+IS\s+NOT\s+NULL\s+THEN\s+galleries\.release_time/i);

    // Non-authoritative Detail (omitted uploaded_images/image_count/cover) never shrinks higher known counts
    // and never overwrites an existing list-sync formal cover_image_id with inferred first page image
    queries.length = 0;
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({
        id: 91,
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
    expect(queries[0]!.sql).toMatch(/uploaded_images\s*=\s*CASE[\s\S]*THEN\s+GREATEST\(galleries\.uploaded_images,\s*EXCLUDED\.uploaded_images\)/i);
    expect(queries[0]!.sql).toMatch(/image_count\s*=\s*CASE[\s\S]*THEN\s+GREATEST\(galleries\.image_count,\s*EXCLUDED\.image_count\)/i);
    expect(queries[0]!.sql).toMatch(
      /cover_image_id\s*=\s*CASE[\s\S]*COALESCE\(galleries\.cover_image_id,\s*EXCLUDED\.cover_image_id\)/i
    );

    queries.length = 0;
    await updateExistingEnrichmentFromDetail(makeDetail({ id: 92 }), db);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(
      /enriched_at\s*=\s*CASE\s+WHEN\s+\(\$11::timestamptz\s+IS\s+NOT\s+NULL\s+AND\s+\(updated_at\s+IS\s+NULL\s+OR\s+\$11::timestamptz\s*>=\s*updated_at\)\)\s+THEN\s+NOW\(\)\s+WHEN\s+\(\$11::timestamptz\s+IS\s+NULL\s+AND\s+enriched_at\s+IS\s+NULL\)\s+THEN\s+NOW\(\)\s+ELSE\s+enriched_at\s+END/i
    );

    // P2: Versionless (updated_at: undefined) partial detail preserves empty string title and must NOT overwrite already-enriched fields
    queries.length = 0;
    await updateExistingEnrichmentFromDetail(
      makeDetail({ id: 920, title: "", updated_at: undefined }),
      db
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]!.params[1]).toBeNull();
    expect(queries[0]!.params[10]).toBeNull();
    expect(queries[0]!.sql).toMatch(
      /WHEN\s+\$2::text\s+IS\s+NOT\s+NULL\s+AND\s+NULLIF\(title,\s*''\)\s+IS\s+NULL\s+THEN\s+\$2\s+ELSE\s+title/i
    );
    expect(queries[0]!.sql).toMatch(
      /tags\s*=\s*CASE\s+WHEN\s+\(\(\$11::timestamptz\s+IS\s+NOT\s+NULL[\s\S]*\)\s+OR\s+\(\$11::timestamptz\s+IS\s+NULL\s+AND\s+enriched_at\s+IS\s+NULL\)\)/i
    );
    expect(queries[0]!.sql).toMatch(
      /WHERE\s+id\s*=\s*\$1[\s\S]*AND\s+\({2,3}\$11::timestamptz\s+IS\s+NOT\s+NULL[\s\S]*\)\s+OR\s+\(\$11::timestamptz\s+IS\s+NULL\s+AND\s+enriched_at\s+IS\s+NULL\)\)\)\s+RETURNING\s+id/i
    );

    // Detail omitting updated_at must NOT stamp fake NOW() as updated_at or advance/revive display state
    queries.length = 0;
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({ id: 93, updated_at: undefined }),
      db
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]!.params[14]).toBe("1970-01-01T00:00:00.000Z");
    expect(queries[0]!.sql).toMatch(/updated_at\s*=\s*galleries\.updated_at/i);
    expect(queries[0]!.sql).not.toMatch(/GREATEST\(\s*galleries\.updated_at/i);
    expect(queries[0]!.sql).toMatch(
      /WHEN\s+FALSE\s+THEN\s+EXCLUDED\.title/i
    );

    // P2: Replacing cover_image_id without cover object clears stale cover dimensions instead of COALESCE
    queries.length = 0;
    await upsertGalleryEnrichmentFromDetail(
      makeDetail({ id: 94, cover: null, cover_image_id: 9494 }),
      db
    );
    expect(queries[0]!.sql).toMatch(
      /WHEN\s+galleries\.cover_image_id\s+IS\s+NOT\s+DISTINCT\s+FROM\s+EXCLUDED\.cover_image_id\s+THEN\s+COALESCE\(EXCLUDED\.cover_width,\s*galleries\.cover_width\)\s+ELSE\s+EXCLUDED\.cover_width/i
    );
    expect(metaGuardSql).toMatch(/EXISTS\s*\([\s\S]*unnest\(EXCLUDED\.tags\)[\s\S]*NOT\s+EXISTS/i);
  });
});
