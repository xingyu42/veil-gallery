import { neon } from "@neondatabase/serverless";
import { sanitizeDbError, sanitizeDbErrorMessage } from "./db-error";

export { sanitizeDbError, sanitizeDbErrorMessage };
export type DbRow = Record<string, unknown>;

export const DEFAULT_ONLINE_DB_TIMEOUT_MS = 5_000;

export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<DbRow[]>;
}

export interface GetDbOptions {
  /** Override per-query fetch abort timeout (ms), or `null` to disable timeout for offline scripts. */
  timeoutMs?: number | null;
}

interface RawNeonClient {
  query(
    sql: string,
    params?: unknown[],
    opts?: { fetchOptions?: { signal?: AbortSignal } }
  ): Promise<DbRow[]>;
}

let cachedUrl: string | null = null;
let cachedRawClient: RawNeonClient | null = null;
const cachedWrappedClients = new Map<number | null, DbClient>();

/**
 * Resolve the Neon Postgres connection string from environment variables.
 * Returns null when neither DATABASE_URL nor POSTGRES_URL is configured.
 */
export function getDbUrl(): string | null {
  const url =
    process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim();
  return url ? url : null;
}

/**
 * Shared Neon serverless SQL client over HTTP.
 * Returns null when no Postgres connection string is configured.
 * Applies a cancellable online timeout by default so upstream fallbacks have budget left;
 * offline scripts pass `{ timeoutMs: null }`.
 */
export function getDb(options?: GetDbOptions): DbClient | null {
  const url = getDbUrl();
  if (!url) {
    cachedUrl = null;
    cachedRawClient = null;
    cachedWrappedClients.clear();
    return null;
  }

  const requestedTimeout =
    options?.timeoutMs === undefined
      ? DEFAULT_ONLINE_DB_TIMEOUT_MS
      : options.timeoutMs;
  const effectiveTimeoutMs =
    typeof requestedTimeout === "number" &&
    Number.isFinite(requestedTimeout) &&
    requestedTimeout > 0
      ? Math.floor(requestedTimeout)
      : null;

  if (!cachedRawClient || cachedUrl !== url) {
    try {
      cachedRawClient = neon(url) as unknown as RawNeonClient;
    } catch (error) {
      throw sanitizeDbError(error, [url]);
    }
    cachedUrl = url;
    cachedWrappedClients.clear();
  }

  const existing = cachedWrappedClients.get(effectiveTimeoutMs);
  if (existing) {
    return existing;
  }

  const rawClient = cachedRawClient;
  const client: DbClient = {
    async query(sql: string, params?: unknown[]): Promise<DbRow[]> {
      if (effectiveTimeoutMs === null) {
        try {
          return await rawClient.query(sql, params);
        } catch (error) {
          throw sanitizeDbError(error, [url]);
        }
      }

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(
          new Error(`DB_QUERY_TIMEOUT: query exceeded ${effectiveTimeoutMs}ms`)
        );
      }, effectiveTimeoutMs);

      try {
        return await rawClient.query(sql, params, {
          fetchOptions: { signal: controller.signal },
        });
      } catch (error) {
        if (timedOut) {
          throw sanitizeDbError(
            new Error(`DB_QUERY_TIMEOUT: query exceeded ${effectiveTimeoutMs}ms`),
            [url]
          );
        }
        throw sanitizeDbError(error, [url]);
      } finally {
        clearTimeout(timer);
      }
    },
  };

  cachedWrappedClients.set(effectiveTimeoutMs, client);
  return client;
}
