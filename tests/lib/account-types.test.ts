import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  ADMIN_GALLERY_FILTERS,
  ADMIN_TABS,
  ADMIN_USER_FILTERS,
  INTERACTIONS_BROADCAST_CHANNEL,
  INTERACTION_CHANGE_EVENT,
  ME_INTERACTIONS_MAX_IDS,
  ME_PAGING_MAX_OFFSET,
  ME_TABS,
  UNBOUND_EMAIL_WARNING,
  normalizeAdminGalleryFilter,
  normalizeAdminTab,
  normalizeAdminUserFilter,
  normalizeMeTab,
  parseMePaging,
  parsePositiveIntId,
  parsePositiveIntIdList,
  toIsoString,
  toOptionalIso,
  validateEmail,
  validateMePaging,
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

  it("parses positive 32-bit gallery IDs, deduplicates lists, and caps at 50", () => {
    expect(ME_INTERACTIONS_MAX_IDS).toBe(50);
    expect(INTERACTIONS_BROADCAST_CHANNEL).toBe("veil-interactions");
    expect(INTERACTION_CHANGE_EVENT).toBe("veil:interaction-change");

    expect(parsePositiveIntId("447")).toBe(447);
    expect(parsePositiveIntId(" 12 ")).toBe(12);
    expect(parsePositiveIntId(99)).toBe(99);
    expect(parsePositiveIntId("0")).toBeNull();
    expect(parsePositiveIntId("-5")).toBeNull();
    expect(parsePositiveIntId("12abc")).toBeNull();
    expect(parsePositiveIntId("1.5")).toBeNull();
    expect(parsePositiveIntId("2147483648")).toBeNull();
    expect(parsePositiveIntId(null)).toBeNull();

    expect(parsePositiveIntIdList("3, 1, 3, -2, 0, abc, 2147483648, 2")).toEqual([
      3, 1, 2,
    ]);
    expect(parsePositiveIntIdList("")).toEqual([]);
    expect(parsePositiveIntIdList(null)).toEqual([]);

    const sixty = Array.from({ length: 60 }, (_, idx) => idx + 1).join(",");
    const capped = parsePositiveIntIdList(sixty);
    expect(capped).toHaveLength(50);
    expect(capped[0]).toBe(1);
    expect(capped[49]).toBe(50);
  });

  it("normalizes /me tab params safely to bookmarks fallback", () => {
    expect(ME_TABS).toEqual(["bookmarks", "likes", "history", "settings"]);
    expect(normalizeMeTab("bookmarks")).toBe("bookmarks");
    expect(normalizeMeTab("likes")).toBe("likes");
    expect(normalizeMeTab("  history  ")).toBe("history");
    expect(normalizeMeTab("settings")).toBe("settings");
    expect(normalizeMeTab(["history", "likes"])).toBe("history");
    expect(normalizeMeTab("bogus")).toBe("bookmarks");
    expect(normalizeMeTab("")).toBe("bookmarks");
    expect(normalizeMeTab(undefined)).toBe("bookmarks");
    expect(normalizeMeTab(null)).toBe("bookmarks");
  });

  it("normalizes /admin tab params safely to overview fallback", () => {
    expect(ADMIN_TABS).toEqual(["overview", "members", "catalog", "audit"]);
    expect(normalizeAdminTab("overview")).toBe("overview");
    expect(normalizeAdminTab("members")).toBe("members");
    expect(normalizeAdminTab("  CATALOG  ")).toBe("catalog");
    expect(normalizeAdminTab("audit")).toBe("audit");
    expect(normalizeAdminTab(["audit", "members"])).toBe("audit");
    expect(normalizeAdminTab("bogus")).toBe("overview");
    expect(normalizeAdminTab("")).toBe("overview");
    expect(normalizeAdminTab(undefined)).toBe("overview");
    expect(normalizeAdminTab(null)).toBe("overview");
  });

  it("parses and clamps /me paging query params cleanly and caps offsets at ME_PAGING_MAX_OFFSET", () => {
    expect(ME_PAGING_MAX_OFFSET).toBe(100_000);
    expect(parseMePaging(new URLSearchParams())).toEqual({
      limit: 24,
      offset: 0,
    });
    expect(parseMePaging(new URLSearchParams("limit=99&offset=-5"))).toEqual({
      limit: 48,
      offset: 0,
    });
    expect(parseMePaging(new URLSearchParams("limit=0&offset=10"))).toEqual({
      limit: 1,
      offset: 10,
    });
    expect(parseMePaging(new URLSearchParams("limit=abc&offset=xyz"))).toEqual({
      limit: 24,
      offset: 0,
    });
    expect(
      parseMePaging(
        new URLSearchParams("limit=12abc&offset=999999999999999999999999")
      )
    ).toEqual({
      limit: 24,
      offset: ME_PAGING_MAX_OFFSET,
    });
  });

  it("strictly validates paging query params via validateMePaging and rejects invalid/oversized offsets", () => {
    expect(validateMePaging(new URLSearchParams())).toEqual({
      ok: true,
      limit: 24,
      offset: 0,
    });
    expect(validateMePaging(new URLSearchParams("limit=100&offset=100000"))).toEqual({
      ok: true,
      limit: 48,
      offset: 100_000,
    });
    for (const invalid of [
      "limit=0",
      "limit=-1",
      "limit=abc",
      "limit=12abc",
      "limit=999999999999999999999",
      "offset=-1",
      "offset=abc",
      "offset=1.5",
      "offset=100001",
      "offset=999999999999999999999",
    ]) {
      expect(validateMePaging(new URLSearchParams(invalid))).toEqual({
        ok: false,
        error: "无效的分页参数",
      });
    }
  });

  it("normalizes admin user filter values safely to all fallback", () => {
    expect(ADMIN_USER_FILTERS).toEqual(["all", "disabled", "verified"]);
    expect(normalizeAdminUserFilter("all")).toBe("all");
    expect(normalizeAdminUserFilter("disabled")).toBe("disabled");
    expect(normalizeAdminUserFilter("  VERIFIED  ")).toBe("verified");
    expect(normalizeAdminUserFilter("unknown")).toBe("all");
    expect(normalizeAdminUserFilter(null)).toBe("all");
  });

  it("normalizes admin gallery filter values safely to all fallback", () => {
    expect(ADMIN_GALLERY_FILTERS).toEqual(["all", "hidden", "unenriched"]);
    expect(normalizeAdminGalleryFilter("all")).toBe("all");
    expect(normalizeAdminGalleryFilter("hidden")).toBe("hidden");
    expect(normalizeAdminGalleryFilter("  UNENRICHED  ")).toBe("unenriched");
    expect(normalizeAdminGalleryFilter(["hidden", "all"])).toBe("hidden");
    expect(normalizeAdminGalleryFilter("unknown")).toBe("all");
    expect(normalizeAdminGalleryFilter(null)).toBe("all");
  });

  it("normalizes database timestamps via toOptionalIso and toIsoString cleanly", () => {
    const epoch = "1970-01-01T00:00:00.000Z";
    expect(toOptionalIso(null)).toBeNull();
    expect(toOptionalIso(undefined)).toBeNull();
    expect(toOptionalIso("")).toBeNull();
    expect(toOptionalIso(new Date("2026-10-10T12:00:00.000Z"))).toBe(
      "2026-10-10T12:00:00.000Z"
    );
    expect(toOptionalIso(new Date(Number.NaN))).toBeNull();
    expect(toOptionalIso("2026-10-10T12:00:00Z")).toBe(
      "2026-10-10T12:00:00.000Z"
    );
    expect(toOptionalIso("unparseable")).toBe("unparseable");

    expect(toIsoString(null)).toBe(epoch);
    expect(toIsoString(undefined)).toBe(epoch);
    expect(toIsoString("")).toBe(epoch);
    expect(toIsoString(new Date("2026-12-06T01:00:00.000Z"))).toBe(
      "2026-12-06T01:00:00.000Z"
    );
    expect(toIsoString("2026-12-06T01:00:00+00:00")).toBe(
      "2026-12-06T01:00:00.000Z"
    );
  });
});
