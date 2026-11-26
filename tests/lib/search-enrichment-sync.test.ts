import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import type { GalleryDetail } from "@/lib/types";
import { syncGalleryEnrichment } from "@/lib/search-enrichment-sync";

function makeGalleryDetail(
  id: number,
  overrides: Partial<GalleryDetail> = {}
): GalleryDetail {
  return {
    id,
    title: `[XingYan星颜社] Vol.${id} Coser@星之迟迟Hoshilily (70P – 1V)`,
    series_number: `Vol.${id}`,
    category: "XingYan星颜社",
    image_count: 70,
    uploaded_images: 70,
    status: "ready",
    updated_at: "2026-10-10T12:00:00.000Z",
    cover: {
      image_id: id * 100,
      width: 1200,
      height: 1800,
      orientation: "portrait",
    },
    model_name: "Hoshilily",
    model_name_cn: "星之迟迟",
    release_time: "2026-10-09T00:00:00.000Z",
    tags: [
      `[XingYan星颜社] Vol.${id} Coser@星之迟迟Hoshilily (70P – 1V)`,
      "丝袜",
      " 丝袜 ",
      "白丝",
    ],
    images: [],
    ...overrides,
  };
}

function createFakeEnrichmentDb(initialIds: number[]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const enrichedIds = new Set<number>();
  const nonDisplayableIds = new Set<number>();
  const upsertedPayloads = new Map<number, unknown[]>();

  const db: DbClient = {
    async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
      queries.push({ sql, params });

      if (/SELECT\s+id(?:\s*,\s*updated_at(?:::\w+\s+AS\s+updated_at_text)?)?\s+FROM\s+galleries/i.test(sql)) {
        const limit = Number(params[0] ?? 80);
        return initialIds
          .filter((id) => !enrichedIds.has(id) && !nonDisplayableIds.has(id))
          .sort((a, b) => b - a)
          .slice(0, limit)
          .map((id) => ({
            id,
            updated_at: "2026-10-10T12:00:00.000Z",
            updated_at_text: "2026-10-10 12:00:00.123456+00",
          }));
      }

      if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
        const id = Number(params[0]);
        enrichedIds.add(id);
        nonDisplayableIds.delete(id);
        upsertedPayloads.set(id, params);
        return [];
      }

      if (/UPDATE\s+galleries\b/i.test(sql)) {
        const id = Number(params[0]);
        if (/enriched_at\s*=\s*(?:CASE[\s\S]*?THEN\s+)?NOW\(\)/i.test(sql)) {
          enrichedIds.add(id);
          return [{ id }];
        }
        if (
          /uploaded_images\s*=\s*0/i.test(sql) ||
          (/uploaded_images\s*=\s*\$2/i.test(sql) &&
            (Number(params[1] ?? 0) <= 0 || params[3] === null))
        ) {
          nonDisplayableIds.add(id);
        }
        return [];
      }

      return [];
    },
  };

  return { db, queries, enrichedIds, nonDisplayableIds, upsertedPayloads };
}

