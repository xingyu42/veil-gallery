import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redis: null as unknown,
  slidingWindowCalls: [] as Array<{ tokens: number; window: string }>,
  ratelimitInstances: [] as Array<{ prefix: string; limiter: unknown }>,
  limitImpl: vi.fn(),
}));

vi.mock("@/lib/redis", () => ({
  getRedis: () => mocks.redis,
}));

vi.mock("@upstash/ratelimit", () => {
  class MockRatelimit {
    static slidingWindow = vi.fn((tokens: number, window: string) => {
      const cfg = { tokens, window };
      mocks.slidingWindowCalls.push(cfg);
      return cfg;
    });

    readonly prefix: string;

    constructor(opts: { prefix: string; limiter: unknown }) {
      this.prefix = opts.prefix;
      mocks.ratelimitInstances.push({ prefix: opts.prefix, limiter: opts.limiter });
    }

    limit(key: string) {
      return mocks.limitImpl(this.prefix, key);
    }
  }
  return { Ratelimit: MockRatelimit };
});

import {
  checkAuthEmailCooldownRateLimit,
  checkAuthEmailHourEmailRateLimit,
  checkAuthEmailHourIpRateLimit,
  checkAuthLoginIpRateLimit,
  checkAuthLoginUserRateLimit,
  checkAuthRegisterRateLimit,
  checkGalleryViewIpRateLimit,
  checkImageUpstreamRateLimit,
  checkMeInteractRateLimit,
  checkMeSensitivePasswordRateLimit,
  imageProxyRateLimit,
} from "@/lib/rate-limit";

beforeEach(() => {
  mocks.redis = null;
  mocks.limitImpl.mockReset();
  mocks.slidingWindowCalls.length = 0;
  mocks.ratelimitInstances.length = 0;
});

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

describe("account and interaction rate limiters", () => {
  it("fails open with spec-configured limits when Redis is not configured", async () => {
    mocks.redis = null;

    await expect(checkAuthRegisterRateLimit("1.2.3.4")).resolves.toMatchObject({
      allowed: true,
      limit: 5,
    });
    await expect(checkAuthLoginIpRateLimit("1.2.3.4")).resolves.toMatchObject({
      allowed: true,
      limit: 20,
    });
    await expect(checkAuthLoginUserRateLimit("alice")).resolves.toMatchObject({
      allowed: true,
      limit: 10,
    });
    await expect(
      checkAuthEmailCooldownRateLimit("bind_email", "a@qq.com")
    ).resolves.toMatchObject({
      allowed: true,
      limit: 1,
    });
    await expect(
      checkAuthEmailHourEmailRateLimit("a@qq.com")
    ).resolves.toMatchObject({
      allowed: true,
      limit: 5,
    });
    await expect(checkAuthEmailHourIpRateLimit("1.2.3.4")).resolves.toMatchObject({
      allowed: true,
      limit: 10,
    });
    await expect(checkMeInteractRateLimit(42)).resolves.toMatchObject({
      allowed: true,
      limit: 60,
    });
    await expect(checkMeSensitivePasswordRateLimit(42)).resolves.toMatchObject({
      allowed: true,
      limit: 10,
    });
    await expect(checkGalleryViewIpRateLimit("1.2.3.4")).resolves.toMatchObject({
      allowed: true,
      limit: 30,
    });
  });

  it("configures exact Upstash sliding windows, prefixes, and keys and returns 429 metadata when denied", async () => {
    mocks.redis = { fake: true };
    const now = Date.now();
    mocks.limitImpl.mockResolvedValue({
      success: false,
      limit: 5,
      remaining: 0,
      reset: now + 45_000,
    });

    const reg = await checkAuthRegisterRateLimit("203.0.113.9");
    expect(reg.allowed).toBe(false);
    expect(reg.limit).toBe(5);
    expect(reg.remaining).toBe(0);
    expect(reg.resetMs).toBeGreaterThan(0);

    await checkAuthLoginIpRateLimit("203.0.113.9");
    await checkAuthLoginUserRateLimit("Alice_01");
    await checkAuthEmailCooldownRateLimit("reset_password", "Alice@QQ.COM");
    await checkAuthEmailHourEmailRateLimit("Alice@QQ.COM");
    await checkAuthEmailHourIpRateLimit("203.0.113.9");
    await checkMeInteractRateLimit(77);
    await checkMeSensitivePasswordRateLimit(77);
    await checkGalleryViewIpRateLimit("203.0.113.9");

    expect(mocks.limitImpl.mock.calls).toEqual([
      ["rl:auth-register", "203.0.113.9"],
      ["rl:auth-login-ip", "203.0.113.9"],
      ["rl:auth-login-user", "alice_01"],
      ["rl:auth-email-cooldown", "reset_password:alice@qq.com"],
      ["rl:auth-email-hour", "email:alice@qq.com"],
      ["rl:auth-email-hour", "ip:203.0.113.9"],
      ["rl:me-interact", "user:77"],
      ["rl:me-sensitive-pwd", "user:77"],
      ["rl:view-ip", "203.0.113.9"],
    ]);

    expect(mocks.ratelimitInstances).toEqual([
      { prefix: "rl:auth-register", limiter: { tokens: 5, window: "3600 s" } },
      { prefix: "rl:auth-login-ip", limiter: { tokens: 20, window: "900 s" } },
      { prefix: "rl:auth-login-user", limiter: { tokens: 10, window: "900 s" } },
      { prefix: "rl:auth-email-cooldown", limiter: { tokens: 1, window: "60 s" } },
      { prefix: "rl:auth-email-hour", limiter: { tokens: 5, window: "3600 s" } },
      { prefix: "rl:auth-email-hour", limiter: { tokens: 10, window: "3600 s" } },
      { prefix: "rl:me-interact", limiter: { tokens: 60, window: "60 s" } },
      { prefix: "rl:me-sensitive-pwd", limiter: { tokens: 10, window: "900 s" } },
      { prefix: "rl:view-ip", limiter: { tokens: 30, window: "60 s" } },
    ]);
  });

  it("fails open when Upstash Redis throws during a check", async () => {
    mocks.redis = { fake: true };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.limitImpl.mockRejectedValue(new Error("redis timeout"));

    await expect(checkAuthRegisterRateLimit("1.2.3.4")).resolves.toMatchObject({
      allowed: true,
      limit: 5,
      remaining: -1,
      resetMs: 0,
    });
    errSpy.mockRestore();
  });
});
