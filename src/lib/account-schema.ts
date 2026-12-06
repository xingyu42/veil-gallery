import type { DbClient } from "./db";

const CREATE_USERS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  email TEXT,
  email_lower TEXT UNIQUE,
  email_verified_at TIMESTAMPTZ,
  history_paused BOOLEAN NOT NULL DEFAULT FALSE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  disabled_at TIMESTAMPTZ,
  disabled_reason TEXT,
  session_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const ALTER_USERS_COLUMNS_SQL = [
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin'))`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_reason TEXT`,
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version BIGINT NOT NULL DEFAULT 1`,
];

const CREATE_USER_SESSIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
`;

const ALTER_USER_SESSIONS_COLUMNS_SQL = [
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'user_sessions'
      AND column_name = 'session_version'
  ) THEN
    ALTER TABLE user_sessions
      ADD COLUMN session_version BIGINT NOT NULL DEFAULT 1;
    UPDATE user_sessions s
    SET session_version = u.session_version
    FROM users u
    WHERE s.user_id = u.id;
  END IF;
END
$$`,
];

const DEDUPE_ACTIVE_VERIFICATION_CODES_SQL = `
UPDATE verification_codes vc
SET consumed_at = NOW()
FROM (
  SELECT id
  FROM (
    SELECT id,
           ROW_NUMBER() OVER (PARTITION BY user_id, purpose ORDER BY created_at DESC, id DESC) AS rn
    FROM verification_codes
    WHERE consumed_at IS NULL
  ) ranked
  WHERE rn > 1
) dup
WHERE vc.id = dup.id
  AND vc.consumed_at IS NULL
`;

const CREATE_VERIFICATION_CODES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS verification_codes (
  id BIGSERIAL PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('bind_email', 'reset_password')),
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_email_lower TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const CREATE_USER_BOOKMARKS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS user_bookmarks (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gallery_id INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, gallery_id)
);
`;

const CREATE_USER_LIKES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS user_likes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gallery_id INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, gallery_id)
);
`;

const CREATE_USER_VIEW_HISTORY_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS user_view_history (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gallery_id INTEGER NOT NULL,
  last_viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, gallery_id)
);
`;

const CREATE_ADMIN_AUDIT_LOGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const CREATE_ACCOUNT_INDEXES_SQL = [
  `CREATE INDEX IF NOT EXISTS users_created_at_idx ON users (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS users_role_idx ON users (role) WHERE role = 'admin'`,
  `CREATE INDEX IF NOT EXISTS users_disabled_at_idx ON users (disabled_at) WHERE disabled_at IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS user_sessions_user_expires_idx ON user_sessions (user_id, expires_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_sessions_expires_idx ON user_sessions (expires_at)`,
  `CREATE INDEX IF NOT EXISTS verification_codes_lookup_idx ON verification_codes (purpose, target_email_lower, created_at DESC) WHERE consumed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS verification_codes_user_idx ON verification_codes (user_id, purpose, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS verification_codes_active_user_purpose_uidx ON verification_codes (user_id, purpose) WHERE consumed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS user_bookmarks_user_created_idx ON user_bookmarks (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_likes_user_created_idx ON user_likes (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_likes_gallery_idx ON user_likes (gallery_id)`,
  `CREATE INDEX IF NOT EXISTS user_view_history_user_viewed_idx ON user_view_history (user_id, last_viewed_at DESC)`,
  `CREATE INDEX IF NOT EXISTS admin_audit_logs_created_idx ON admin_audit_logs (created_at DESC, id DESC)`,
];

/**
 * Idempotently initialize or migrate Member & admin account, interaction,
 * and audit log tables on Neon Postgres without altering the public `galleries` table.
 */
export async function ensureAccountSchema(db: DbClient): Promise<void> {
  await db.query(CREATE_USERS_TABLE_SQL);
  await db.query(CREATE_USER_SESSIONS_TABLE_SQL);
  await db.query(CREATE_VERIFICATION_CODES_TABLE_SQL);
  await db.query(CREATE_USER_BOOKMARKS_TABLE_SQL);
  await db.query(CREATE_USER_LIKES_TABLE_SQL);
  await db.query(CREATE_USER_VIEW_HISTORY_TABLE_SQL);
  await db.query(CREATE_ADMIN_AUDIT_LOGS_TABLE_SQL);

  for (const sql of ALTER_USERS_COLUMNS_SQL) {
    await db.query(sql);
  }

  for (const sql of ALTER_USER_SESSIONS_COLUMNS_SQL) {
    await db.query(sql);
  }

  await db.query(DEDUPE_ACTIVE_VERIFICATION_CODES_SQL);

  for (const sql of CREATE_ACCOUNT_INDEXES_SQL) {
    await db.query(sql);
  }
}
