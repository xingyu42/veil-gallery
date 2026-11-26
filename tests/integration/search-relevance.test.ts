import { randomUUID } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import type { DbRow } from "@/lib/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DbClient } from "@/lib/db";
import { matchSearchCategories } from "@/lib/search-categories";
import { cleanGalleryTags } from "@/lib/search-enrichment";
import { searchGalleries } from "@/lib/search-galleries";
import {
  normalizeSearchTags,
  normalizeSearchText,
  normalizeSearchTitle,
} from "@/lib/search-normalize";
import { ensureSearchSchema, type SearchCapabilities } from "@/lib/search-schema";
import { searchMatchedTags } from "@/lib/search-tags";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

interface SeedGallery {
  id: number;
  title: string;
  category: string | null;
  image_count: number;
  uploaded_images: number;
  cover_image_id: number | null;
  updated_at: string;
  model_name?: string | null;
  model_name_cn?: string | null;
  tags?: string[];
  enriched?: boolean;
}

interface SeedTag {
  id: number;
  name: string;
  gallery_count: number;
}

const SEED_GALLERIES: SeedGallery[] = [
  {
    id: 900_001,
    title: "Coser@星之迟迟Hoshilily – 蔚蓝档案-早濑优香体操服 (70P – 1V)",
    category: "Cosplay",
    image_count: 70,
    uploaded_images: 70,
    cover_image_id: 9_000_001,
    updated_at: "2026-10-10T10:00:00.000Z",
    model_name: "Hoshilily",
    model_name_cn: "星之迟迟",
    tags: ["蔚蓝档案", "早濑优香", "体操服", "Cosplay", "白丝"],
    enriched: true,
  },
  {
    id: 900_002,
    title: "XingYan星颜社 Vol.447 Li Li Sha (77P)",
    category: "XingYan星颜社",
    image_count: 77,
    uploaded_images: 77,
    cover_image_id: 9_000_002,
    updated_at: "2026-10-09T10:00:00.000Z",
    model_name: "Li Li Sha",
    model_name_cn: "李丽莎",
    tags: ["丝袜", "御姐"],
    enriched: true,
  },
  {
    id: 900_003,
    title: "XiuRen秀人网 李丽莎 复古旗袍 (50P)",
    category: "XiuRen秀人网",
    image_count: 50,
    uploaded_images: 50,
    cover_image_id: 9_000_003,
    updated_at: "2026-10-08T10:00:00.000Z",
  },
  {
    id: 900_004,
    title: "[XiuRen秀人网] No.10012 萌芽 开裆丝袜OL (65P)",
    category: "XiuRen秀人网",
    image_count: 65,
    uploaded_images: 65,
    cover_image_id: 9_000_004,
    updated_at: "2026-10-12T10:00:00.000Z",
  },
  {
    id: 900_005,
    title: "MyGirl美媛馆 Vol.510 夢幻黑絲秘書 (45P)",
    category: "MyGirl美媛馆",
    image_count: 45,
    uploaded_images: 45,
    cover_image_id: 9_000_005,
    updated_at: "2026-10-07T10:00:00.000Z",
    model_name: "Meng Huan",
    model_name_cn: "梦幻",
    tags: ["黑絲", "OL"],
    enriched: true,
  },
  {
    id: 900_006,
    title: "Asuka 明日香 EVA战斗服 Cosplay (55P)",
    category: "Cosplay",
    image_count: 55,
    uploaded_images: 55,
    cover_image_id: 9_000_006,
    updated_at: "2026-10-06T10:00:00.000Z",
  },
  {
    id: 900_007,
    title: "YiTuYu Li Li Sha Vol.10 (60P)",
    category: "YiTuYu",
    image_count: 60,
    uploaded_images: 60,
    cover_image_id: 9_000_007,
    updated_at: "2026-10-11T10:00:00.000Z",
  },
  {
    id: 900_008,
    title: "XingYan星颜社 Vol.448 校园日常 (80P)",
    category: "XingYan星颜社",
    image_count: 80,
    uploaded_images: 80,
    cover_image_id: 9_000_008,
    updated_at: "2026-10-13T10:00:00.000Z",
    tags: ["校园", "丝袜"],
    enriched: true,
  },
  {
    id: 900_009,
    title: "MFStar模范学院 Vol.70 纯欲白丝少女 (40P)",
    category: "MFStar模范学院",
    image_count: 40,
    uploaded_images: 40,
    cover_image_id: 9_000_009,
    updated_at: "2026-10-05T10:00:00.000Z",
  },
  {
    id: 900_010,
    title: "Hoshilily 白丝 主题摄影 (30P)",
    category: "私房",
    image_count: 30,
    uploaded_images: 30,
    cover_image_id: 9_000_010,
    updated_at: "2026-10-04T10:00:00.000Z",
    model_name: "Other Model",
    model_name_cn: "其他模特",
    tags: ["白丝", "Cosplay", "丝袜"],
    enriched: true,
  },
  {
    id: 900_011,
    title: "日常清新写真集 (35P)",
    category: "白丝",
    image_count: 35,
    uploaded_images: 35,
    cover_image_id: 9_000_011,
    updated_at: "2026-10-03T10:00:00.000Z",
    tags: ["白丝"],
    enriched: true,
  },
  {
    id: 900_012,
    title: "校园社团纪念册 (25P)",
    category: "私房",
    image_count: 25,
    uploaded_images: 25,
    cover_image_id: 9_000_012,
    updated_at: "2026-10-02T10:00:00.000Z",
    tags: ["白丝"],
    enriched: true,
  },
  {
    id: 900_013,
    title: "纯色 氛围 白丝 幻想 (28P)",
    category: "私房",
    image_count: 28,
    uploaded_images: 28,
    cover_image_id: 9_000_013,
    updated_at: "2026-10-01T10:00:00.000Z",
  },
  {
    id: 900_014,
    title: "XingYan星颜社 Vol.449 甜美私房 (90P)",
    category: "XingYan星颜社",
    image_count: 90,
    uploaded_images: 90,
    cover_image_id: 9_000_014,
    updated_at: "2026-10-14T10:00:00.000Z",
    model_name: "Tian Mei",
    model_name_cn: "白丝",
    tags: ["丝袜"],
    enriched: true,
  },
  {
    id: 900_015,
    title: "分类专属测试图集 (22P)",
    category: "白丝",
    image_count: 22,
    uploaded_images: 22,
    cover_image_id: 9_000_015,
    updated_at: "2026-10-01T00:00:00.000Z",
  },
  // Non-displayable placeholder gallery (must never be returned)
  {
    id: 900_099,
    title: "XingYan星颜社 Vol.999 李丽莎 Hoshilily 未上传占位 (0P)",
    category: "Cosplay",
    image_count: 80,
    uploaded_images: 0,
    cover_image_id: null,
    updated_at: "2026-10-15T10:00:00.000Z",
    model_name: "Li Li Sha",
    model_name_cn: "李丽莎",
    tags: ["丝袜", "Cosplay"],
    enriched: true,
  },
];

