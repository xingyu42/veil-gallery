import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  UNBOUND_EMAIL_WARNING,
  validateEmail,
  validatePassword,
  validateUsername,
  validateVerificationCode,
} from "@/lib/account-types";

describe("account-types", () => {
  it("keeps src/lib/account-types.ts free of Node builtins and server-only imports", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/lib/account-types.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/from\s+["']node:/);
    expect(source).not.toMatch(/from\s+["']next\/server["']/);
    expect(source).not.toMatch(/from\s+["']\.\/(?:db|redis|auth-)/);
  });

  it("exposes calm Chinese copy free of backend jargon", () => {
    expect(ACCOUNT_UNAVAILABLE_MESSAGE).toBe("账号服务暂时繁忙，请稍后再试");
    expect(UNBOUND_EMAIL_WARNING).toContain("未绑定邮箱将无法找回密码");
    for (const copy of [ACCOUNT_UNAVAILABLE_MESSAGE, UNBOUND_EMAIL_WARNING]) {
      expect(copy).not.toMatch(/Neon|Postgres|Redis|SQL|API|Cookie|源站|数据库|索引/i);
    }
  });

  it("validates and trims usernames while preserving original case and blocking reserved names", () => {
    expect(validateUsername("  Alice_01-x  ")).toEqual({
      ok: true,
      username: "Alice_01-x",
      usernameLower: "alice_01-x",
    });
    expect(validateUsername("abc")).toEqual({
      ok: true,
      username: "abc",
      usernameLower: "abc",
    });
    expect(validateUsername("a".repeat(24))).toEqual({
      ok: true,
      username: "a".repeat(24),
      usernameLower: "a".repeat(24),
    });

    expect(validateUsername("ab").ok).toBe(false);
    expect(validateUsername("a".repeat(25)).ok).toBe(false);
    expect(validateUsername("alice 1").ok).toBe(false);
    expect(validateUsername("alice!").ok).toBe(false);
    expect(validateUsername("用户名1").ok).toBe(false);
    expect(validateUsername(null).ok).toBe(false);

    for (const reserved of [
      "admin",
      "Admin",
      "admin_01",
      "root",
      "root-ops",
      "system",
      "null",
      "undefined",
      "veil",
      "veil_official",
    ]) {
      expect(validateUsername(reserved).ok).toBe(false);
    }
  });

  it("validates passwords 8..128 chars without silent trimming and allows Unicode/spaces", () => {
    expect(validatePassword("  pass  ")).toEqual({
      ok: true,
      password: "  pass  ",
    });
    expect(validatePassword("密码123456")).toEqual({
      ok: true,
      password: "密码123456",
    });
    expect(validatePassword("x".repeat(128))).toEqual({
      ok: true,
      password: "x".repeat(128),
    });

    expect(validatePassword("1234567").ok).toBe(false);
    expect(validatePassword("x".repeat(129)).ok).toBe(false);
    expect(validatePassword(12345678).ok).toBe(false);
  });

  it("validates standard emails and 6-digit verification codes", () => {
    expect(validateEmail("  Alice@QQ.COM ")).toEqual({
      ok: true,
      email: "Alice@QQ.COM",
      emailLower: "alice@qq.com",
    });
    expect(validateEmail("user.name+tag@mail.company.co.jp").ok).toBe(true);
    expect(validateEmail("bad-email").ok).toBe(false);
    expect(validateEmail("a@b").ok).toBe(false);
    expect(validateEmail("a b@qq.com").ok).toBe(false);
    expect(validateEmail("a..b@qq.com").ok).toBe(false);

    expect(validateVerificationCode(" 042918 ")).toEqual({
      ok: true,
      code: "042918",
    });
    expect(validateVerificationCode("12345").ok).toBe(false);
    expect(validateVerificationCode("12345a").ok).toBe(false);
  });
});
