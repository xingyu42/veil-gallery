import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeUpstreamRateLimit: vi.fn(),
  unstableCache: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  consumeUpstreamRateLimit: mocks.consumeUpstreamRateLimit,
}));

vi.mock("next/cache", () => ({ unstable_cache: mocks.unstableCache }));

import { getGallery, getGalleryImages, getImageMeta } from "@/lib/api";
import { PUBLIC_CATALOG_CACHE_TAG, UPSTREAM_JSON_CACHE_TAG } from "@/lib/search-cache";

const originalFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.consumeUpstreamRateLimit.mockResolvedValue(undefined);
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("getGallery cache bypass and timeout", () => {
  it("uses uncached transport in Vitest and applies an AbortController timeout on bypass", async () => {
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
    expect(defaultInit.next).toBeUndefined();
    expect(defaultInit.cache).toBe("no-store");
    expect(mocks.unstableCache).not.toHaveBeenCalled();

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

it("charges image metadata and gallery image pages only on Data Cache misses", async () => {
  vi.stubEnv("VITEST", "");
  vi.stubEnv("NODE_ENV", "development");
  const cache = new Map<string, unknown>();
  mocks.unstableCache.mockImplementation((loader, keys: string[]) => async () => {
    const key = JSON.stringify(keys);
    if (!cache.has(key)) cache.set(key, await loader());
    return cache.get(key);
  });
  const fetchMock = vi.fn<typeof fetch>(async (url) => {
    const data = String(url).endsWith("/meta")
      ? { id: 13, gallery: { id: 447 } }
      : { items: [{ id: 13, sort_order: 1 }], total: 1 };
    return Response.json(data);
  });
  global.fetch = fetchMock;

  await expect(getImageMeta(13)).resolves.toMatchObject({ id: 13 });
  await expect(getImageMeta(13)).resolves.toMatchObject({ id: 13 });
  await expect(getGalleryImages(447)).resolves.toMatchObject({ items: [{ id: 13 }] });
  await expect(getGalleryImages(447)).resolves.toMatchObject({ items: [{ id: 13 }] });

  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(mocks.consumeUpstreamRateLimit).toHaveBeenCalledTimes(2);
  expect(mocks.unstableCache).toHaveBeenCalledWith(
    expect.any(Function),
    expect.any(Array),
    expect.objectContaining({
      revalidate: 86400,
      tags: [UPSTREAM_JSON_CACHE_TAG],
    })
  );
  expect(mocks.unstableCache).toHaveBeenCalledWith(
    expect.any(Function),
    expect.any(Array),
    expect.objectContaining({
      revalidate: 300,
      tags: [UPSTREAM_JSON_CACHE_TAG],
    })
  );
  for (const call of mocks.unstableCache.mock.calls) {
    const opts = call[2] as { tags?: string[] } | undefined;
    expect(opts?.tags ?? []).not.toContain(PUBLIC_CATALOG_CACHE_TAG);
  }
});
