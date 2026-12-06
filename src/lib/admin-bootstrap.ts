import { randomBytes } from "node:crypto";
import { hashPassword } from "./auth-crypto";
import { evictSessionCaches } from "./auth-session";
import { getDb, type DbClient } from "./db";
import { isPgUniqueViolation, sanitizeDbErrorMessage } from "./db-error";

export interface InitialAdminResult {
  created: boolean;
  username: "admin";
  temporaryPassword: string | null;
}

export interface ResetAdminPasswordResult {
  userId: number;
  username: "admin";
  temporaryPassword: string;
}

let bootstrapPromise: Promise<void> | null = null;

/**
 * Generate a 20-character URL-safe high-entropy one-time bootstrap password (`15` random bytes -> base64url).
 */
export function generateBootstrapPassword(): string {
  return randomBytes(15).toString("base64url");
}

export function formatCredentialBanner(
  heading: string,
  username: string,
  password: string,
  note: string
): string {
  const lines = [
    heading,
    `  username: ${username}`,
    `  password: ${password}`,
    `  ${note}`,
  ];
  const width = Math.max(...lines.map((line) => line.length)) + 2;
  const border = `+${"-".repeat(width)}+`;
  const body = lines.map((line) => `| ${line.padEnd(width - 1)}|`);
  return [border, ...body, border].join("\n");
}

/**
 * Idempotently ensure an initial `admin` Administrator account exists.
 * - Zero writes and zero log output if an admin or `admin` username already exists.
 * - Uses atomic `INSERT ... SELECT ... WHERE NOT EXISTS ... RETURNING id` and prints
 *   the one-time generated password ONLY when a row is actually inserted.
 */
export async function ensureInitialAdmin(
  db: DbClient
): Promise<InitialAdminResult> {
  const existing = await db.query(
    `SELECT 1 FROM users WHERE role = 'admin' OR username_lower = 'admin' LIMIT 1`
  );
  if (existing.length > 0) {
    return { created: false, username: "admin", temporaryPassword: null };
  }

  const temporaryPassword = generateBootstrapPassword();
  const passwordHash = await hashPassword(temporaryPassword);

  let inserted;
  try {
    inserted = await db.query(
      `INSERT INTO users (username, username_lower, password_hash, role, must_change_password)
       SELECT 'admin', 'admin', $1, 'admin', TRUE
       WHERE NOT EXISTS (
         SELECT 1 FROM users WHERE role = 'admin' OR username_lower = 'admin'
       )
       RETURNING id`,
      [passwordHash]
    );
  } catch (error) {
    if (isPgUniqueViolation(error)) {
      return { created: false, username: "admin", temporaryPassword: null };
    }
    throw error;
  }

  if (inserted.length === 0 || inserted[0]?.id == null) {
    return { created: false, username: "admin", temporaryPassword: null };
  }

  console.log(
    formatCredentialBanner(
      "[Veil Gallery] Initial Administrator Account Created",
      "admin",
      temporaryPassword,
      "Please sign in at /admin and change this initial password immediately."
    )
  );

  return {
    created: true,
    username: "admin",
    temporaryPassword,
  };
}

/**
 * Fail-open process-memoized bootstrap wrapper invoked during Node.js server startup.
 * Never throws so unconfigured or unmigrated databases do not block app boot.
 */
export function bootstrapInitialAdminSafely(): Promise<void> {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      try {
        const db = getDb();
        if (!db) return;
        await ensureInitialAdmin(db);
      } catch (error) {
        console.warn(
          "[admin-bootstrap] Initial admin bootstrap skipped:",
          sanitizeDbErrorMessage(error)
        );
      }
    })();
  }
  return bootstrapPromise;
}

function extractTokenHashes(raw: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        list = parsed;
      }
    } catch {
      list = [];
    }
  }
  return list.filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );
}

/**
 * Insert or reset the `admin` account with a fresh 20-char one-time password,
 * clear any disabled flags, enforce `must_change_password = TRUE`, bump
 * `session_version`, and revoke all sessions in one atomic Writable CTE.
 */
export async function resetAdminPassword(
  db: DbClient
): Promise<ResetAdminPasswordResult> {
  const temporaryPassword = generateBootstrapPassword();
  const passwordHash = await hashPassword(temporaryPassword);

  const rows = await db.query(
    `WITH upserted AS (
       INSERT INTO users (
         username,
         username_lower,
         password_hash,
         role,
         must_change_password,
         disabled_at,
         disabled_reason
       )
       VALUES ('admin', 'admin', $1, 'admin', TRUE, NULL, NULL)
       ON CONFLICT (username_lower) DO UPDATE SET
         password_hash = EXCLUDED.password_hash,
         role = 'admin',
         must_change_password = TRUE,
         disabled_at = NULL,
         disabled_reason = NULL,
         session_version = users.session_version + 1,
         updated_at = NOW()
       RETURNING id, session_version
     ),
     deleted_sessions AS (
       DELETE FROM user_sessions
       WHERE user_id IN (SELECT id FROM upserted)
       RETURNING token_hash
     )
     SELECT
       u.id,
       u.session_version,
       (SELECT json_agg(token_hash) FROM deleted_sessions) AS token_hashes
     FROM upserted u`,
    [passwordHash]
  );

  const row = rows[0];
  const userId = Number(row?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error("Failed to reset admin password");
  }

  const parsedVersion = Number(row?.session_version);
  const minSessionVersion =
    Number.isSafeInteger(parsedVersion) && parsedVersion >= 1
      ? parsedVersion
      : undefined;
  const tokenHashes = extractTokenHashes(row?.token_hashes);

  try {
    await evictSessionCaches(tokenHashes, {
      userId,
      minSessionVersion,
      clearDisabled: true,
    });
  } catch (error) {
    console.warn(
      "[admin-bootstrap] Failed to evict admin session caches in Redis:",
      sanitizeDbErrorMessage(error)
    );
  }

  return {
    userId,
    username: "admin",
    temporaryPassword,
  };
}