describe("syncGalleryEnrichment", () => {
  it("queries un-enriched Displayable Galleries ordered id DESC, clamps batch cap to <= 80, and idempotently upserts Gallery Enrichment", async () => {
    const candidateIds = Array.from({ length: 100 }, (_, i) => 1001 + i);
    const { db, queries, enrichedIds, upsertedPayloads } =
      createFakeEnrichmentDb(candidateIds);

    const fetchedPaths: string[] = [];
    const fetchJson = vi.fn(async (path: string) => {
      fetchedPaths.push(path);
      const id = Number(path.split("/").pop());
      return makeGalleryDetail(id);
    });

    const result = await syncGalleryEnrichment(db, {
      limit: 150,
      minDelayMs: 0,
      fetchJson,
    });

    expect(result.selectedCount).toBe(80);
    expect(result.enrichedCount).toBe(80);
    expect(result.notFoundCount).toBe(0);
    expect(result.skippedCount).toBe(0);
    expect(result.stoppedEarly).toBe(false);
    expect(result.stopReason).toBeNull();

    // Candidate selection SQL enforces Displayable Gallery, enriched_at IS NULL, id DESC, and clamped LIMIT 80
    const selectQuery = queries.find((q) =>
      /SELECT\s+id(?:\s*,\s*updated_at(?:::\w+\s+AS\s+updated_at_text)?)?\s+FROM\s+galleries/i.test(
        q.sql
      )
    );
    expect(selectQuery).toBeDefined();
    expect(selectQuery!.sql).toMatch(/enriched_at\s+IS\s+NULL/i);
    expect(selectQuery!.sql).toMatch(/uploaded_images\s*>\s*0/i);
    expect(selectQuery!.sql).toMatch(/cover_image_id\s+IS\s+NOT\s+NULL/i);
    expect(selectQuery!.sql).toMatch(/ORDER\s+BY\s+id\s+DESC/i);
    expect(selectQuery!.params[0]).toBe(80);

    // Strictly newest 80 ids fetched in descending order: 1100 down to 1021
    expect(fetchedPaths).toHaveLength(80);
    expect(fetchedPaths[0]).toBe("/v1/gallery/1100");
    expect(fetchedPaths[79]).toBe("/v1/gallery/1021");
    expect(enrichedIds.size).toBe(80);

    // Verify idempotent enrichment payload (cleaned redundant title tags & deduplicated tags)
    const sampleParams = upsertedPayloads.get(1100);
    expect(sampleParams).toBeDefined();
    expect(sampleParams).toContain("Hoshilily");
    expect(sampleParams).toContain("星之迟迟");
    const tagsParam = sampleParams!.find((p) => Array.isArray(p)) as string[];
    expect(tagsParam).toEqual([
      "[XingYan星颜社] Vol.1100 Coser@星之迟迟Hoshilily (70P – 1V)",
      "丝袜",
      "白丝",
    ]);

    // Also respects a lower configured cap
    const lowerRun = await syncGalleryEnrichment(db, {
      limit: 5,
      minDelayMs: 0,
      fetchJson,
    });
    expect(lowerRun.selectedCount).toBe(5);
    expect(lowerRun.enrichedCount).toBe(5);
  });

  it("enforces >= 3500ms pacing between upstream requests and makes zero upstream calls when queue is empty", async () => {
    const emptyDb = createFakeEnrichmentDb([]).db;
    const emptyFetch = vi.fn();
    const emptySleep = vi.fn();

    const emptyResult = await syncGalleryEnrichment(emptyDb, {
      fetchJson: emptyFetch,
      sleep: emptySleep,
    });

    expect(emptyResult).toEqual({
      selectedCount: 0,
      enrichedCount: 0,
      notFoundCount: 0,
      skippedCount: 0,
      stoppedEarly: false,
      stopReason: null,
    });
    expect(emptyFetch).not.toHaveBeenCalled();
    expect(emptySleep).not.toHaveBeenCalled();

    const { db } = createFakeEnrichmentDb([301, 302, 303]);
    let currentTime = 50_000;
    const sleepCalls: number[] = [];
    const requestTimestamps: number[] = [];

    const sleep = vi.fn(async (ms: number) => {
      sleepCalls.push(ms);
      currentTime += ms;
    });
    const fetchJson = vi.fn(async (path: string) => {
      requestTimestamps.push(currentTime);
      const id = Number(path.split("/").pop());
      // Simulate 200ms request duration
      currentTime += 200;
      return makeGalleryDetail(id);
    });

    const result = await syncGalleryEnrichment(db, {
      fetchJson,
      sleep,
      now: () => currentTime,
    });

    expect(result.enrichedCount).toBe(3);
    expect(sleepCalls).toEqual([3300, 3300]);
    expect(requestTimestamps[1]! - requestTimestamps[0]!).toBeGreaterThanOrEqual(
      3500
    );
    expect(requestTimestamps[2]! - requestTimestamps[1]!).toBeGreaterThanOrEqual(
      3500
    );
  });

  it("stops gracefully on 429, 403, and network timeout while preserving prior committed writes for seamless resume", async () => {
    const { db, enrichedIds } = createFakeEnrichmentDb([501, 502, 503, 504]);

    // Run 1: succeeds on 504, hits 429 on 503 -> stops gracefully keeping 504
    const rateLimitResult = await syncGalleryEnrichment(db, {
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        if (path.endsWith("/503")) {
          throw new Error("RATE_LIMIT");
        }
        const id = Number(path.split("/").pop());
        return makeGalleryDetail(id);
      }),
    });

    expect(rateLimitResult).toEqual({
      selectedCount: 4,
      enrichedCount: 1,
      notFoundCount: 0,
      skippedCount: 0,
      stoppedEarly: true,
      stopReason: "rate_limit",
    });
    expect([...enrichedIds]).toEqual([504]);

    // Run 2 (next hourly run): resumes at 503, hits 403 on 502 -> stops gracefully keeping 503
    const forbiddenResult = await syncGalleryEnrichment(db, {
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        if (path.endsWith("/502")) {
          throw new Error("UPSTREAM_FORBIDDEN");
        }
        const id = Number(path.split("/").pop());
        return makeGalleryDetail(id);
      }),
    });

    expect(forbiddenResult).toEqual({
      selectedCount: 3,
      enrichedCount: 1,
      notFoundCount: 0,
      skippedCount: 0,
      stoppedEarly: true,
      stopReason: "forbidden",
    });
    expect([...enrichedIds]).toEqual([504, 503]);

    // Run 3: resumes at 502, hits AbortError/TimeoutError on 501 -> stops gracefully keeping 502
    const timeoutResult = await syncGalleryEnrichment(db, {
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        if (path.endsWith("/501")) {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        const id = Number(path.split("/").pop());
        return makeGalleryDetail(id);
      }),
    });

    expect(timeoutResult).toEqual({
      selectedCount: 2,
      enrichedCount: 1,
      notFoundCount: 0,
      skippedCount: 0,
      stoppedEarly: true,
      stopReason: "timeout",
    });
    expect([...enrichedIds]).toEqual([504, 503, 502]);
  });

  it("dequeues 404 rows with enriched_at = NULL (for future restoration) and fetches directly from upstream ignoring RESIN_IMAGE_PROXY_BASE_URL", async () => {
    const { db, queries, enrichedIds, nonDisplayableIds } =
      createFakeEnrichmentDb([601, 602, 603]);

    const prevProxy = process.env.RESIN_IMAGE_PROXY_BASE_URL;
    process.env.RESIN_IMAGE_PROXY_BASE_URL = "https://resin-proxy.invalid";
    const originalFetch = globalThis.fetch;
    const requestedUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.endsWith("/602")) {
        return new Response("Not Found", { status: 404 });
      }
      const id = Number(url.split("/").pop());
      return new Response(JSON.stringify(makeGalleryDetail(id)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    try {
      const result = await syncGalleryEnrichment(db, {
        minDelayMs: 0,
      });

      expect(result).toEqual({
        selectedCount: 3,
        enrichedCount: 2,
        notFoundCount: 1,
        skippedCount: 0,
        stoppedEarly: false,
        stopReason: null,
      });

      expect(requestedUrls).toEqual([
        "https://veil.ortlinde.com/v1/gallery/603",
        "https://veil.ortlinde.com/v1/gallery/602",
        "https://veil.ortlinde.com/v1/gallery/601",
      ]);

      expect(
        queries.some(
          (q) =>
            /UPDATE\s+galleries/i.test(q.sql) &&
            /uploaded_images\s*=\s*0/i.test(q.sql) &&
            /status\s*=\s*'not_found'/i.test(q.sql) &&
            /enriched_at\s*=\s*NULL/i.test(q.sql) &&
            /updated_at\s+IS\s+NOT\s+DISTINCT\s+FROM\s+\$2::timestamptz/i.test(q.sql) &&
            q.params[0] === 602 &&
            q.params[1] === "2026-10-10 12:00:00.123456+00"
        )
      ).toBe(true);
      expect([...enrichedIds]).toEqual([603, 601]);
      expect([...nonDisplayableIds]).toEqual([602]);

      const rerun = await syncGalleryEnrichment(db, { minDelayMs: 0 });
      expect(rerun.selectedCount).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevProxy === undefined) {
        delete process.env.RESIN_IMAGE_PROXY_BASE_URL;
      } else {
        process.env.RESIN_IMAGE_PROXY_BASE_URL = prevProxy;
      }
    }
  });

  it("aborts immediately on DB write error instead of burning remaining upstream fetches", async () => {
    const db: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        if (/SELECT\s+id(?:\s*,\s*updated_at(?:::\w+\s+AS\s+updated_at_text)?)?\s+FROM\s+galleries/i.test(sql)) {
          return [{ id: 701 }, { id: 702 }, { id: 703 }];
        }
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          throw new Error("DB write failed");
        }
        return [];
      },
    };
    const fetchJson = vi.fn(async (path: string) => {
      const id = Number(path.split("/").pop());
      return makeGalleryDetail(id);
    });

    await expect(
      syncGalleryEnrichment(db, {
        minDelayMs: 0,
        fetchJson,
      })
    ).rejects.toThrow("DB write failed");
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  it("dequeues detail records with uploaded_images=0 or un-uploaded images so they do not clog the hourly queue", async () => {
    const { db, queries, enrichedIds, nonDisplayableIds } =
      createFakeEnrichmentDb([801, 802]);

    const run1 = await syncGalleryEnrichment(db, {
      minDelayMs: 0,
      fetchJson: vi.fn(async (path: string) => {
        const id = Number(path.split("/").pop());
        if (id === 802) {
          return makeGalleryDetail(802, {
            uploaded_images: 0,
            cover: { image_id: 80200, width: 1000, height: 1500, orientation: "portrait" },
          });
        }
        return makeGalleryDetail(id);
      }),
    });

    expect(run1.selectedCount).toBe(2);
    expect(run1.enrichedCount).toBe(1);
    expect(run1.skippedCount).toBe(1);
    expect([...enrichedIds]).toEqual([801]);
    expect([...nonDisplayableIds]).toEqual([802]);
    expect(
      queries.some(
        (q) =>
          /UPDATE\s+galleries/i.test(q.sql) &&
          /updated_at\s*=\s*COALESCE\(GREATEST\(updated_at,\s*\$5::timestamptz\),\s*updated_at\)/i.test(
            q.sql
          ) &&
          /\$5::timestamptz\s*>=\s*updated_at/i.test(q.sql) &&
          /enriched_at\s*=\s*NULL/i.test(q.sql) &&
          q.params[0] === 802 &&
          q.params[1] === 0 &&
          q.params[4] === "2026-10-10T12:00:00.000Z"
      )
    ).toBe(true);

    // Next hourly run must NOT re-select 802
    const run2Fetch = vi.fn();
    const run2 = await syncGalleryEnrichment(db, {
      minDelayMs: 0,
      fetchJson: run2Fetch,
    });
    expect(run2.selectedCount).toBe(0);
    expect(run2Fetch).not.toHaveBeenCalled();

    // Non-authoritative detail (uploaded_images omitted, un-uploaded page-1 images, no cover)
    // must preserve existing display state while enriching metadata + stamping enriched_at so queue advances!
    const {
      db: partialDb,
      queries: partialQueries,
      nonDisplayableIds: partialDelisted,
    } = createFakeEnrichmentDb([901, 902]);
    const partialFetch = vi.fn(async (path: string) => {
      if (path.endsWith("/902")) {
        return makeGalleryDetail(902, {
          uploaded_images: undefined,
          cover: null,
          cover_image_id: undefined,
          images: [
            {
              id: 90201,
              sort_order: 1,
              width: 800,
              height: 1200,
              orientation: "portrait",
              status: "active",
              uploaded: false,
            },
          ],
        });
      }
      return makeGalleryDetail(901);
    });
    const partialRes1 = await syncGalleryEnrichment(partialDb, {
      limit: 1,
      minDelayMs: 0,
      fetchJson: partialFetch,
    });
    expect(partialRes1.enrichedCount).toBe(1);
    expect([...partialDelisted]).toEqual([]);
    expect(
      partialQueries.some((q) => /UPDATE\s+galleries[\s\S]*uploaded_images\s*=/i.test(q.sql))
    ).toBe(false);

    // Run 2 advances to 901 instead of looping on 902 forever
    const partialRes2 = await syncGalleryEnrichment(partialDb, {
      limit: 1,
      minDelayMs: 0,
      fetchJson: partialFetch,
    });
    expect(partialRes2.enrichedCount).toBe(1);
    expect(partialFetch.mock.calls.map((c) => c[0])).toEqual([
      "/v1/gallery/902",
      "/v1/gallery/901",
    ]);

    // P2: When coverless stale detail is rejected by DB version gate (UPDATE returns []),
    // syncGalleryEnrichment counts it as skipped (not enriched) and persists backoff so next run moves on.
    const backoffStore = new Map<string, unknown>();
    const backoffEnriched = new Set<number>();
    const backoffExecuted: Array<{ sql: string; params: unknown[] }> = [];
    const backoffDb: DbClient = {
      async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
        backoffExecuted.push({ sql, params });
        if (/SELECT\s+value\s+FROM\s+sync_state/i.test(sql)) {
          const val = backoffStore.get(String(params[0] ?? ""));
          return val !== undefined ? [{ value: val }] : [];
        }
        if (/INSERT\s+INTO\s+sync_state/i.test(sql)) {
          backoffStore.set(String(params[0] ?? ""), JSON.parse(String(params[1])));
          return [];
        }
        if (/SELECT\s+id[\s\S]*FROM\s+galleries/i.test(sql)) {
          const lim = Number(params[0] ?? 80);
          const exclude = new Set(Array.isArray(params[1]) ? (params[1] as number[]) : []);
          return [912, 911]
            .filter((id) => !backoffEnriched.has(id) && !exclude.has(id))
            .slice(0, lim)
            .map((id) => ({ id, updated_at_text: "2026-10-10T12:00:00.000Z" }));
        }
        if (/UPDATE\s+galleries\b/i.test(sql)) {
          return []; // Simulate stale detail rejected by SQL version check!
        }
        if (/INSERT\s+INTO\s+galleries/i.test(sql)) {
          backoffEnriched.add(Number(params[0]));
          return [];
        }
        return [];
      },
    };
    const backoffFetch = vi.fn(async (path: string) => {
      if (path.endsWith("/912")) {
        return makeGalleryDetail(912, {
          updated_at: "2026-10-01T00:00:00.000Z", // strictly older than DB!
          uploaded_images: undefined,
          cover: null,
          cover_image_id: undefined,
        });
      }
      return makeGalleryDetail(911);
    });

    const bfRun1 = await syncGalleryEnrichment(backoffDb, {
      limit: 1,
      minDelayMs: 0,
      fetchJson: backoffFetch,
    });
    expect(bfRun1.enrichedCount).toBe(0);
    expect(bfRun1.skippedCount).toBe(1);
    expect(backoffStore.has("enrichment_stale_backoff")).toBe(true);

    const bfRun2 = await syncGalleryEnrichment(backoffDb, {
      limit: 1,
      minDelayMs: 0,
      fetchJson: backoffFetch,
    });
    expect(bfRun2.enrichedCount).toBe(1);
    expect(backoffFetch.mock.calls.map((c) => c[0])).toEqual([
      "/v1/gallery/912",
      "/v1/gallery/911",
    ]);
    expect(
      backoffExecuted.some((q) => /NOT\s*\(\s*id\s*=\s*ANY\(\$2::int\[\]\)\)/i.test(q.sql))
    ).toBe(true);

    // P2: Even when an unclassified HTTP 500 aborts mid-batch, earlier stale backoff decisions persist!
    const err500Store = new Map<string, unknown>();
    await expect(
      syncGalleryEnrichment(
        {
          async query(sql: string, params: unknown[] = []): Promise<DbRow[]> {
            if (/SELECT\s+value\s+FROM\s+sync_state/i.test(sql)) return [];
            if (/INSERT\s+INTO\s+sync_state/i.test(sql)) {
              err500Store.set(String(params[0] ?? ""), JSON.parse(String(params[1])));
              return [];
            }
            if (/SELECT\s+id[\s\S]*FROM\s+galleries/i.test(sql)) {
              return [
                { id: 922, updated_at_text: "2026-10-10T12:00:00.000Z" },
                { id: 921, updated_at_text: "2026-10-10T12:00:00.000Z" },
              ];
            }
            if (/UPDATE\s+galleries\b/i.test(sql)) return [];
            return [];
          },
        },
        {
          limit: 2,
          minDelayMs: 0,
          fetchJson: vi.fn(async (path: string) => {
            if (path.endsWith("/921")) {
              throw new Error("API 500: /v1/gallery/921");
            }
            return makeGalleryDetail(922, {
              updated_at: "2026-10-01T00:00:00.000Z",
              uploaded_images: undefined,
              cover: null,
              cover_image_id: undefined,
            });
          }),
        }
      )
    ).rejects.toThrow("API 500");
    expect(err500Store.has("enrichment_stale_backoff")).toBe(true);

    // P2: When batch finishes normally, DB write failure on enrichment_stale_backoff must propagate (not be swallowed)
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(
      syncGalleryEnrichment(
        {
          async query(sql: string): Promise<DbRow[]> {
            if (/SELECT\s+value\s+FROM\s+sync_state/i.test(sql)) return [];
            if (/INSERT\s+INTO\s+sync_state/i.test(sql)) {
              throw new Error("sync_state write failed");
            }
            if (/SELECT\s+id[\s\S]*FROM\s+galleries/i.test(sql)) {
              return [{ id: 931, updated_at_text: "2026-10-10T12:00:00.000Z" }];
            }
            if (/UPDATE\s+galleries\b/i.test(sql)) return [];
            return [];
          },
        },
        {
          limit: 1,
          minDelayMs: 0,
          fetchJson: vi.fn(async () =>
            makeGalleryDetail(931, {
              updated_at: "2026-10-01T00:00:00.000Z",
              uploaded_images: undefined,
              cover: null,
              cover_image_id: undefined,
            })
          ),
        }
      )
    ).rejects.toThrow("sync_state write failed");
    warnSpy.mockRestore();
  });
});
