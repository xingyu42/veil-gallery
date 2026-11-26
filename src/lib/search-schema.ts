import type { DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { DISPLAYABLE_GALLERY_SQL } from "./search-sql";
import { readSyncState, upsertSyncState } from "./search-sync-helpers";

export const SEARCH_CAPABILITIES_KEY = "search_capabilities";

export interface SearchCapabilities {
  pg_search: boolean;
  pg_trgm: boolean;
  checked_at: string;
}

const CREATE_GALLERIES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS galleries (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  search_title TEXT NOT NULL,
  search_tags TEXT NOT NULL DEFAULT '',
  series_number TEXT,
  category TEXT,
  image_count INTEGER NOT NULL DEFAULT 0,
  uploaded_images INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ready',
  cover_image_id INTEGER,
  cover_width INTEGER,
  cover_height INTEGER,
  cover_orientation TEXT,
  cover_file_name TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  model_name TEXT,
  model_name_cn TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  release_time TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enriched_at TIMESTAMPTZ
);
`;

const CREATE_SYNC_STATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const CREATE_TAGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  search_name TEXT NOT NULL DEFAULT '',
  gallery_count INTEGER NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const CREATE_BASE_INDEXES_SQL = [
  `CREATE INDEX IF NOT EXISTS galleries_updated_id_idx ON galleries (updated_at DESC, id DESC) WHERE ${DISPLAYABLE_GALLERY_SQL}`,
  `CREATE INDEX IF NOT EXISTS galleries_images_id_idx ON galleries (uploaded_images DESC, id DESC) WHERE ${DISPLAYABLE_GALLERY_SQL}`,
  `CREATE INDEX IF NOT EXISTS galleries_category_id_idx ON galleries (category, id DESC) WHERE ${DISPLAYABLE_GALLERY_SQL}`,
  `CREATE INDEX IF NOT EXISTS galleries_tags_gin_idx ON galleries USING GIN (tags)`,
  `CREATE INDEX IF NOT EXISTS galleries_unenriched_id_idx ON galleries (id DESC) WHERE enriched_at IS NULL AND ${DISPLAYABLE_GALLERY_SQL}`,
  `CREATE INDEX IF NOT EXISTS tags_gallery_count_idx ON tags (gallery_count DESC, id ASC)`,
  `CREATE INDEX IF NOT EXISTS tags_name_idx ON tags (LOWER(name) ASC, name ASC, id ASC)`,
];

const CREATE_TRGM_INDEXES_SQL = [
  `CREATE INDEX IF NOT EXISTS galleries_search_title_trgm_idx ON galleries USING GIN (search_title gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS galleries_search_tags_trgm_idx ON galleries USING GIN (search_tags gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS galleries_model_name_trgm_idx ON galleries USING GIN (model_name gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS galleries_model_name_cn_trgm_idx ON galleries USING GIN (model_name_cn gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS galleries_series_number_trgm_idx ON galleries USING GIN (series_number gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS galleries_category_trgm_idx ON galleries USING GIN (category gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS tags_name_trgm_idx ON tags USING GIN (name gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS tags_normalized_name_trgm_idx ON tags USING GIN (normalized_name gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS tags_search_name_trgm_idx ON tags USING GIN (search_name gin_trgm_ops)`,
];

const CREATE_BM25_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS galleries_bm25_idx
ON galleries
USING paradedb (
  id,
  (search_title::pdb.chinese_compatible('chinese_convert=t2s')),
  (search_tags::pdb.chinese_compatible('chinese_convert=t2s')),
  (model_name::pdb.chinese_compatible('chinese_convert=t2s')),
  (model_name_cn::pdb.chinese_compatible('chinese_convert=t2s')),
  (series_number::pdb.chinese_compatible('chinese_convert=t2s')),
  (category::pdb.chinese_compatible('chinese_convert=t2s'))
);
`;

const CREATE_TAGS_BM25_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS tags_bm25_idx
ON tags
USING paradedb (
  id,
  (name::pdb.chinese_compatible('chinese_convert=t2s')),
  (normalized_name::pdb.chinese_compatible('chinese_convert=t2s')),
  (search_name::pdb.chinese_compatible('chinese_convert=t2s'))
);
`;

/**
 * Initialize or migrate the self-hosted search schema on Neon Postgres.
 * Resiliently enables pg_trgm and pg_search (falling back to pg_trgm if
 * ParadeDB pg_search is unavailable) and records capabilities in sync_state.
 */
export async function ensureSearchSchema(
  db: DbClient
): Promise<SearchCapabilities> {
  await db.query(CREATE_GALLERIES_TABLE_SQL);
  await db.query(CREATE_TAGS_TABLE_SQL);
  await db.query(CREATE_SYNC_STATE_TABLE_SQL);

  for (const sql of CREATE_BASE_INDEXES_SQL) {
    await db.query(sql);
  }

  let hasPgTrgm = false;
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    for (const sql of CREATE_TRGM_INDEXES_SQL) {
      await db.query(sql);
    }
    hasPgTrgm = true;
  } catch (error) {
    console.warn(
      "[search-schema] pg_trgm setup failed:",
      sanitizeDbErrorMessage(error)
    );
  }

  let hasPgSearch = false;
  try {
    await db.query(`CREATE EXTENSION IF NOT EXISTS pg_search`);
    const existingBm25 = await db
      .query(
        `SELECT n.nspname AS schema_name,
                pg_catalog.pg_get_indexdef(i.oid) AS def
         FROM pg_catalog.pg_class t
         JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_catalog.pg_index ix ON ix.indrelid = t.oid
         JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
         WHERE t.oid = pg_catalog.to_regclass('galleries')
           AND i.relname = 'galleries_bm25_idx'`,
        []
      )
      .catch(() => []);
    if (
      existingBm25.length > 0 &&
      typeof existingBm25[0]?.def === "string" &&
      !/series_number/i.test(existingBm25[0].def)
    ) {
      const schemaName =
        typeof existingBm25[0]?.schema_name === "string"
          ? existingBm25[0].schema_name
          : "public";
      const escapedSchema = `"${schemaName.replaceAll('"', '""')}"`;
      await db.query(`DROP INDEX IF EXISTS ${escapedSchema}.galleries_bm25_idx`);
    }
    await db.query(CREATE_BM25_INDEX_SQL);
    await db.query(CREATE_TAGS_BM25_INDEX_SQL);
    hasPgSearch = true;
  } catch (error) {
    console.warn(
      "[search-schema] pg_search unavailable, continuing with pg_trgm fallback:",
      sanitizeDbErrorMessage(error)
    );
  }

  const capabilities: SearchCapabilities = {
    pg_search: hasPgSearch,
    pg_trgm: hasPgTrgm,
    checked_at: new Date().toISOString(),
  };

  await upsertSyncState(db, SEARCH_CAPABILITIES_KEY, capabilities);

  return capabilities;
}

/**
 * Detect whether pg_search and pg_trgm are active on the database, preferring
 * the persisted capability record in `sync_state` and probing `pg_extension`
 * / `pg_indexes` if the record has not been written yet.
 */
export async function getSearchCapabilities(
  db: DbClient
): Promise<SearchCapabilities> {
  try {
    const parsed = await readSyncState<Partial<SearchCapabilities>>(
      db,
      SEARCH_CAPABILITIES_KEY
    );
    if (
      parsed &&
      typeof parsed.pg_search === "boolean" &&
      typeof parsed.pg_trgm === "boolean"
    ) {
      return {
        pg_search: parsed.pg_search,
        pg_trgm: parsed.pg_trgm,
        checked_at:
          typeof parsed.checked_at === "string"
            ? parsed.checked_at
            : new Date().toISOString(),
      };
    }
  } catch {
    // Fall through to catalog probe
  }

  try {
    const extRows = await db.query(
      "SELECT extname FROM pg_extension WHERE extname IN ('pg_search', 'pg_trgm')"
    );
    const exts = new Set(extRows.map((r) => String(r.extname)));
    let hasBm25Index = false;
    if (exts.has("pg_search")) {
      const idxRows = await db.query(
        "SELECT 1 FROM pg_indexes WHERE tablename = 'galleries' AND indexname = 'galleries_bm25_idx' LIMIT 1"
      );
      hasBm25Index = idxRows.length > 0;
    }
    return {
      pg_search: exts.has("pg_search") && hasBm25Index,
      pg_trgm: exts.has("pg_trgm"),
      checked_at: new Date().toISOString(),
    };
  } catch {
    return {
      pg_search: false,
      pg_trgm: false,
      checked_at: new Date().toISOString(),
    };
  }
}
