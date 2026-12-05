import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  unstable_cache: vi.fn(
    <T>(loader: () => Promise<T>) =>
      () =>
        loader()
  ),
}));

vi.mock("next/cache", () => ({
  unstable_cache: mocks.unstable_cache,
}));

import {
  PUBLIC_CATALOG_CACHE_TAG,
  withSearchCache,
} from "@/lib/search-cache";

describe("search-cache", () => {
  const originalVitest = process.env.VITEST;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalVitest === undefined) {
      delete process.env.VITEST;
    } else {
      process.env.VITEST = originalVitest;
    }
    if (originalNodeEnv === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        originalNodeEnv;
    }
    vi.clearAllMocks();
  });

  it("attaches PUBLIC_CATALOG_CACHE_TAG (plus optional extra tags) to unstable_cache outside test env", async () => {
    expect(PUBLIC_CATALOG_CACHE_TAG).toBe("veil-catalog");

    delete process.env.VITEST;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";

    const res = await withSearchCache(
      ["search-api", "cosplay"],
      300,
      async () => ({ items: [1, 2] }),
      ["custom-tag"]
    );
    expect(res).toEqual({ items: [1, 2] });
    expect(mocks.unstable_cache).toHaveBeenCalledWith(
      expect.any(Function),
      ["veil-search", JSON.stringify(["search-api", "cosplay"])],
      {
        revalidate: 300,
        tags: ["veil-catalog", "custom-tag"],
      }
    );
  });
});
