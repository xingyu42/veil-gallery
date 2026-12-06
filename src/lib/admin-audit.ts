import {
  type AdminAuditLogItem,
  type AdminAuditLogsResponse,
  toIsoString,
} from "./account-types";
import type { DbClient, DbRow } from "./db";

export const ADMIN_AUDIT_MAX_ROWS = 1_000;
export const ADMIN_AUDIT_LOCK_ID = 704200101;

export interface RecordAdminAuditLogInput {
  actorUserId: number | null;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId?: string | number | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

function parseMetadataObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function mapAuditLogRow(row: DbRow): AdminAuditLogItem {
  const actorUserId =
    row.actor_user_id === null || row.actor_user_id === undefined
      ? null
      : Number(row.actor_user_id);

  return {
    id: Number(row.id),
    actorUserId:
      actorUserId !== null && Number.isSafeInteger(actorUserId)
        ? actorUserId
        : null,
    actorUsername: String(row.actor_username ?? ""),
    action: String(row.action ?? ""),
    targetType: String(row.target_type ?? ""),
    targetId:
      row.target_id === null || row.target_id === undefined
        ? null
        : String(row.target_id),
    summary: String(row.summary ?? ""),
    metadata: parseMetadataObject(row.metadata),
    createdAt: toIsoString(row.created_at),
  };
}

export interface AdminAuditCteOptions {
  /** Starting `$N` placeholder index (1-based). Consumes 8 sequential parameters. */
  paramStart: number;
  /** Optional SQL boolean condition gating both lock acquisition and audit insert. */
  conditionSql?: string;
  /** Optional SQL jsonb expression merged onto `metadata` via `||` (e.g. dynamic counts). */
  metadataMergeSql?: string;
}

export interface AdminAuditCteFragment {
  /** CTE clauses (`audit_lock`, `audit_inserted`, `audit_trimmed`) without leading `WITH`. */
  sql: string;
  /** Parameter values matching `$paramStart..$(paramStart + 7)`. */
  params: unknown[];
}

/**
 * Build composable PostgreSQL Writable CTE clauses (`audit_lock`, `audit_inserted`,
 * `audit_trimmed`) that serialize audit insertion and 1,000-row trimming under
 * `pg_advisory_xact_lock(704200101)` inside the same DB transaction as an admin mutation.
 */
export function buildAdminAuditCteFragment(
  entry: RecordAdminAuditLogInput,
  options: AdminAuditCteOptions
): AdminAuditCteFragment {
  const targetId =
    entry.targetId === undefined || entry.targetId === null
      ? null
      : String(entry.targetId);
  const metadataJson = JSON.stringify(entry.metadata ?? {});
  // Keep newest (MAX - 1) pre-existing rows + 1 newly inserted row = MAX total rows.
  const keepPreExisting = Math.max(0, ADMIN_AUDIT_MAX_ROWS - 1);

  const p = options.paramStart;
  const whereClause = options.conditionSql
    ? `\n  WHERE ${options.conditionSql}`
    : "";
  const metadataExpr = options.metadataMergeSql
    ? `($${p + 6}::jsonb || ${options.metadataMergeSql})`
    : `$${p + 6}::jsonb`;

  const sql = `audit_lock AS (
  SELECT pg_advisory_xact_lock(${ADMIN_AUDIT_LOCK_ID}) AS locked${whereClause}
),
audit_inserted AS (
  INSERT INTO admin_audit_logs (
    actor_user_id,
    actor_username,
    action,
    target_type,
    target_id,
    summary,
    metadata
  )
  SELECT $${p}, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, $${p + 5}, ${metadataExpr}
  FROM audit_lock
  RETURNING id
),
audit_trimmed AS (
  DELETE FROM admin_audit_logs
  WHERE id IN (
    SELECT id
    FROM admin_audit_logs
    ORDER BY created_at DESC, id DESC
    OFFSET $${p + 7}
  )
    AND EXISTS (SELECT 1 FROM audit_inserted)
)`;

  return {
    sql,
    params: [
      entry.actorUserId,
      entry.actorUsername,
      entry.action,
      entry.targetType,
      targetId,
      entry.summary,
      metadataJson,
      keepPreExisting,
    ],
  };
}

/**
 * Append one administrative action to `admin_audit_logs` and trim rows
 * beyond the newest `1,000` entries inside a single serialized atomic PostgreSQL CTE.
 */
export async function recordAdminAuditLog(
  db: DbClient,
  entry: RecordAdminAuditLogInput
): Promise<void> {
  const auditCte = buildAdminAuditCteFragment(entry, { paramStart: 1 });
  await db.query(
    `WITH ${auditCte.sql}
     SELECT id FROM audit_inserted`,
    auditCte.params
  );
}

/**
 * List `admin_audit_logs` in reverse chronological order with total count.
 */
export async function listAdminAuditLogs(
  db: DbClient,
  options: { limit: number; offset: number }
): Promise<AdminAuditLogsResponse> {
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit)));
  const offset = Math.max(0, Math.floor(options.offset));

  const [rows, countRows] = await Promise.all([
    db.query(
      `SELECT
         id,
         actor_user_id,
         actor_username,
         action,
         target_type,
         target_id,
         summary,
         metadata,
         created_at
       FROM admin_audit_logs
       ORDER BY created_at DESC, id DESC
       LIMIT $1 OFFSET $2`,
      [limit, offset]
    ),
    db.query(`SELECT COUNT(*)::int AS total FROM admin_audit_logs`),
  ]);

  const items = rows.map(mapAuditLogRow);
  const total = Number(countRows[0]?.total ?? 0);
  const next_offset = offset + items.length;
  const has_next = next_offset < total;

  return {
    items,
    total,
    has_next,
    next_offset,
  };
}
