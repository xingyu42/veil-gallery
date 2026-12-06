import { describe, expect, it, vi } from "vitest";
import { issueVerificationCode } from "@/lib/auth-verification";
import type { DbClient, DbRow } from "@/lib/db";
import { verifyVerificationCodeHash } from "@/lib/email-resend";

describe("auth-verification", () => {
  it("invalidates prior active codes before inserting in issueVerificationCode so PostgreSQL never hits 23505 on resend", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [{ id: 1042 }];
      }),
    };

    const result = await issueVerificationCode(db, {
      purpose: "bind_email",
      userId: 7,
      emailLower: "alice@qq.com",
      ttlMinutes: 10,
    });

    expect(result.codeId).toBe(1042);
    expect(result.code).toMatch(/^\d{6}$/);
    expect(queries).toHaveLength(1);

    const { sql, params } = queries[0]!;
    expect(params[0]).toBe(7);
    expect(params[1]).toBe("bind_email");
    expect(params[2]).toBe("alice@qq.com");
    expect(verifyVerificationCodeHash(result.code, String(params[3]))).toBe(true);

    // inv CTE must RETURNING id and main INSERT SELECT must explicitly depend on inv
    // via CROSS JOIN (SELECT COUNT(*) ... FROM inv) so PostgreSQL drains inv before INSERT.
    expect(sql).toMatch(
      /inv\s+AS\s*\([\s\S]*UPDATE\s+verification_codes[\s\S]*SET\s+consumed_at\s*=\s*NOW\(\)[\s\S]*RETURNING\s+id\s*\)/i
    );
    expect(sql).toMatch(
      /INSERT\s+INTO\s+verification_codes[\s\S]*SELECT\s+\$2,\s*locked_user\.id,\s*\$3,\s*\$4,\s*\$5::timestamptz[\s\S]*FROM\s+locked_user[\s\S]*CROSS\s+JOIN\s*\(\s*SELECT\s+COUNT\(\*\)\s+AS\s+invalidated_count\s+FROM\s+inv\s*\)\s+AS\s+_inv_done[\s\S]*RETURNING\s+id/i
    );
  });

  it("retries once automatically on PostgreSQL 23505 unique violation and rethrows if the retry also hits 23505", async () => {
    const pgUniqueErr = Object.assign(new Error("duplicate key value violates unique constraint"), {
      code: "23505",
    });

    // 1. First attempt throws 23505 -> retries once and succeeds
    const retryDb: DbClient = {
      query: vi
        .fn()
        .mockRejectedValueOnce(pgUniqueErr)
        .mockResolvedValueOnce([{ id: 2048 }]),
    };
    const recovered = await issueVerificationCode(retryDb, {
      purpose: "reset_password",
      userId: 9,
      emailLower: "bob@qq.com",
      ttlMinutes: 10,
    });
    expect(recovered.codeId).toBe(2048);
    expect(recovered.code).toMatch(/^\d{6}$/);
    expect(retryDb.query).toHaveBeenCalledTimes(2);

    // 2. Two consecutive 23505 errors -> throws after max 2 attempts
    const failingDb: DbClient = {
      query: vi
        .fn()
        .mockRejectedValueOnce(pgUniqueErr)
        .mockRejectedValueOnce(pgUniqueErr),
    };
    await expect(
      issueVerificationCode(failingDb, {
        purpose: "reset_password",
        userId: 9,
        emailLower: "bob@qq.com",
        ttlMinutes: 10,
      })
    ).rejects.toThrow("duplicate key value violates unique constraint");
    expect(failingDb.query).toHaveBeenCalledTimes(2);
  });
});
