import { describe, expect, it, vi } from "vitest";
import type { DbClient, DbRow } from "@/lib/db";
import {
  ADMIN_AUDIT_LOCK_ID,
  ADMIN_AUDIT_MAX_ROWS,
  buildAdminAuditCteFragment,
  listAdminAuditLogs,
  recordAdminAuditLog,
} from "@/lib/admin-audit";

describe("admin-audit", () => {
  it("inserts an audit log entry and trims rows beyond the newest 1,000 serialized under advisory lock", async () => {
    expect(ADMIN_AUDIT_MAX_ROWS).toBe(1000);
    expect(ADMIN_AUDIT_LOCK_ID).toBe(704200101);
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        return [{ id: 1001 }];
      }),
    };

    await recordAdminAuditLog(db, {
      actorUserId: 1,
      actorUsername: "admin",
      action: "user.ban",
      targetType: "user",
      targetId: 42,
      summary: "停用账号 TestMember",
      metadata: { reason: "spam", rollbackLikes: true },
    });

    expect(queries).toHaveLength(1);
    const call = queries[0]!;
    expect(call.sql).toMatch(/WITH\s+audit_lock\s+AS/i);
    expect(call.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(call.sql).toMatch(/audit_inserted\s+AS/i);
    expect(call.sql).toMatch(/INSERT\s+INTO\s+admin_audit_logs/i);
    expect(call.sql).toMatch(/DELETE\s+FROM\s+admin_audit_logs/i);
    expect(call.sql).toMatch(/ORDER\s+BY\s+created_at\s+DESC,\s*id\s+DESC/i);
    expect(call.sql).toMatch(/OFFSET\s+\$8/i);
    expect(call.params).toEqual([
      1,
      "admin",
      "user.ban",
      "user",
      "42",
      "停用账号 TestMember",
      JSON.stringify({ reason: "spam", rollbackLikes: true }),
      999,
    ]);
  });

  it("builds composable transactional audit CTE fragments with optional condition and dynamic jsonb merge", () => {
    const fragment = buildAdminAuditCteFragment(
      {
        actorUserId: 1,
        actorUsername: "admin",
        action: "user.ban",
        targetType: "user",
        targetId: "12",
        summary: "停用成员 SpamUser",
        metadata: { targetUsername: "SpamUser" },
      },
      {
        paramStart: 4,
        conditionSql: "EXISTS (SELECT 1 FROM banned_user)",
        metadataMergeSql:
          "jsonb_build_object('revokedLikesCount', (SELECT COUNT(*)::int FROM deleted_likes))",
      }
    );

    expect(fragment.sql).toMatch(/pg_advisory_xact_lock\(704200101\)/i);
    expect(fragment.sql).toMatch(/WHERE\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+banned_user\s*\)/i);
    expect(fragment.sql).toMatch(/\$10::jsonb\s*\|\|\s*jsonb_build_object/i);
    expect(fragment.sql).toMatch(/OFFSET\s+\$11/i);
    expect(fragment.params).toEqual([
      1,
      "admin",
      "user.ban",
      "user",
      "12",
      "停用成员 SpamUser",
      JSON.stringify({ targetUsername: "SpamUser" }),
      999,
    ]);
  });

  it("lists paginated audit logs in reverse chronological order with metadata parsing and total count", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const db: DbClient = {
      query: vi.fn(async (sql: string, params: unknown[] = []): Promise<DbRow[]> => {
        queries.push({ sql, params });
        if (/COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) {
          return [{ total: 30 }];
        }
        return [
          {
            id: "12",
            actor_user_id: "1",
            actor_username: "admin",
            action: "gallery.hide",
            target_type: "gallery",
            target_id: "447",
            summary: "屏蔽图集 #447",
            metadata: '{"reason":"dmca"}',
            created_at: new Date("2026-12-06T01:00:00.000Z"),
          },
          {
            id: 11,
            actor_user_id: null,
            actor_username: "admin",
            action: "site.registration",
            target_type: "site_controls",
            target_id: null,
            summary: "暂停开放注册",
            metadata: { paused: true },
            created_at: "2026-12-05T12:00:00.000Z",
          },
        ];
      }),
    };

    const page = await listAdminAuditLogs(db, { limit: 2, offset: 4 });
    expect(page).toEqual({
      items: [
        {
          id: 12,
          actorUserId: 1,
          actorUsername: "admin",
          action: "gallery.hide",
          targetType: "gallery",
          targetId: "447",
          summary: "屏蔽图集 #447",
          metadata: { reason: "dmca" },
          createdAt: "2026-12-06T01:00:00.000Z",
        },
        {
          id: 11,
          actorUserId: null,
          actorUsername: "admin",
          action: "site.registration",
          targetType: "site_controls",
          targetId: null,
          summary: "暂停开放注册",
          metadata: { paused: true },
          createdAt: "2026-12-05T12:00:00.000Z",
        },
      ],
      total: 30,
      has_next: true,
      next_offset: 6,
    });

    const listQuery = queries.find((q) => /LIMIT\s+\$1\s+OFFSET\s+\$2/i.test(q.sql));
    expect(listQuery).toBeDefined();
    expect(listQuery!.params).toEqual([2, 4]);
  });
});
