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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const CREATE_USER_SESSIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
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

const CREATE_ACCOUNT_INDEXES_SQL = [
  `CREATE INDEX IF NOT EXISTS user_sessions_user_expires_idx ON user_sessions (user_id, expires_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_sessions_expires_idx ON user_sessions (expires_at)`,
  `CREATE INDEX IF NOT EXISTS verification_codes_lookup_idx ON verification_codes (purpose, target_email_lower, created_at DESC) WHERE consumed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS verification_codes_user_idx ON verification_codes (user_id, purpose, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_bookmarks_user_created_idx ON user_bookmarks (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_likes_user_created_idx ON user_likes (user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS user_likes_gallery_idx ON user_likes (gallery_id)`,
  `CREATE INDEX IF NOT EXISTS user_view_history_user_viewed_idx ON user_view_history (user_id, last_viewed_at DESC)`,
];

/**
 * Idempotently initialize or migrate Member account and interaction tables
 * on Neon Postgres without altering the public `galleries` table.
 */
export async function ensureAccountSchema(db: DbClient): Promise<void> {
  await db.query(CREATE_USERS_TABLE_SQL);
  await db.query(CREATE_USER_SESSIONS_TABLE_SQL);
  await db.query(CREATE_VERIFICATION_CODES_TABLE_SQL);
  await db.query(CREATE_USER_BOOKMARKS_TABLE_SQL);
  await db.query(CREATE_USER_LIKES_TABLE_SQL);
  await db.query(CREATE_USER_VIEW_HISTORY_TABLE_SQL);

  for (const sql of CREATE_ACCOUNT_INDEXES_SQL) {
    await db.query(sql);
  }
}
