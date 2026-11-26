import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import { searchGalleries } from "@/lib/search-galleries";

function makeRow(id: number, overrides: Record<string, unknown> = {}): DbRow {
  return {
    id,
    title: `Gallery ${id}`,
    series_number: null,
    category: "XingYan星颜社",
    image_count: 60,
    uploaded_images: 60,
    status: "ready",
    updated_at: "2026-10-05T00:00:00.000Z",
    cover_image_id: id * 10,
    cover_width: 800,
    cover_height: 1200,
    cover_orientation: "portrait",
    cover_file_name: null,
    total_count: 1,
    ...overrides,
  };
}

describe("searchGalleries Model Alias Expansion", () => {
  it("learns Latin/pinyin model_name aliases from enriched rows for Chinese queries and ranks direct matches strictly before alias-expanded matches (pg_search)", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) {
        return [];
      }
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [
          { model_name: "Li Li Sha", alias_count: 3 },
          { model_name: " li li sha ", alias_count: 1 }, // duplicate after normalization
          { model_name: "LiLisha", alias_count: 1 },
        ];
      }
      // Tier 1: direct matches (must NOT contain alias-only exclusion)
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [
          makeRow(101, {
            title: "XingYan星颜社 Vol.447 Li Li Sha (77P)",
            total_count: 2,
          }),
          makeRow(102, {
            title: "李丽莎 丝袜写真 (50P)",
            total_count: 2,
          }),
        ];
      }
      // Tier 2: alias-only supplemental recall (excludes direct matches)
      if (/FROM\s+galleries/i.test(sql) && /AND\s+NOT\s*\(/i.test(sql)) {
        // Return empty for fuzzy tier 3 if called; alias tier 2 returns un-enriched YiTuYu rows
        if (/pdb\.fuzzy/i.test(sql)) {
          return [];
        }
        return [
          makeRow(201, {
            title: "YiTuYu Li Li Sha Vol.10 (60P)",
            category: "YiTuYu",
            total_count: 3,
          }),
          makeRow(202, {
            title: "YiTuYu LiLisha Vol.11 (60P)",
            category: "YiTuYu",
            total_count: 3,
          }),
          makeRow(203, {
            title: "UGirls Li Li Sha Vol.12 (60P)",
            category: "UGirls",
            total_count: 3,
          }),
        ];
      }
      return [];
    });
    const db: DbClient = { query };

    const result = await searchGalleries(db, {
      q: "李丽莎",
      sort: "relevance",
      limit: 12,
      offset: 0,
    });

    // Direct matches strictly precede alias-expanded matches
    expect(result.items.map((item) => item.id)).toEqual([101, 102, 201, 202, 203]);
    expect(result.total).toBe(5);
    expect(result.has_next).toBe(false);

    // Alias lookup queried model_name_cn using pg_search
    const aliasLookup = executed.find((e) => /GROUP\s+BY\s+model_name/i.test(e.sql));
    expect(aliasLookup).toBeDefined();
    expect(aliasLookup!.sql).toMatch(/model_name_cn\s*(###|&&&)/i);
    expect(aliasLookup!.params).toContain("李丽莎");

    // Alias supplemental recall query contains normalized aliases with low boost weights
    const aliasRecall = executed.find(
      (e) =>
        /FROM\s+galleries/i.test(e.sql) &&
        /AND\s+NOT\s*\(/i.test(e.sql) &&
        !/pdb\.fuzzy/i.test(e.sql)
    );
    expect(aliasRecall).toBeDefined();
    expect(aliasRecall!.params).toContain("li li sha");
    expect(aliasRecall!.params).toContain("lilisha");
    // Deduplicated: "li li sha" appears only once in params
    expect(aliasRecall!.params.filter((p) => p === "li li sha")).toHaveLength(1);
    // Alias boosts are strictly below direct category boost (0.4)
    const aliasBoosts = [...aliasRecall!.sql.matchAll(/::pdb\.boost\(([\d.]+)\)/g)].map(
      (m) => Number(m[1])
    );
    // The query contains both NOT (directMatch) [which has boosts 0.4..10] and aliasMatch [boosts < 0.4]
    expect(aliasBoosts.some((b) => b > 0 && b < 0.4)).toBe(true);
  });

  it("caps aliases at top 5 normalized Latin/pinyin values and skips alias lookup for pure Latin queries", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [
          { model_name: "星之迟迟", alias_count: 10 }, // non-Latin: skipped
          { model_name: "Hoshilily", alias_count: 9 },
          { model_name: "Hoshi-Lily", alias_count: 8 },
          { model_name: "hoshilily", alias_count: 7 }, // duplicate after normalize
          { model_name: "Xing Zhi Chi Chi", alias_count: 6 },
          { model_name: "Hoshi Lily", alias_count: 5 }, // duplicates "hoshi lily" from "Hoshi-Lily"
          { model_name: "Chichi Hoshi", alias_count: 4 },
          { model_name: "Alias Five", alias_count: 3 },
          { model_name: "Alias Six", alias_count: 2 }, // beyond cap of 5
        ];
      }
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [makeRow(10, { total_count: 6 })];
      }
      if (/FROM\s+galleries/i.test(sql) && /AND\s+NOT\s*\(/i.test(sql)) {
        return [{ total_count: 0 }];
      }
      return [];
    });

    await searchGalleries({ query }, { q: "星之迟迟", limit: 12, offset: 0 });

    const aliasTierSql = executed.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && /AND\s+NOT\s*\(/i.test(e.sql)
    );
    expect(aliasTierSql).toBeDefined();
    expect(aliasTierSql!.params).toEqual([
      "星之迟迟",
      "hoshilily",
      "hoshi lily",
      "xing zhi chi chi",
      "chichi hoshi",
      "alias five",
      11,
      0,
    ]);
    expect(aliasTierSql!.params).not.toContain("alias six");
    expect(aliasTierSql!.params).not.toContain("星之迟迟".repeat(2));

    // Pure Latin query should NOT trigger an alias lookup query
    executed.length = 0;
    await searchGalleries({ query }, { q: "Hoshilily", limit: 12, offset: 0 });
    expect(executed.some((e) => /GROUP\s+BY\s+model_name/i.test(e.sql))).toBe(
      false
    );
  });

  it("supports Model Alias Expansion in pg_trgm/ILIKE fallback mode with direct matches ranked strictly first", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: false, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [{ model_name: "Li Li Sha", alias_count: 2 }];
      }
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [
          makeRow(301, {
            title: "XingYan星颜社 Vol.447 Li Li Sha (77P)",
            total_count: 1,
          }),
        ];
      }
      if (
        /FROM\s+galleries/i.test(sql) &&
        /AND\s+NOT\s*\(/i.test(sql) &&
        !/word_similarity/i.test(sql)
      ) {
        return [
          makeRow(302, {
            title: "YiTuYu Li Li Sha Vol.10 (60P)",
            total_count: 4,
          }),
        ];
      }
      return [];
    });

    const result = await searchGalleries(
      { query },
      { q: "李丽莎", sort: "relevance", limit: 12, offset: 0 }
    );

    expect(result.items.map((i) => i.id)).toEqual([301, 302]);
    expect(result.total).toBe(5);

    const aliasLookup = executed.find((e) => /GROUP\s+BY\s+model_name/i.test(e.sql));
    expect(aliasLookup).toBeDefined();
    expect(aliasLookup!.sql).toMatch(/model_name_cn\s+ILIKE/i);

    const aliasTier = executed.find(
      (e) =>
        /FROM\s+galleries/i.test(e.sql) &&
        /AND\s+NOT\s*\(/i.test(e.sql) &&
        !/word_similarity/i.test(e.sql)
    );
    expect(aliasTier).toBeDefined();
    expect(aliasTier!.sql).not.toContain("###");
    expect(aliasTier!.params).toContain("% li li sha %");
    expect(aliasTier!.params).not.toContain("%li%");
  });

  it("paginates cleanly across direct and alias tiers and merges recall for latest/images sorts", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [{ model_name: "Li Li Sha", alias_count: 2 }];
      }
      // Tier 1 direct: total 2, offset 1 returns [id=102]
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [makeRow(102, { total_count: 2 })];
      }
      // Tier 2 alias: total 4, limit=1, offset=0 returns [id=201]
      if (/FROM\s+galleries/i.test(sql) && /AND\s+NOT\s*\(/i.test(sql)) {
        if (/pdb\.fuzzy/i.test(sql)) return [];
        return [makeRow(201, { total_count: 4 })];
      }
      return [];
    });

    const page = await searchGalleries(
      { query },
      { q: "李丽莎", sort: "relevance", limit: 2, offset: 1 }
    );
    expect(page.items.map((i) => i.id)).toEqual([102, 201]);
    expect(page.total).toBe(6);
    expect(page.has_next).toBe(true);
    expect(page.next_offset).toBe(3);

    // Non-relevance sort merges direct + alias in one ORDER BY updated_at DESC query
    executed.length = 0;
    const latestQuery = vi.fn(async (sql: string, params: unknown[] = []) => {
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [{ model_name: "Li Li Sha", alias_count: 2 }];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        return [makeRow(201, { total_count: 6 }), makeRow(101, { total_count: 6 })];
      }
      return [];
    });
    const latest = await searchGalleries(
      { query: latestQuery },
      { q: "李丽莎", sort: "latest", limit: 12, offset: 0 }
    );
    expect(latest.items.map((i) => i.id)).toEqual([201, 101]);
    const mainSql = executed.find(
      (e) =>
        /FROM\s+galleries/i.test(e.sql) &&
        !/GROUP\s+BY\s+category/i.test(e.sql) &&
        !/GROUP\s+BY\s+model_name/i.test(e.sql)
    )!;
    expect(mainSql.sql).toMatch(/ORDER\s+BY\s+updated_at\s+DESC,\s*id\s+DESC/i);
    expect(mainSql.params).toContain("li li sha");
  });

  it("falls back gracefully when pg_search operator errors occur during Model Alias Expansion", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const query = vi.fn(async (sql: string) => {
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: true, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/###/.test(sql)) {
        throw new Error("operator does not exist: text ### unknown");
      }
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [{ model_name: "Li Li Sha", alias_count: 1 }];
      }
      if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
        return [makeRow(401, { total_count: 1 })];
      }
      if (/FROM\s+galleries/i.test(sql) && /AND\s+NOT\s*\(/i.test(sql) && !/word_similarity/i.test(sql)) {
        return [makeRow(402, { total_count: 4 })];
      }
      return [];
    });

    const result = await searchGalleries(
      { query },
      { q: "李丽莎", sort: "relevance", limit: 12, offset: 0 }
    );

    expect(result.items.map((i) => i.id)).toEqual([401, 402]);
    expect(result.total).toBe(5);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("uses MAX() aggregate in fallback alias ORDER BY, preserves remaining tokens, merges low-hit explicit sorts, and binds zero unused SQL parameters", async () => {
    function assertContiguousSqlParams(sql: string, params: unknown[]) {
      const refs = new Set<number>();
      for (const m of sql.matchAll(/\$(\d+)/g)) {
        refs.add(Number(m[1]));
      }
      for (let i = 1; i <= params.length; i += 1) {
        expect(refs.has(i), `Unused $${i} in SQL: ${sql}`).toBe(true);
      }
      expect(refs.size).toBe(params.length);
    }

    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      assertContiguousSqlParams(sql, params);
      executed.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: false, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+category/i.test(sql)) return [];
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [
          {
            model_name: "Li Li Sha",
            sample_cn: "李丽莎",
            alias_count: 3,
          },
        ];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        if (/COUNT\(\*\)::int\s+AS\s+total_count\s+FROM\s+galleries/i.test(sql)) {
          return [{ total_count: 1 }];
        }
        return [makeRow(501, { total_count: 1 })];
      }
      return [];
    });

    // Multi-word query with fallback + relevance + offset > 0 to exercise COUNT(*) fallback too
    await searchGalleries(
      { query },
      { q: "李丽莎 447", sort: "relevance", limit: 12, offset: 20 }
    );

    const aliasLookup = executed.find((e) => /GROUP\s+BY\s+model_name/i.test(e.sql))!;
    expect(aliasLookup.sql).toMatch(/ORDER\s+BY\s+MAX\(/i);

    const aliasTier = executed.find(
      (e) =>
        /FROM\s+galleries/i.test(e.sql) &&
        /AND\s+NOT\s*\(/i.test(e.sql) &&
        !/word_similarity/i.test(e.sql)
    )!;
    expect(aliasTier.params).toContain("% li li sha %");
    expect(aliasTier.params).not.toContain("%li%");
    expect(aliasTier.params).toContain("% 447 %");
    expect(aliasTier.params).not.toContain("%447%");

    // Explicit latest sort on low-hit executes one unified query combining direct + alias + fuzzy
    executed.length = 0;
    await searchGalleries(
      { query },
      { q: "李丽莎 447", sort: "latest", limit: 12, offset: 0 }
    );
    const unified = executed.find(
      (e) => /word_similarity/i.test(e.sql) && /ORDER\s+BY\s+updated_at\s+DESC/i.test(e.sql)
    );
    expect(unified).toBeDefined();
    expect(unified!.sql).not.toMatch(/AND\s+NOT\s*\(/i);
    expect(unified!.sql).not.toMatch(/concat_ws/i);
    expect(unified!.sql).toMatch(/search_title\s+ILIKE/i);

    // CJK model + CJK keyword keeps unmatched CJK keyword ("泳装") via SQL matched_tokens
    const t2sExecuted: Array<{ sql: string; params: unknown[] }> = [];
    const t2sQuery = vi.fn(async (sql: string, params: unknown[] = []) => {
      t2sExecuted.push({ sql, params });
      if (/FROM\s+sync_state/i.test(sql)) {
        return [{ value: { pg_search: false, pg_trgm: true } }];
      }
      if (/GROUP\s+BY\s+model_name/i.test(sql)) {
        return [
          {
            model_name: "Li Li Sha",
            sample_cn: "李丽莎",
            matched_tokens: ["李麗莎"],
            alias_count: 5,
          },
        ];
      }
      if (/FROM\s+galleries/i.test(sql)) {
        if (/COUNT\(\*\)::int\s+AS\s+total_count\s+FROM\s+galleries/i.test(sql)) {
          return [{ total_count: 1 }];
        }
        return [makeRow(502, { total_count: 1 })];
      }
      return [];
    });

    await searchGalleries(
      { query: t2sQuery },
      { q: "李麗莎 泳装", sort: "relevance", limit: 12, offset: 0 }
    );
    const t2sAliasTier = t2sExecuted.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && /AND\s+NOT\s*\(/i.test(e.sql)
    )!;
    expect(t2sAliasTier.params).toContain("% li li sha %");
    expect(t2sAliasTier.params).not.toContain("%li%");
    expect(t2sAliasTier.params).toContain("%泳装%");

    // P2: pg_search Model Alias Expansion remainingTokens also matches series_number
    const pgAliasExecuted: Array<{ sql: string; params: unknown[] }> = [];
    await searchGalleries(
      {
        async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
          pgAliasExecuted.push({ sql, params });
          if (/FROM\s+sync_state/i.test(sql)) {
            return [{ value: { pg_search: true, pg_trgm: true } }];
          }
          if (/GROUP\s+BY\s+model_name/i.test(sql)) {
            return [{ model_name: "Li Li Sha", alias_count: 2 }];
          }
          if (/FROM\s+galleries/i.test(sql)) {
            return [makeRow(503, { series_number: "Vol.447", total_count: 1 })];
          }
          return [];
        },
      },
      { q: "李丽莎 447", sort: "relevance", limit: 12, offset: 0 }
    );
    const pgAliasTier = pgAliasExecuted.find(
      (e) => /FROM\s+galleries/i.test(e.sql) && /AND\s+NOT\s*\(/i.test(e.sql)
    )!;
    expect(pgAliasTier.sql).toMatch(/OR\s+series_number\s+&&&\s+\$\d+::pdb\.boost\(0\.1\)/i);

    // P2: fallback mode partial Chinese model + series_number ("李丽 447") includes substring ILIKE in alias lookup
    const partialExecuted: Array<{ sql: string; params: unknown[] }> = [];
    const partialRes = await searchGalleries(
      {
        async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
          partialExecuted.push({ sql, params });
          if (/FROM\s+sync_state/i.test(sql)) {
            return [{ value: { pg_search: false, pg_trgm: true } }];
          }
          if (/GROUP\s+BY\s+model_name/i.test(sql)) {
            return [{ model_name: "Li Li Sha", sample_cn: "李丽莎", matched_tokens: ["李丽"], alias_count: 3 }];
          }
          if (/FROM\s+galleries/i.test(sql) && !/AND\s+NOT\s*\(/i.test(sql)) {
            return [];
          }
          if (/FROM\s+galleries/i.test(sql) && /AND\s+NOT\s*\(/i.test(sql) && !/word_similarity/i.test(sql)) {
            return [makeRow(504, { title: "XingYan Li Li Sha Vol.447", total_count: 1 })];
          }
          return [];
        },
      },
      { q: "李丽 447", sort: "relevance", limit: 12, offset: 0 }
    );
    expect(partialRes.items.map((i) => i.id)).toEqual([504]);
    const partialAliasLookup = partialExecuted.find((e) => /GROUP\s+BY\s+model_name/i.test(e.sql))!;
    expect(partialAliasLookup.sql).toMatch(/model_name_cn\s+ILIKE\s+\$\d+\s+ESCAPE/i);
    expect(partialAliasLookup.params).toContain("%李丽%");
  });
});
