import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_UNAVAILABLE_MESSAGE } from "@/lib/account-types";
import {
  ADMIN_RETURN_STORAGE_KEY,
  formatBatchFailureDetails,
  formatBatchSummary,
  formatUtc8DateTime,
  requestAdminJson,
  resolveAdminReturnPath,
  runAdminBatch,
  sanitizeAdminReturnPath,
  saveAdminReturnPath,
} from "@/lib/admin-client";

const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("admin-client", () => {
  it("formats ISO timestamps deterministically in UTC+8 and handles invalid values safely", () => {
    expect(formatUtc8DateTime("2026-12-06T02:30:45.000Z")).toBe(
      "2026-12-06 10:30:45"
    );
    expect(formatUtc8DateTime("2026-12-05T20:00:00.000Z")).toBe(
      "2026-12-06 04:00:00"
    );
    expect(formatUtc8DateTime("not-a-date")).toBe("not-a-date");
    expect(formatUtc8DateTime("")).toBe("—");
  });

  it("requestAdminJson parses JSON success, server errors, fallback status, AbortError, and network failures", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, count: 3 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const okRes = await requestAdminJson<{ ok: boolean; count: number }>(
      "/api/admin/overview"
    );
    expect(okRes).toEqual({ ok: true, data: { ok: true, count: 3 } });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/admin/overview",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      })
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "请求参数错误" }), { status: 400 })
    );
    expect(
      await requestAdminJson("/api/admin/users", { method: "POST" })
    ).toEqual({
      ok: false,
      error: "请求参数错误",
    });

    fetchMock.mockResolvedValueOnce(new Response("bad gateway", { status: 502 }));
    expect(
      await requestAdminJson("/api/admin/galleries", {
        fallbackError: "操作失败",
      })
    ).toEqual({
      ok: false,
      error: "操作失败 (502)",
    });

    fetchMock.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    expect(await requestAdminJson("/api/admin/overview")).toEqual({
      ok: false,
      error: "",
    });

    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    expect(await requestAdminJson("/api/admin/overview")).toEqual({
      ok: false,
      error: ACCOUNT_UNAVAILABLE_MESSAGE,
    });
  });

  it("sanitizes admin return paths and blocks open redirects or /admin loops", () => {
    expect(sanitizeAdminReturnPath("/gallery/13980")).toBe("/gallery/13980");
    expect(sanitizeAdminReturnPath("/search?q=Sophia&category=MetArt#top")).toBe(
      "/search?q=Sophia&category=MetArt#top"
    );
    expect(sanitizeAdminReturnPath("/")).toBe("/");
    expect(sanitizeAdminReturnPath("/me?tab=bookmarks")).toBe(
      "/me?tab=bookmarks"
    );

    expect(sanitizeAdminReturnPath("/admin")).toBeNull();
    expect(sanitizeAdminReturnPath("/admin?tab=catalog")).toBeNull();
    expect(sanitizeAdminReturnPath("/admin/settings")).toBeNull();
    expect(sanitizeAdminReturnPath("//evil.com/phish")).toBeNull();
    expect(sanitizeAdminReturnPath("/\\evil.com/phish")).toBeNull();
    expect(sanitizeAdminReturnPath("https://evil.com/gallery/1")).toBeNull();
    expect(sanitizeAdminReturnPath("javascript:alert(1)")).toBeNull();
    expect(sanitizeAdminReturnPath("/gallery/1\nfoo")).toBeNull();
    expect(sanitizeAdminReturnPath("")).toBeNull();
    expect(sanitizeAdminReturnPath(null)).toBeNull();
  });

  it("saves and resolves return path from sessionStorage, falls back to same-origin referrer, and defaults to /", () => {
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    const store = new Map<string, string>();
    const sessionStorageMock = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };

    try {
      (globalThis as Record<string, unknown>).window = {
        location: {
          origin: "https://veil.example.com",
          pathname: "/gallery/13980",
          search: "?from=feed",
          hash: "#top",
        },
        sessionStorage: sessionStorageMock,
      };
      (globalThis as Record<string, unknown>).document = { referrer: "" };

      // 1. Saves current storefront location and ignores /admin overwrites
      saveAdminReturnPath();
      expect(store.get(ADMIN_RETURN_STORAGE_KEY)).toBe(
        "/gallery/13980?from=feed#top"
      );
      saveAdminReturnPath("/admin?tab=members");
      expect(store.get(ADMIN_RETURN_STORAGE_KEY)).toBe(
        "/gallery/13980?from=feed#top"
      );
      expect(resolveAdminReturnPath()).toBe("/gallery/13980?from=feed#top");

      // 2. Falls back to same-origin non-admin referrer when storage is empty (e.g. opened in new tab)
      store.clear();
      (globalThis as Record<string, unknown>).document = {
        referrer: "https://veil.example.com/search?q=MetArt",
      };
      expect(resolveAdminReturnPath()).toBe("/search?q=MetArt");
      expect(store.get(ADMIN_RETURN_STORAGE_KEY)).toBe("/search?q=MetArt");

      // 3. Rejects cross-origin or /admin referrer and falls back to "/"
      store.clear();
      (globalThis as Record<string, unknown>).document = {
        referrer: "https://other.example.com/gallery/1",
      };
      expect(resolveAdminReturnPath()).toBe("/");

      (globalThis as Record<string, unknown>).document = {
        referrer: "https://veil.example.com/admin?tab=audit",
      };
      expect(resolveAdminReturnPath()).toBe("/");
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
      if (origDocument === undefined) {
        delete (globalThis as Record<string, unknown>).document;
      } else {
        (globalThis as Record<string, unknown>).document = origDocument;
      }
    }
  });

  it("runAdminBatch executes sequentially, reports progress, and aggregates succeeded/failed/skipped outcomes", async () => {
    const order: number[] = [];
    const progressCalls: Array<[number, number]> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const result = await runAdminBatch(
      [10, 20, 30, 40],
      async (id) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await Promise.resolve();
        order.push(id);
        inFlight -= 1;
        if (id === 20) return { ok: false, error: "无权限" };
        if (id === 30) return { ok: true, skipped: true };
        return { ok: true };
      },
      {
        onProgress: (done, total) => progressCalls.push([done, total]),
      }
    );

    expect(maxInFlight).toBe(1);
    expect(order).toEqual([10, 20, 30, 40]);
    expect(progressCalls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
    expect(result.total).toBe(4);
    expect(result.succeeded).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.errors).toEqual([{ item: 20, error: "无权限" }]);

    // Stops cleanly on AbortSignal and converts thrown errors into failed outcomes
    const controller = new AbortController();
    const seen: number[] = [];
    const abortedRes = await runAdminBatch(
      [1, 2, 3],
      async (id) => {
        seen.push(id);
        if (id === 1) throw new Error("网络超时");
        controller.abort();
        return { ok: true };
      },
      { signal: controller.signal }
    );
    expect(seen).toEqual([1, 2]);
    expect(abortedRes.aborted).toBe(true);
    expect(abortedRes.failed).toBe(1);
    expect(abortedRes.succeeded).toBe(1);
    expect(abortedRes.errors).toEqual([{ item: 1, error: "网络超时" }]);

    expect(
      formatBatchFailureDetails(
        [
          { item: 101, error: "无权限" },
          { item: 102, error: "网络超时" },
          { item: 103, error: "已删除" },
          { item: 104, error: "限流" },
        ],
        (id) => `#${id}`
      )
    ).toBe("部分失败（共 4 项）：#101：无权限；#102：网络超时；#103：已删除；另有 1 项失败");

    expect(
      formatBatchFailureDetails(
        [{ item: 201, error: "网络超时" }],
        (id) => `#${id}`,
        { allFailed: true }
      )
    ).toBe("操作失败（共 1 项）：#201：网络超时");
  });

  it("formatBatchSummary classifies full success, partial failure, total failure, and all-skipped outcomes", () => {
    expect(
      formatBatchSummary("屏蔽图集", { succeeded: 3, failed: 0, skipped: 0 })
    ).toEqual({
      tone: "success",
      message: "已屏蔽图集 3 项",
    });

    expect(
      formatBatchSummary("屏蔽图集", { succeeded: 2, failed: 0, skipped: 1 })
    ).toEqual({
      tone: "success",
      message: "已屏蔽图集 2 项（跳过 1 项）",
    });

    expect(
      formatBatchSummary("停用成员", { succeeded: 2, failed: 1, skipped: 1 })
    ).toEqual({
      tone: "warning",
      message: "停用成员完成：成功 2 项，失败 1 项，跳过 1 项",
    });

    expect(
      formatBatchSummary("刷新元数据", { succeeded: 0, failed: 2, skipped: 0 })
    ).toEqual({
      tone: "error",
      message: "刷新元数据失败（共 2 项）",
    });

    expect(
      formatBatchSummary("恢复展示", { succeeded: 0, failed: 0, skipped: 3 })
    ).toEqual({
      tone: "warning",
      message: "未执行变更：所选 3 项均无需恢复展示",
    });
  });
});
