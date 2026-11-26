import { getDb, type DbClient } from "../src/lib/db";
import { loadLocalEnv } from "./load-env";

/** Parse a strictly positive integer from a string (e.g., env var or flag value). */
export function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Parse an integer CLI argument (`--key=123`) respecting `min` (default 1). */
export function parseIntArg(
  args: string[],
  prefix: string,
  min = 1
): number | undefined {
  const match = args.find((arg) => arg.startsWith(prefix));
  if (!match) return undefined;
  const parsed = Number.parseInt(match.slice(prefix.length), 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : undefined;
}

/** Load local `.env` files and return a configured Postgres `DbClient`, or exit(1). */
export function requireDb(logPrefix: string): DbClient {
  loadLocalEnv();
  const db = getDb({ timeoutMs: null });
  if (!db) {
    console.error(
      `[${logPrefix}] Missing DATABASE_URL (or POSTGRES_URL) environment variable.`
    );
    process.exit(1);
  }
  return db;
}
