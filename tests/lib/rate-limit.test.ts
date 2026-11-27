import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/redis", () => ({
  getRedis: () => null,
}));

import {
  checkImageUpstreamRateLimit,
  imageProxyRateLimit,
} from "@/lib/rate-limit";

describe("imageProxyRateLimit", () => {
  const originalEnv = process.env.IMAGE_PROXY_RATE_LIMIT;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.IMAGE_PROXY_RATE_LIMIT;
    } else {
      process.env.IMAGE_PROXY_RATE_LIMIT = originalEnv;
    }
  });

  it("defaults to 100 for direct mode and 3000 for Resin mode", () => {
    delete process.env.IMAGE_PROXY_RATE_LIMIT;

    expect(imageProxyRateLimit()).toBe(100);
    expect(imageProxyRateLimit(false)).toBe(100);
    expect(imageProxyRateLimit(true)).toBe(3000);
  });

  it.each(["", "0", "-10", "not-a-number", "12.5"])(
    "falls back to mode defaults when IMAGE_PROXY_RATE_LIMIT is invalid (%j)",
    (raw) => {
      process.env.IMAGE_PROXY_RATE_LIMIT = raw;

      expect(imageProxyRateLimit(false)).toBe(100);
      expect(imageProxyRateLimit(true)).toBe(3000);
    }
  );

  it("overrides both modes when IMAGE_PROXY_RATE_LIMIT is a valid positive integer", () => {
    process.env.IMAGE_PROXY_RATE_LIMIT = "5000";

    expect(imageProxyRateLimit(false)).toBe(5000);
    expect(imageProxyRateLimit(true)).toBe(5000);
  });

  it("uses the mode-specific default limit in checkImageUpstreamRateLimit fail-open result", async () => {
    delete process.env.IMAGE_PROXY_RATE_LIMIT;

    await expect(checkImageUpstreamRateLimit(true)).resolves.toEqual({
      allowed: true,
      limit: 3000,
      remaining: 3000,
      resetMs: 0,
    });

    await expect(checkImageUpstreamRateLimit(false)).resolves.toEqual({
      allowed: true,
      limit: 100,
      remaining: 100,
      resetMs: 0,
    });
  });
});
