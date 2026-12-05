import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeUpstreamRateLimit: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  consumeUpstreamRateLimit: mocks.consumeUpstreamRateLimit,
}));

import { getGallery } from "@/lib/api";

const originalFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.consumeUpstreamRateLimit.mockResolvedValue(undefined);
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.useRealTimers();
});

describe("getGallery cache bypass and timeout", () => {
  it("uses next.revalidate=3600 by default and switches to cache: no-store + AbortController timeout when bypassCache is true", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 447,
          title: "Fresh Title",
          images: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await getGallery(447);
    const defaultInit = fetchMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(defaultInit.next).toEqual({ revalidate: 3600 });
    expect(defaultInit.cache).toBeUndefined();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 447,
          title: "Bypassed Title",
          images: [],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const detail = await getGallery("447", { bypassCache: true, timeoutMs: 15_000 });
    expect(detail.title).toBe("Bypassed Title");
    const bypassInit = fetchMock.mock.calls[1]?.[1] as Record<string, unknown>;
    expect(bypassInit.cache).toBe("no-store");
    expect(bypassInit.next).toBeUndefined();
    expect(bypassInit.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts fetch via AbortController when bypassCache request exceeds timeoutMs", async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const promise = getGallery("447", { bypassCache: true, timeoutMs: 1_500 });
    const assertion = expect(promise).rejects.toThrow(/Aborted/);
    await vi.advanceTimersByTimeAsync(1_500);
    await assertion;
  });
});
