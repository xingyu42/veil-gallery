import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_UNAVAILABLE_MESSAGE } from "@/lib/account-types";
import { formatUtc8DateTime, requestAdminJson } from "@/lib/admin-client";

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
});
