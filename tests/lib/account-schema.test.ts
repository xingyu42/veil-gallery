import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureAccountSchema } from "@/lib/account-schema";
import type { DbClient, DbRow } from "@/lib/db";

describe("account-schema", () => {
  it("idempotently creates all 6 account and interaction tables plus indexes without touching galleries", async () => {
    const executedSql: string[] = [];
    const db: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        executedSql.push(sql);
        return [];
      },
    };

    await ensureAccountSchema(db);
    const joined = executedSql.join("\n");

    for (const table of [
      "users",
      "user_sessions",
      "verification_codes",
      "user_bookmarks",
      "user_likes",
      "user_view_history",
    ]) {
      expect(joined).toMatch(
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, "i")
      );
    }

    for (const idx of [
      "user_sessions_user_expires_idx",
      "user_sessions_expires_idx",
      "verification_codes_lookup_idx",
      "verification_codes_user_idx",
      "user_bookmarks_user_created_idx",
      "user_likes_user_created_idx",
      "user_likes_gallery_idx",
      "user_view_history_user_viewed_idx",
    ]) {
      expect(joined).toMatch(
        new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${idx}\\b`, "i")
      );
    }

    // Never modifies galleries table or adds FK to galleries
    expect(joined).not.toMatch(/ALTER\s+TABLE\s+galleries/i);
    expect(joined).not.toMatch(/REFERENCES\s+galleries\b/i);

    // Email columns remain nullable until verified
    expect(joined).toMatch(/\bemail_lower\s+TEXT\s+UNIQUE\b/i);
    expect(joined).not.toMatch(/\bemail_lower\s+TEXT\s+NOT\s+NULL/i);
  });

  it("is wired into scripts/db-migrate.ts alongside ensureSearchSchema", () => {
    const migrateSrc = readFileSync(
      resolve(process.cwd(), "scripts/db-migrate.ts"),
      "utf8"
    );
    expect(migrateSrc).toContain("ensureSearchSchema");
    expect(migrateSrc).toContain("ensureAccountSchema");
  });
});
