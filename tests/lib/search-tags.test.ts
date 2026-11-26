import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { TagItem } from "@/lib/types";
import { ensureSearchSchema } from "@/lib/search-schema";
import { loadCachedTagPage, searchTags, syncTags } from "@/lib/search-tags";

function makeTag(id: number, overrides: Partial<TagItem> = {}): TagItem {
  return {
    id,
    name: `Tag-${id}`,
    normalized_name: `tag-${id}`,
    gallery_count: 1000 - id,
    ...overrides,
  };
}

function createFakeSyncDb(initialCursor?: Record<string, unknown>) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const cursorStore = new Map<string, unknown>();
  if (initialCursor) {
    cursorStore.set("tags_cursor", initialCursor);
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

describe("ensureSearchSchema (tags)", () => {
  it("creates tags table along with gallery_count, pg_trgm, and pg_search indexes", async () => {
    const { db, queries } = createFakeSyncDb();

    const caps = await ensureSearchSchema(db);

    expect(caps.pg_search).toBe(true);
    expect(caps.pg_trgm).toBe(true);

    const allSql = queries.map((q) => q.sql).join("\n");
    expect(allSql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+tags/i);
    expect(allSql).toMatch(/pg_catalog\.to_regclass\('galleries'\)/i);
    expect(allSql).toMatch(/series_number::pdb\.chinese_compatible/i);
    expect(allSql).toMatch(/tags_gallery_count_idx/i);
    expect(allSql).toMatch(/tags_name_trgm_idx/i);
    expect(allSql).toMatch(/tags_bm25_idx/i);
  });
});

describe("syncTags", () => {
  it("paginates all 8 pages at limit=20000 with >=3500ms delay and idempotently upserts into tags", async () => {
    const totalTags = 159_277;
    const batchSize = 20_000;
    const fetchedOffsets: number[] = [];

    const fetchJson = vi.fn(async (path: string) => {
      const url = new URL(path, "https://veil.ortlinde.com");
      const limit = Number(url.searchParams.get("limit") ?? "20000");
      const offset = Number(url.searchParams.get("offset") ?? "0");
      fetchedOffsets.push(offset);

      const count = Math.max(0, Math.min(limit, totalTags - offset));
      // Build compact representative page items to verify 8-page loop, pacing, and payloads
      const items: TagItem[] = [];
      for (let i = 0; i < count; i += 1) {
        const id = offset + i + 1;
        items.push(
          id === 1
            ? makeTag(1, {
                name: "XingYan星颜社",
                normalized_name: "xingyan星颜社",
                gallery_count: 512,
              })
            : makeTag(id, { gallery_count: Math.max(1, 600 - (id % 500)) })
        );
      }
      return {
        items,
        total: totalTags,
        offset,
        limit,
      };
    });

    let currentTime = 1_000;
    const sleepCalls: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
      currentTime += ms;
    });
    const now = () => currentTime;

    const { db, queries, cursorStore } = createFakeSyncDb();

    const result = await syncTags(db, {
      batchSize,
      fetchJson,
      sleep,
      now,
    });

    expect(result.total).toBe(totalTags);
    expect(result.pagesFetched).toBe(8);
    expect(result.upsertedCount).toBe(totalTags);
    expect(fetchedOffsets).toEqual([
      0, 20000, 40000, 60000, 80000, 100000, 120000, 140000,
    ]);

    // 7 waits between 8 sequential pages, each >= 3500ms
    expect(sleepCalls).toHaveLength(7);
    for (const ms of sleepCalls) {
      expect(ms).toBeGreaterThanOrEqual(3500);
    }

    // Never wipe/truncate tags table; multi-page runs verify missing candidates before deleting
    expect(queries.some((q) => /\bTRUNCATE\b/i.test(q.sql))).toBe(false);
    expect(
      queries.some((q) => /DELETE\s+FROM\s+tags\s*;?$/i.test(q.sql.trim()))
    ).toBe(false);
    const missingProbes = queries.filter((q) =>
      /SELECT\s+t\.id\s+FROM\s+tags\s+AS\s+t\s+WHERE\s+NOT\s+EXISTS/i.test(q.sql)
    );
    expect(missingProbes).toHaveLength(1);
    expect((missingProbes[0]!.params[0] as number[]).length).toBe(totalTags);
    const tagUpserts = queries.filter((q) =>
      /INSERT\s+INTO\s+tags/i.test(q.sql)
    );
    expect(tagUpserts.length).toBeGreaterThanOrEqual(8);
    for (const q of tagUpserts) {
      expect(q.sql).toMatch(/ON\s+CONFLICT\s*\(\s*id\s*\)\s+DO\s+UPDATE/i);
      expect(q.sql).toMatch(/IS\s+DISTINCT\s+FROM/i);
    }

    // Verify normalized search_name is included in the first upsert batch
    const firstBatchParamsText = tagUpserts[0]!.params
      .map((p) => (Array.isArray(p) ? p.slice(0, 3).join(" | ") : String(p)))
      .join("\n");
    expect(firstBatchParamsText).toContain("XingYan星颜社");
    expect(firstBatchParamsText).toContain("xingyan 星颜社");

    expect(cursorStore.get("tags_cursor")).toEqual(
      expect.objectContaining({
        total: totalTags,
        pagesFetched: 8,
        upsertedCount: totalTags,
      })
    );
  });

  it("stops gracefully on upstream 429 at page 0 without overwriting tags_cursor", async () => {
    const initialCursor = {
      total: 159_277,
      pagesFetched: 8,
      upsertedCount: 159_277,
      lastFullSyncAt: "2026-10-01T00:00:00.000Z",
    };
    const { db, cursorStore } = createFakeSyncDb(initialCursor);

    const fetchJson = vi.fn(async () => {
      throw new Error("RATE_LIMIT");
    });

    const result = await syncTags(db, {
      minDelayMs: 0,
      fetchJson,
    });

    expect(result).toEqual({
      total: 0,
      pagesFetched: 0,
      upsertedCount: 0,
      nextOffset: 0,
      stoppedEarly: true,
      stoppedReason: "rate_limit",
    });
    expect(cursorStore.get("tags_cursor")).toEqual(initialCursor);
  });

  it("persists mid-run checkpoint on 429/403/timeout/network failure and resumes from saved offset", async () => {
    const totalTags = 500;
    const batchSize = 200;
    const initialCursor = {
      total: 400,
      pagesFetched: 2,
      upsertedCount: 400,
      lastFullSyncAt: "2026-10-01T00:00:00.000Z",
    };
    const { db, queries, cursorStore } = createFakeSyncDb(initialCursor);

    const makePage = (offset: number, limit = batchSize) => {
      const count = Math.max(0, Math.min(limit, totalTags - offset));
      return {
        items: Array.from({ length: count }, (_, i) => makeTag(offset + i + 1)),
        total: totalTags,
        offset,
        limit,
      };
    };

    // Run 1: page 0 (offset=0) succeeds, page 1 (offset=200) hits 403 UPSTREAM_FORBIDDEN
    const run1Offsets: number[] = [];
    const run1 = await syncTags(db, {
      batchSize,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? String(batchSize));
        run1Offsets.push(offset);
        if (offset === 200) {
          throw new Error("UPSTREAM_FORBIDDEN");
        }
        return makePage(offset, limit);
      }),
    });

    expect(run1).toEqual({
      total: 500,
      pagesFetched: 1,
      upsertedCount: 200,
      nextOffset: 200,
      stoppedEarly: true,
      stoppedReason: "forbidden",
    });
    expect(run1Offsets).toEqual([0, 200]);
    expect(queries.some((q) => /\bDELETE\b/i.test(q.sql))).toBe(false);

    const cursorAfterRun1 = cursorStore.get("tags_cursor") as Record<string, unknown>;
    expect(cursorAfterRun1.lastFullSyncAt).toBe("2026-10-01T00:00:00.000Z");
    expect(cursorAfterRun1.checkpoint).toEqual(
      expect.objectContaining({
        nextOffset: 200,
        total: 500,
        pagesFetched: 1,
        upsertedCount: 200,
        boundaryTagId: 200,
        stoppedReason: "forbidden",
      })
    );

    // Run 2: verifies boundary at 199, resumes at offset=200, hits network_error at 400
    const run2Offsets: number[] = [];
    const run2 = await syncTags(db, {
      batchSize,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? String(batchSize));
        run2Offsets.push(offset);
        if (offset === 400) {
          throw new TypeError("fetch failed");
        }
        return makePage(offset, limit);
      }),
    });

    expect(run2).toEqual({
      total: 500,
      pagesFetched: 2,
      upsertedCount: 200,
      nextOffset: 400,
      stoppedEarly: true,
      stoppedReason: "network_error",
    });
    expect(run2Offsets).toEqual([199, 200, 400]);

    // Run 3: verifies boundary at 399, resumes at offset=400, completes remaining 100 tags, clears checkpoint
    const run3Offsets: number[] = [];
    const run3 = await syncTags(db, {
      batchSize,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? String(batchSize));
        run3Offsets.push(offset);
        return makePage(offset, limit);
      }),
    });

    expect(run3).toEqual({
      total: 500,
      pagesFetched: 2,
      upsertedCount: 100,
      nextOffset: 500,
      stoppedEarly: false,
      stoppedReason: null,
    });
    expect(run3Offsets).toEqual([399, 400]);

    const finalCursor = cursorStore.get("tags_cursor") as Record<string, unknown>;
    expect(finalCursor.checkpoint).toBeNull();
    expect(finalCursor.total).toBe(500);
    expect(finalCursor.pagesFetched).toBe(5);
    expect(finalCursor.upsertedCount).toBe(500);
    expect(finalCursor.lastFullSyncAt).not.toBe("2026-10-01T00:00:00.000Z");
    // Resumed checkpoint completion must NOT delete tags from earlier paused pages
    expect(queries.some((q) => /\bDELETE\b/i.test(q.sql))).toBe(false);
  });

  it("rethrows non-recoverable errors such as invalid tag page payload", async () => {
    const { db } = createFakeSyncDb();
    await expect(
      syncTags(db, {
        minDelayMs: 0,
        fetchJson: vi.fn(async () => ({ invalid: true })),
      })
    ).rejects.toThrow("INVALID_UPSTREAM_TAG_PAGE");
  });

  it("aborts stale-tag deletion when an empty page ends traversal early or unique IDs fall short of total", async () => {
    const { db: emptyPageDb, queries: emptyPageQueries } = createFakeSyncDb();
    const emptyRes = await syncTags(emptyPageDb, {
      batchSize: 200,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const offset = Number(
          new URL(path, "https://veil.ortlinde.com").searchParams.get("offset") ?? "0"
        );
        if (offset === 0) {
          return {
            items: Array.from({ length: 200 }, (_, i) => makeTag(i + 1)),
            total: 500,
            offset: 0,
            limit: 200,
          };
        }
        return { items: [], total: 500, offset, limit: 200 };
      }),
    });

    expect(emptyRes.stoppedEarly).toBe(true);
    expect(emptyRes.stoppedReason).toBe("incomplete");
    expect(emptyPageQueries.some((q) => /\bDELETE\b/i.test(q.sql))).toBe(false);

    // Duplicate IDs across pages -> seenIdSet.size < total clears checkpoint so next run restarts at offset 0
    const { db: dupDb, queries: dupQueries, cursorStore: dupCursor } =
      createFakeSyncDb();
    const dupRes = await syncTags(dupDb, {
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const offset = Number(
          new URL(path, "https://veil.ortlinde.com").searchParams.get("offset") ?? "0"
        );
        if (offset === 0) {
          return { items: [makeTag(1), makeTag(2)], total: 4, offset: 0, limit: 2 };
        }
        return { items: [makeTag(2), makeTag(3)], total: 4, offset: 2, limit: 2 };
      }),
    });
    expect(dupRes.stoppedEarly).toBe(true);
    expect(dupRes.stoppedReason).toBe("incomplete");
    expect(dupRes.nextOffset).toBe(0);
    expect(dupQueries.some((q) => /\bDELETE\b/i.test(q.sql))).toBe(false);
    expect(dupCursor.get("tags_cursor")).toBeUndefined();

    // Upstream total changes mid-traversal while seenIdSet.size still matches final total -> abort delete
    const { db: shiftDb, queries: shiftQueries, cursorStore: shiftCursor } =
      createFakeSyncDb();
    const shiftRes = await syncTags(shiftDb, {
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const offset = Number(
          new URL(path, "https://veil.ortlinde.com").searchParams.get("offset") ?? "0"
        );
        if (offset === 0) {
          return { items: [makeTag(1), makeTag(2)], total: 4, offset: 0, limit: 2 };
        }
        // Tag 1 was deleted mid-scan before offset=2, shifting [3, 4] left so offset=2 returns [4] with total=3.
        // seenIdSet={1,2,4} matches total=3, yet valid tag 3 was skipped!
        return { items: [makeTag(4)], total: 3, offset: 2, limit: 2 };
      }),
    });
    expect(shiftRes.stoppedEarly).toBe(true);
    expect(shiftRes.stoppedReason).toBe("incomplete");
    expect(shiftRes.nextOffset).toBe(0);
    expect(shiftQueries.some((q) => /\bDELETE\b/i.test(q.sql))).toBe(false);
    expect(shiftCursor.get("tags_cursor")).toBeUndefined();
  });

  it("never deletes live skipped tags when upstream deletes and appends keep total equal across multi-page offset pagination", async () => {
    const liveIds = new Set([1, 2, 3, 4]);
    const deletedLog: number[] = [];
    const cursorStore = new Map<string, unknown>();
    const db: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        if (/SELECT\s+value\s+FROM\s+sync_state/i.test(sql)) {
          const val = cursorStore.get(String(params[0] ?? ""));
          return val !== undefined ? [{ value: val }] : [];
        }
        if (/INSERT\s+INTO\s+sync_state/i.test(sql)) {
          const raw = params[1];
          cursorStore.set(
            String(params[0] ?? ""),
            typeof raw === "string" ? JSON.parse(raw) : raw
          );
          return [];
        }
        if (/INSERT\s+INTO\s+tags/i.test(sql)) {
          for (const id of (params[0] as number[]) ?? []) {
            liveIds.add(id);
          }
          return [];
        }
        if (/SELECT\s+t\.id\s+FROM\s+tags\s+AS\s+t/i.test(sql)) {
          const seen = new Set<number>((params[0] as number[]) ?? []);
          return [...liveIds]
            .filter((id) => !seen.has(id))
            .map((id) => ({ id }));
        }
        if (/DELETE\s+FROM\s+tags\s+WHERE\s+id\s*=\s*ANY/i.test(sql)) {
          for (const id of (params[0] as number[]) ?? []) {
            deletedLog.push(id);
            liveIds.delete(id);
          }
          return [];
        }
        return [];
      },
    };

    // Run 1: page 0 reads [1, 2] (total=4), then upstream deletes 1 & appends 5 so page 1 reads [4, 5] (total=4).
    // Valid tag 3 was skipped by offset drift while seenIdSet.size === total === 4!
    await syncTags(db, {
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const offset = Number(
          new URL(path, "https://veil.ortlinde.com").searchParams.get("offset") ?? "0"
        );
        if (offset === 0) {
          return { items: [makeTag(1), makeTag(2)], total: 4, offset: 0, limit: 2 };
        }
        return { items: [makeTag(4), makeTag(5)], total: 4, offset: 2, limit: 2 };
      }),
    });
    expect(deletedLog).toEqual([]);
    expect(liveIds.has(3)).toBe(true);
    expect(
      (cursorStore.get("tags_cursor") as { staleCandidateIds?: number[] })
        .staleCandidateIds
    ).toEqual([3]);

    // Run 2: steady catalog [2, 3, 4, 5] -> tag 3 recovers, tag 1 becomes first-time candidate
    const steadyFetch = vi.fn(async (path: string) => {
      const offset = Number(
        new URL(path, "https://veil.ortlinde.com").searchParams.get("offset") ?? "0"
      );
      const list = [makeTag(2), makeTag(3), makeTag(4), makeTag(5)];
      return {
        items: list.slice(offset, offset + 2),
        total: 4,
        offset,
        limit: 2,
      };
    });
    await syncTags(db, { batchSize: 2, minDelayMs: 0, fetchJson: steadyFetch });
    expect(liveIds.has(3)).toBe(true);
    expect(deletedLog).toEqual([]);
    expect(
      (cursorStore.get("tags_cursor") as { staleCandidateIds?: number[] })
        .staleCandidateIds
    ).toEqual([1]);

    // Run 3: tag 1 missing twice in a row -> confirmed deleted, tag 3 untouched
    await syncTags(db, { batchSize: 2, minDelayMs: 0, fetchJson: steadyFetch });
    expect(deletedLog).toEqual([1]);
    expect(liveIds.has(3)).toBe(true);

    // Single-page atomic snapshot deletes stale tags immediately without multi-page drift
    liveIds.add(99);
    await syncTags(db, {
      batchSize: 100,
      minDelayMs: 0,
      fetchJson: vi.fn(async () => ({
        items: [makeTag(2), makeTag(3), makeTag(4), makeTag(5)],
        total: 4,
        offset: 0,
        limit: 100,
      })),
    });
    // Uses direct NOT EXISTS DELETE query in single-page mode
    expect(cursorStore.get("tags_cursor")).toEqual(
      expect.objectContaining({ staleCandidateIds: [] })
    );
  });
});

