import type {
  AdminAuditLogItem,
  AdminAuditLogsResponse,
} from "./account-types";
import type { DbClient, DbRow } from "./db";

export const ADMIN_AUDIT_MAX_ROWS = 1_000;

export interface RecordAdminAuditLogInput {
  actorUserId: number | null;
  actorUsername: string;
  action: string;
  targetType: string;
  targetId?: string | number | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
    return value;
  }
  return new Date(0).toISOString();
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

/**
 * Append one administrative action to `admin_audit_logs` and trim rows
 * beyond the newest `1,000` entries inside a single atomic PostgreSQL CTE.
 */
export async function recordAdminAuditLog(
  db: DbClient,
  entry: RecordAdminAuditLogInput
): Promise<void> {
  const targetId =
    entry.targetId === undefined || entry.targetId === null
      ? null
      : String(entry.targetId);
  const metadataJson = JSON.stringify(entry.metadata ?? {});

  // Keep newest (MAX - 1) pre-existing rows + 1 newly inserted row = MAX total rows.
  const keepPreExisting = Math.max(0, ADMIN_AUDIT_MAX_ROWS - 1);

  await db.query(
    `WITH inserted AS (
       INSERT INTO admin_audit_logs (
         actor_user_id,
         actor_username,
         action,
         target_type,
         target_id,
         summary,
         metadata
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING id
     ),
     trimmed AS (
       DELETE FROM admin_audit_logs
       WHERE id IN (
         SELECT id
         FROM admin_audit_logs
         ORDER BY created_at DESC, id DESC
         OFFSET $8
       )
         AND EXISTS (SELECT 1 FROM inserted)
     )
     SELECT id FROM inserted`,
    [
      entry.actorUserId,
      entry.actorUsername,
      entry.action,
      entry.targetType,
      targetId,
      entry.summary,
      metadataJson,
      keepPreExisting,
    ]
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
