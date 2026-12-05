import { describe, expect, it } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import { ensureSearchSchema } from "@/lib/search-schema";
import { DISPLAYABLE_GALLERY_SQL } from "@/lib/search-sql";

describe("search-schema", () => {
  it("adds hidden_at column to galleries and creates galleries_hidden_at_idx before pg_trgm setup", async () => {
    const executedSql: string[] = [];
    const db: DbClient = {
      async query(sql: string): Promise<DbRow[]> {
        executedSql.push(sql);
        return [];
      },
    };

    await ensureSearchSchema(db);
    const joined = executedSql.join("\n");

    expect(joined).toMatch(/\bhidden_at\s+TIMESTAMPTZ\b/i);
    expect(joined).toMatch(
      /ALTER\s+TABLE\s+galleries\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+hidden_at\s+TIMESTAMPTZ/i
    );
    expect(joined).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+galleries_hidden_at_idx\s+ON\s+galleries\s*\(\s*hidden_at\s+DESC\s*,\s*id\s+DESC\s*\)\s*WHERE\s+hidden_at\s+IS\s+NOT\s+NULL/i
    );

    const alterIndex = executedSql.findIndex((sql) =>
      /ALTER\s+TABLE\s+galleries\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+hidden_at/i.test(
        sql
      )
    );
    const hiddenIdxIndex = executedSql.findIndex((sql) =>
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+galleries_hidden_at_idx/i.test(sql)
    );
    expect(alterIndex).toBeGreaterThan(-1);
    expect(hiddenIdxIndex).toBeGreaterThan(alterIndex);

    // Ticket 03 owns DISPLAYABLE_GALLERY_SQL hidden_at enforcement.
    expect(DISPLAYABLE_GALLERY_SQL).toBe(
      "uploaded_images > 0 AND cover_image_id IS NOT NULL AND hidden_at IS NULL"
    );
  });
});