describe("searchTags", () => {
  it("ranks exact > prefix > substring/FTS > gallery_count DESC when q is provided", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        executed.push({ sql, params });
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { pg_search: true, pg_trgm: true } }];
        }
        if (/FROM\s+tags/i.test(sql)) {
          return [
            {
              id: 10,
              name: "丝袜",
              normalized_name: "丝袜",
              gallery_count: 120,
              total_count: 3,
            },
            {
              id: 11,
              name: "丝袜OL",
              normalized_name: "丝袜ol",
              gallery_count: 500,
              total_count: 3,
            },
            {
              id: 12,
              name: "开裆丝袜",
              normalized_name: "开裆丝袜",
              gallery_count: 900,
              total_count: 3,
            },
          ];
        }
        return [];
      },
    };

    const result = await searchTags(db, {
      q: "丝袜",
      sort: "popular",
      limit: 20,
      offset: 0,
    });

    expect(result.items).toEqual([
      { id: 10, name: "丝袜", normalized_name: "丝袜", gallery_count: 120 },
      { id: 11, name: "丝袜OL", normalized_name: "丝袜ol", gallery_count: 500 },
      { id: 12, name: "开裆丝袜", normalized_name: "开裆丝袜", gallery_count: 900 },
    ]);
    expect(result.total).toBe(3);

    const tagQuery = executed.find((e) => /FROM\s+tags/i.test(e.sql))!;
    expect(tagQuery.sql).toMatch(/CASE\s+WHEN/i);
    expect(tagQuery.sql).toMatch(/ORDER\s+BY[\s\S]*gallery_count\s+DESC/i);
  });

  it("falls back on missing pg_search index/extension/operator errors without masking unrelated SQL syntax errors", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const missingIdxDb: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { pg_search: true, pg_trgm: true } }];
        }
        if (/###/.test(sql)) {
          throw new Error('index "tags_bm25_idx" does not exist');
        }
        if (/FROM\s+tags/i.test(sql)) {
          return [
            {
              id: 21,
              name: "丝袜",
              normalized_name: "丝袜",
              gallery_count: 100,
              total_count: 1,
            },
          ];
        }
        return [];
      },
    };

    const fallbackResult = await searchTags(missingIdxDb, { q: "丝袜" });
    expect(fallbackResult.items.map((t) => t.id)).toEqual([21]);
    expect(warnSpy).toHaveBeenCalled();

    const syntaxErrDb: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        if (/FROM\s+sync_state/i.test(sql)) {
          return [{ value: { pg_search: true, pg_trgm: true } }];
        }
        if (/###/.test(sql)) {
          throw new Error('syntax error at or near "pdb.fuzzy"');
        }
        return [];
      },
    };

    await expect(searchTags(syntaxErrDb, { q: "丝袜" })).rejects.toThrow(
      'syntax error at or near "pdb.fuzzy"'
    );

    warnSpy.mockRestore();
  });

  it("loads unfiltered tag pages via top-level total count separation without COUNT(*) OVER()", async () => {
    const executed: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        executed.push({ sql, params });
        if (/SELECT\s+COUNT\(\*\)::int/i.test(sql)) {
          return [{ total_count: 159277 }];
        }
        return [
          { id: 1, name: "A", normalized_name: "a", gallery_count: 10 },
          { id: 2, name: "B", normalized_name: "b", gallery_count: 9 },
        ];
      },
    };
    const res = await loadCachedTagPage(db, "tags-api", {
      q: "",
      sort: "popular",
      limit: 2,
      offset: 0,
    });
    expect(res.total).toBe(159277);
    expect(res.has_next).toBe(true);
    expect(executed[0]!.sql).not.toMatch(/COUNT\(\*\)\s+OVER/i);
    expect(executed.some((q) => /SELECT\s+COUNT\(\*\)::int/i.test(q.sql))).toBe(true);

    // P2: Empty page at offset=240 with stale cached total=241 ends pagination (has_next=false)
    const emptyTailDb: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        if (/SELECT\s+COUNT\(\*\)::int/i.test(sql)) {
          return [{ total_count: 241 }];
        }
        return [];
      },
    };
    const emptyTailRes = await loadCachedTagPage(emptyTailDb, "tags-api-empty", {
      q: "",
      sort: "popular",
      limit: 120,
      offset: 240,
    });
    expect(emptyTailRes.items).toEqual([]);
    expect(emptyTailRes.total).toBe(241);
    expect(emptyTailRes.has_next).toBe(false);
    expect(emptyTailRes.next_offset).toBe(240);
  });

  it("restarts from offset 0 when upstream shifts pagination boundary before resumed run", async () => {
    // Tags sorted e.g. [4, 3, 2, 1]; pause after offset=0 ([4, 3]), then upstream prepends 5 -> [5, 4, 3, 2, 1]
    const dataset = [makeTag(4), makeTag(3), makeTag(2), makeTag(1)];
    const { db, cursorStore } = createFakeSyncDb();

    const run1 = await syncTags(db, {
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        if (offset === 2) throw new Error("RATE_LIMIT");
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });
    expect(run1.stoppedEarly).toBe(true);

    // Prepend tag 5 during pause -> offset=2 now shifts boundary tag 3 to offset=2!
    dataset.unshift(makeTag(5));
    const run2 = await syncTags(db, {
      batchSize: 2,
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const url = new URL(path, "https://veil.ortlinde.com");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        const limit = Number(url.searchParams.get("limit") ?? "2");
        return {
          items: dataset.slice(offset, offset + limit),
          total: dataset.length,
          offset,
          limit,
        };
      }),
    });

    expect(run2.stoppedEarly).toBe(false);
    expect(run2.upsertedCount).toBe(5); // Restarted from offset 0 and captured prepended tag 5
    const finalCursor = cursorStore.get("tags_cursor") as {
      total?: number;
      lastFullSyncAt?: string;
      checkpoint?: unknown;
    };
    expect(finalCursor.total).toBe(5);
    expect(finalCursor.checkpoint).toBeNull();
    expect(finalCursor.lastFullSyncAt).toBeDefined();
  });
});
