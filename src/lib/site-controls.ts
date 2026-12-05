import { getDb, type DbClient } from "./db";
import { sanitizeDbErrorMessage } from "./db-error";
import { getRedis } from "./redis";

export const SITE_CONTROLS_DB_KEY = "site_controls";
export const SITE_CONTROLS_CACHE_KEY = "site:controls";
export const SITE_CONTROLS_CACHE_TTL_S = 60;

export interface SiteControls {
  registrationPaused: boolean;
}

const DEFAULT_SITE_CONTROLS: SiteControls = {
  registrationPaused: false,
};

export function parseSiteControlsValue(raw: unknown): SiteControls | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (typeof rec.registrationPaused !== "boolean") {
    return null;
  }
  return { registrationPaused: rec.registrationPaused };
}

/**
 * Read operational site controls (`registrationPaused`) from Upstash Redis (`site:controls`, TTL 60s),
 * falling back to Postgres `sync_state` (`key = 'site_controls'`) on cache miss and failing open to `false`.
 */
export async function getSiteControls(
  db?: DbClient | null
): Promise<SiteControls> {
  const redis = getRedis();
  if (redis) {
    try {
      const cached = await redis.get(SITE_CONTROLS_CACHE_KEY);
      if (cached !== null && cached !== undefined) {
        const parsed = parseSiteControlsValue(cached);
        if (parsed) {
          return parsed;
        }
      }
    } catch (error) {
      console.warn(
        "[site-controls] Redis read failed, falling back to DB:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  const targetDb = db === undefined ? getDb() : db;
  if (!targetDb) {
    return { ...DEFAULT_SITE_CONTROLS };
  }

  let controls: SiteControls;
  try {
    const rows = await targetDb.query(
      "SELECT value FROM sync_state WHERE key = $1 LIMIT 1",
      [SITE_CONTROLS_DB_KEY]
    );
    const parsed =
      rows.length > 0 ? parseSiteControlsValue(rows[0]?.value) : null;
    controls = parsed ?? { ...DEFAULT_SITE_CONTROLS };
  } catch (error) {
    console.warn(
      "[site-controls] DB read failed, failing open:",
      sanitizeDbErrorMessage(error)
    );
    return { ...DEFAULT_SITE_CONTROLS };
  }

  if (redis) {
    try {
      await redis.set(SITE_CONTROLS_CACHE_KEY, JSON.stringify(controls), {
        ex: SITE_CONTROLS_CACHE_TTL_S,
      });
    } catch (error) {
      console.warn(
        "[site-controls] Redis cache write failed:",
        sanitizeDbErrorMessage(error)
      );
    }
  }

  return controls;
}

/**
 * Convenience helper returning `true` when open registration is currently paused.
 */
export async function isRegistrationPaused(
  db?: DbClient | null
): Promise<boolean> {
  const controls = await getSiteControls(db);
  return controls.registrationPaused;
}

/**
 * Persist `registrationPaused` into `sync_state` (`key = 'site_controls'`)
 * and immediately refresh (or evict) the Redis `site:controls` cache.
 */
export async function setRegistrationPaused(
  db: DbClient,
  paused: boolean
): Promise<SiteControls> {
  const controls: SiteControls = { registrationPaused: Boolean(paused) };

  await db.query(
    `INSERT INTO sync_state (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = NOW()`,
    [SITE_CONTROLS_DB_KEY, JSON.stringify(controls)]
  );

  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(SITE_CONTROLS_CACHE_KEY, JSON.stringify(controls), {
        ex: SITE_CONTROLS_CACHE_TTL_S,
      });
    } catch (error) {
      console.warn(
        "[site-controls] Redis cache refresh failed, attempting delete:",
        sanitizeDbErrorMessage(error)
      );
      try {
        await redis.del(SITE_CONTROLS_CACHE_KEY);
      } catch {
        // Ignore fallback delete errors after DB write succeeded.
      }
    }
  }

  return controls;
}
