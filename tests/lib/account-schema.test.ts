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
      "admin_audit_logs",
    ]) {
      expect(joined).toMatch(
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, "i")
      );
    }

    for (const col of [
      "role",
      "must_change_password",
      "disabled_at",
      "disabled_reason",
      "session_version",
    ]) {
      expect(joined).toMatch(
        new RegExp(
          `ALTER\\s+TABLE\\s+users\\s+ADD\\s+COLUMN\\s+IF\\s+NOT\\s+EXISTS\\s+${col}\\b`,
          "i"
        )
      );
    }
    expect(joined).toMatch(/\bsession_version\s+BIGINT\s+NOT\s+NULL\s+DEFAULT\s+1\b/i);
    expect(joined).toMatch(
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+user_sessions\s*\([\s\S]*\bsession_version\s+BIGINT\s+NOT\s+NULL\s+DEFAULT\s+1\b[\s\S]*\)/i
    );
    expect(joined).toMatch(
      /DO\s+\$\$[\s\S]*IF\s+NOT\s+EXISTS\s*\([\s\S]*FROM\s+information_schema\.columns[\s\S]*table_name\s*=\s*'user_sessions'[\s\S]*column_name\s*=\s*'session_version'[\s\S]*\)\s+THEN[\s\S]*ALTER\s+TABLE\s+user_sessions[\s\S]*ADD\s+COLUMN\s+session_version\s+BIGINT\s+NOT\s+NULL\s+DEFAULT\s+1;[\s\S]*UPDATE\s+user_sessions\s+s[\s\S]*SET\s+session_version\s*=\s*u\.session_version[\s\S]*FROM\s+users\s+u[\s\S]*WHERE\s+s\.user_id\s*=\s*u\.id;[\s\S]*END\s+IF;[\s\S]*END[\s\S]*\$\$/i
    );

    for (const idx of [
      "users_created_at_idx",
      "users_role_idx",
      "users_disabled_at_idx",
      "user_sessions_user_expires_idx",
      "user_sessions_expires_idx",
      "verification_codes_lookup_idx",
      "verification_codes_user_idx",
      "user_bookmarks_user_created_idx",
      "user_likes_user_created_idx",
      "user_likes_gallery_idx",
      "user_view_history_user_viewed_idx",
      "admin_audit_logs_created_idx",
    ]) {
      expect(joined).toMatch(
        new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${idx}\\b`, "i")
      );
    }

    expect(joined).toMatch(
      /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+verification_codes_active_user_purpose_uidx\s+ON\s+verification_codes\s*\(\s*user_id,\s*purpose\s*\)\s+WHERE\s+consumed_at\s+IS\s+NULL/i
    );

    const roleAlterIdx = executedSql.findIndex((sql) =>
      /ALTER\s+TABLE\s+users\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+role\b/i.test(sql)
    );
    const roleIdxCreateIdx = executedSql.findIndex((sql) =>
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+users_role_idx\b/i.test(sql)
    );
    const disabledAlterIdx = executedSql.findIndex((sql) =>
      /ALTER\s+TABLE\s+users\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+disabled_at\b/i.test(
        sql
      )
    );
    const disabledIdxCreateIdx = executedSql.findIndex((sql) =>
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+users_disabled_at_idx\b/i.test(sql)
    );
    const dedupeCodesIdx = executedSql.findIndex((sql) =>
      /UPDATE\s+verification_codes\s+vc[\s\S]*ROW_NUMBER\(\)\s+OVER\s*\(\s*PARTITION\s+BY\s+user_id,\s*purpose/i.test(
        sql
      )
    );
    const activeCodeUidxCreateIdx = executedSql.findIndex((sql) =>
      /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+verification_codes_active_user_purpose_uidx\b/i.test(
        sql
      )
    );
    expect(roleAlterIdx).toBeGreaterThan(-1);
    expect(roleIdxCreateIdx).toBeGreaterThan(roleAlterIdx);
    expect(disabledAlterIdx).toBeGreaterThan(-1);
    expect(disabledIdxCreateIdx).toBeGreaterThan(disabledAlterIdx);
    expect(dedupeCodesIdx).toBeGreaterThan(-1);
    expect(activeCodeUidxCreateIdx).toBeGreaterThan(dedupeCodesIdx);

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
