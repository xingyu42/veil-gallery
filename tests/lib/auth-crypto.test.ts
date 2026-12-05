import { describe, expect, it } from "vitest";
import {
  formatEmailMasked,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
  verifyPasswordOrDummy,
} from "@/lib/auth-crypto";

describe("auth-crypto", () => {
  it("hashes passwords with scrypt (N=16384,r=8,p=1) and unique random salts", async () => {
    const hashA = await hashPassword("  secret 密码 123  ");
    const hashB = await hashPassword("  secret 密码 123  ");

    expect(hashA).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hashB).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(hashA).not.toBe(hashB);

    expect(await verifyPassword("  secret 密码 123  ", hashA)).toBe(true);
    expect(await verifyPassword("secret 密码 123", hashA)).toBe(false);
    expect(await verifyPassword("wrong-password", hashA)).toBe(false);
  });

  it("rejects malformed hashes safely and executes dummy scrypt when hash is missing", async () => {
    expect(await verifyPassword("password123", "")).toBe(false);
    expect(await verifyPassword("password123", "scrypt$16384$8$1$zz$aa")).toBe(false);
    expect(
      await verifyPassword("password123", "scrypt$1048576$8$1$0011223344556677$00")
    ).toBe(false);

    expect(await verifyPasswordOrDummy("password123", null)).toBe(false);
    expect(await verifyPasswordOrDummy("password123", undefined)).toBe(false);
    expect(await verifyPasswordOrDummy("password123", "malformed")).toBe(false);

    const validHash = await hashPassword("valid-pass-123");
    expect(await verifyPasswordOrDummy("valid-pass-123", validHash)).toBe(true);
    expect(await verifyPasswordOrDummy("wrong-pass-123", validHash)).toBe(false);
  });

  it("generates base64url session tokens and SHA-256 hex digests", () => {
    const t1 = generateSessionToken();
    const t2 = generateSessionToken();

    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t2).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t1).not.toBe(t2);

    const digest1 = hashSessionToken(t1);
    const digest1Again = hashSessionToken(t1);
    const digest2 = hashSessionToken(t2);

    expect(digest1).toMatch(/^[0-9a-f]{64}$/);
    expect(digest1).toBe(digest1Again);
    expect(digest1).not.toBe(digest2);
  });

  it("masks email addresses cleanly without leaking full local part", () => {
    expect(formatEmailMasked("abcdef@qq.com")).toBe("ab***@qq.com");
    expect(formatEmailMasked("alice@gmail.com")).toBe("al***@gmail.com");
    expect(formatEmailMasked("ab@163.com")).toBe("a***@163.com");
    expect(formatEmailMasked("a@qq.com")).toBe("a***@qq.com");
    expect(formatEmailMasked(null)).toBeNull();
    expect(formatEmailMasked("not-an-email")).toBeNull();
  });
});
