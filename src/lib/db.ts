import { neon } from "@neondatabase/serverless";
import { sanitizeDbError, sanitizeDbErrorMessage } from "./db-error";

export { sanitizeDbError, sanitizeDbErrorMessage };
export type DbRow = Record<string, unknown>;

export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<DbRow[]>;
}

let cachedUrl: string | null = null;
let cachedClient: DbClient | null = null;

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
 */
export function getDb(): DbClient | null {
  const url = getDbUrl();
  if (!url) {
    cachedUrl = null;
    cachedClient = null;
    return null;
  }

  if (cachedClient && cachedUrl === url) {
    return cachedClient;
  }

  let rawClient: DbClient;
  try {
    rawClient = neon(url) as unknown as DbClient;
  } catch (error) {
    throw sanitizeDbError(error, [url]);
  }

  cachedUrl = url;
  cachedClient = {
    async query(sql: string, params?: unknown[]): Promise<DbRow[]> {
      try {
        return await rawClient.query(sql, params);
      } catch (error) {
        throw sanitizeDbError(error, [url]);
      }
    },
  };
  return cachedClient;
}