const SEED_TAGS: SeedTag[] = [
  { id: 900_001, name: "丝袜", gallery_count: 15_000 },
  { id: 900_002, name: "黑丝", gallery_count: 9_500 },
  { id: 900_003, name: "白丝", gallery_count: 7_200 },
  { id: 900_004, name: "丝袜足控", gallery_count: 1_800 },
  { id: 900_005, name: "开裆丝袜", gallery_count: 950 },
  { id: 900_006, name: "Cosplay", gallery_count: 12_000 },
  { id: 900_007, name: "体操服", gallery_count: 2_300 },
  { id: 900_008, name: "蔚蓝档案", gallery_count: 1_400 },
  { id: 900_009, name: "李丽莎", gallery_count: 320 },
  { id: 900_010, name: "星之迟迟", gallery_count: 280 },
];

describe.skipIf(!TEST_DATABASE_URL)(
  "Neon Postgres real-DB search relevance benchmark",
  () => {
    const testSchema = `test_search_${randomUUID().replace(/-/g, "")}`;
    let rawSql: ReturnType<typeof neon>;
    let db: DbClient;
    let caps: SearchCapabilities;

    beforeAll(async () => {
      rawSql = neon(TEST_DATABASE_URL!);
      const pathRows = (await rawSql.query("SHOW search_path")) as DbRow[];
      const baseSearchPath = String(pathRows[0]?.search_path ?? "public");

      await rawSql.query(`CREATE SCHEMA "${testSchema}"`);

      db = {
        async query(sqlText: string, params: unknown[] = []): Promise<DbRow[]> {
          const results = await rawSql.transaction((txn) => [
            txn.query(
              `SET LOCAL search_path TO "${testSchema}", ${baseSearchPath}`
            ),
            txn.query(sqlText, params),
          ]);
          return (results[1] ?? []) as DbRow[];
        },
      };

      caps = await ensureSearchSchema(db);

      for (const g of SEED_GALLERIES) {
        const searchTitle = normalizeSearchTitle(g.title);
        const cleanedTags = cleanGalleryTags(g.tags ?? [], g.title);
        const searchTags = normalizeSearchTags(cleanedTags, searchTitle);

        await db.query(
          `INSERT INTO galleries (
             id, title, search_title, search_tags, series_number, category,
             image_count, uploaded_images, status,
             cover_image_id, cover_width, cover_height, cover_orientation,
             updated_at, model_name, model_name_cn, tags, synced_at, enriched_at
           )
           VALUES (
             $1, $2, $3, $4, NULL, $5,
             $6, $7, 'ready',
             $8, 1000, 1500, 'portrait',
             $9::timestamptz, $10, $11, $12::text[], NOW(),
             CASE WHEN $13 THEN NOW() ELSE NULL END
           )`,
          [
            g.id,
            g.title,
            searchTitle,
            searchTags,
            g.category,
            g.image_count,
            g.uploaded_images,
            g.cover_image_id,
            g.updated_at,
            g.model_name ?? null,
            g.model_name_cn ?? null,
            cleanedTags,
            Boolean(g.enriched),
          ]
        );
      }

      for (const t of SEED_TAGS) {
        await db.query(
          `INSERT INTO tags (id, name, normalized_name, search_name, gallery_count, synced_at)
           VALUES ($1, $2, $3, $4, $5, NOW())`,
          [
            t.id,
            t.name,
            t.name.normalize("NFKC").toLowerCase(),
            normalizeSearchText(t.name),
            t.gallery_count,
          ]
        );
      }
    }, 60_000);

    afterAll(async () => {
      if (!rawSql) return;
      await rawSql.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
    }, 30_000);

    const expectIdsContain = (ids: number[], expectedId: number, topK?: number) => {
      const slice = topK ? ids.slice(0, topK) : ids;
      expect(slice).toContain(expectedId);
    };

    const expectRelativeOrder = (ids: number[], beforeId: number, afterId: number) => {
      const beforeIdx = ids.indexOf(beforeId);
      const afterIdx = ids.indexOf(afterId);
      expect(beforeIdx).toBeGreaterThanOrEqual(0);
      expect(afterIdx).toBeGreaterThanOrEqual(0);
      expect(beforeIdx).toBeLessThan(afterIdx);
    };

    it("handles mixed CJK/Latin glued titles, studio names, and character queries", async () => {
      const q1 = await searchGalleries(db, { q: "Coser@星之迟迟Hoshilily" });
      expect(q1.items[0]?.id).toBe(900_001);

      const q2 = await searchGalleries(db, { q: "星之迟迟" });
      expect(q2.items[0]?.id).toBe(900_001);

      const q3 = await searchGalleries(db, { q: "Hoshilily" });
      expectIdsContain(
        q3.items.map((i) => i.id),
        900_001,
        3
      );

      const q4 = await searchGalleries(db, { q: "XingYan星颜社" });
      const q4Ids = q4.items.map((i) => i.id);
      expect(q4Ids).toContain(900_002);
      expect(q4Ids).toContain(900_008);

      const q5 = await searchGalleries(db, { q: "XingYan" });
      expect(q5.items.map((i) => i.id)).toContain(900_002);

      const q6 = await searchGalleries(db, { q: "星颜社" });
      expect(q6.items.map((i) => i.id)).toContain(900_002);
    });

    it("matches issue numbers cleanly while avoiding trailing count marker pollution", async () => {
      const qVol = await searchGalleries(db, { q: "Vol.447" });
      expect(qVol.items[0]?.id).toBe(900_002);

      const qBare = await searchGalleries(db, { q: "447" });
      expect(qBare.items[0]?.id).toBe(900_002);

      const q10012 = await searchGalleries(db, { q: "10012" });
      expect(q10012.items[0]?.id).toBe(900_004);

      const q70 = await searchGalleries(db, { q: "70" });
      const q70Ids = q70.items.map((i) => i.id);
      expect(q70Ids).toContain(900_009); // Vol.70
      expect(q70Ids).not.toContain(900_001); // (70P – 1V) stripped
    });

    it("supports Simplified/Traditional Chinese equivalence via pg_search t2s", async (ctx) => {
      if (!caps.pg_search) {
        if (process.env.TEST_ALLOW_PG_TRGM_ONLY === "1") {
          ctx.skip();
        }
        expect(caps.pg_search).toBe(true);
      }

      const qTradBlue = await searchGalleries(db, { q: "蔚藍檔案" });
      expect(qTradBlue.items[0]?.id).toBe(900_001);

      const qTradStockings = await searchGalleries(db, { q: "絲襪" });
      const tradIds = qTradStockings.items.map((i) => i.id);
      expect(tradIds).toContain(900_002);
      expect(tradIds).toContain(900_004);

      const qSimpBlack = await searchGalleries(db, { q: "黑丝" });
      expect(qSimpBlack.items.map((i) => i.id)).toContain(900_005);
    });

    it("supports out-of-order multi-word queries", async () => {
      const q1 = await searchGalleries(db, { q: "早濑优香 体操服" });
      expect(q1.items[0]?.id).toBe(900_001);

      const q2 = await searchGalleries(db, { q: "体操服 优香 蔚蓝档案" });
      expect(q2.items[0]?.id).toBe(900_001);

      const q3 = await searchGalleries(db, { q: "447 星颜" });
      expect(q3.items[0]?.id).toBe(900_002);

      const q4 = await searchGalleries(db, { q: "OL 萌芽" });
      expect(q4.items[0]?.id).toBe(900_004);
    });

    it("recalls prefix and mild typo queries via fuzzy / pg_trgm fallback", async () => {
      const qPrefixStudio = await searchGalleries(db, { q: "xingy" });
      expect(qPrefixStudio.items.map((i) => i.id)).toContain(900_002);

      const qPrefixModel = await searchGalleries(db, { q: "hoshi" });
      expect(qPrefixModel.items.map((i) => i.id)).toContain(900_001);

      const qTypoAska = await searchGalleries(db, { q: "Aska" });
      expect(qTypoAska.items.map((i) => i.id)).toContain(900_006);

      const qTypoHoshi = await searchGalleries(db, { q: "Hoshilili" });
      expect(qTypoHoshi.items.map((i) => i.id)).toContain(900_001);
    });

    it("expands Chinese model queries to Latin/pinyin titles via Model Alias Expansion with strict direct-first ranking", async () => {
      const res = await searchGalleries(db, { q: "李丽莎", limit: 12 });
      const ids = res.items.map((i) => i.id);

      // Enriched (900_002), direct Chinese title (900_003), and un-enriched pinyin (900_007) all recalled
      expect(ids).toContain(900_002);
      expect(ids).toContain(900_003);
      expect(ids).toContain(900_007);
      expect(ids).not.toContain(900_099);

      // Enriched model_name_cn and direct title matches strictly outrank alias-expanded match
      expectRelativeOrder(ids, 900_002, 900_007);
      expectRelativeOrder(ids, 900_003, 900_007);
      expectRelativeOrder(ids, 900_002, 900_003);

      if (caps.pg_search) {
        const tradAlias = await searchGalleries(db, { q: "李麗莎", limit: 12 });
        const tradIds = tradAlias.items.map((i) => i.id);
        expect(tradIds).toContain(900_002);
        expect(tradIds).toContain(900_007);
        expectRelativeOrder(tradIds, 900_002, 900_007);
      }
    });

    it("enforces field boost hierarchy: model > title phrase > tags > category", async () => {
      const res = await searchGalleries(db, { q: "白丝", limit: 12 });
      const ids = res.items.map((i) => i.id);

      expect(ids).toContain(900_014); // model_name_cn = "白丝"
      expect(ids).toContain(900_010); // search_title contains "白丝"
      expect(ids).toContain(900_012); // search_tags contains "白丝"
      expect(ids).toContain(900_015); // category = "白丝"

      expectRelativeOrder(ids, 900_014, 900_010);
      expectRelativeOrder(ids, 900_010, 900_012);
      expectRelativeOrder(ids, 900_012, 900_015);
    });

    it("supports Hybrid Tag Filter across enriched tags, un-enriched titles, categories, and combined filters", async () => {
      const singleUnenrichedTag = await searchGalleries(db, {
        tags: ["开裆丝袜"],
      });
      expect(singleUnenrichedTag.items.map((i) => i.id)).toContain(900_004);

      const categoryPhraseTag = await searchGalleries(db, {
        tags: ["Cosplay"],
      });
      const cosplayIds = categoryPhraseTag.items.map((i) => i.id);
      expect(cosplayIds).toContain(900_001);
      expect(cosplayIds).toContain(900_006); // un-enriched, matched via category

      const multiTag = await searchGalleries(db, {
        tags: ["丝袜", "Cosplay"],
      });
      const multiIds = multiTag.items.map((i) => i.id);
      expect(multiIds).toContain(900_010);
      expect(multiIds).not.toContain(900_002); // missing Cosplay
      expect(multiIds).not.toContain(900_006); // missing 丝袜

      const combined = await searchGalleries(db, {
        q: "优香",
        category: "Cosplay",
        tags: ["体操服"],
      });
      expect(combined.items.map((i) => i.id)).toEqual([900_001]);
    });

    it("excludes non-displayable galleries, honors latest/images sorts, and returns matched categories and tags", async () => {
      const latest = await searchGalleries(db, {
        q: "XingYan星颜社",
        sort: "latest",
      });
      const latestIds = latest.items.map((i) => i.id);
      expect(latestIds).not.toContain(900_099);
      expectRelativeOrder(latestIds, 900_014, 900_008);
      expectRelativeOrder(latestIds, 900_008, 900_002);

      const images = await searchGalleries(db, {
        q: "XingYan星颜社",
        sort: "images",
      });
      const imageIds = images.items.map((i) => i.id);
      expectRelativeOrder(imageIds, 900_014, 900_008);
      expectRelativeOrder(imageIds, 900_008, 900_002);

      const matchedCats = await matchSearchCategories(db, "XingYan");
      expect(matchedCats.map((c) => c.name)).toContain("XingYan星颜社");

      const matchedTags = await searchMatchedTags(db, "丝袜", 12);
      expect(matchedTags[0]?.name).toBe("丝袜");
      expect(matchedTags.map((t) => t.name)).toContain("开裆丝袜");
    });
  }
);
