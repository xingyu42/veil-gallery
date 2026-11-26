import type { DbClient } from "./db";
import { USER_AGENT, upstreamUrl } from "./upstream";
import {
  UPSTREAM_FORBIDDEN,
  getUpstreamError,
  isUpstreamRateLimitError,
} from "./upstream-error";

export type UpstreamStopReason =
  | "rate_limit"
  | "forbidden"
  | "timeout"
  | "network_error"
  | "incomplete"
  | "time_budget";

export class UpstreamNotFoundError extends Error {
  readonly status = 404;

  constructor(path: string) {
    super(`API 404: ${path}`);
    this.name = "UpstreamNotFoundError";
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a rate-limiting pacer that enforces at least `minDelayMs` between
 * sequential upstream requests.
 */
export function createUpstreamPacer(options: {
  minDelayMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): () => Promise<void> {
  const minDelayMs = Math.max(0, options.minDelayMs);
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  let lastRequestAt: number | null = null;

  return async () => {
    if (lastRequestAt !== null && minDelayMs > 0) {
      const elapsed = now() - lastRequestAt;
      if (elapsed < minDelayMs) {
        await sleep(minDelayMs - elapsed);
      }
    }
    lastRequestAt = now();
  };
}

/**
 * Fetch JSON directly from upstream API using standard headers and timeout,
 * mapping 429/403 (and optionally 404) to typed errors.
 */
export async function fetchUpstreamJson(
  path: string,
  options: { timeoutMs?: number; throwOn404?: boolean } = {}
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const res = await fetch(upstreamUrl(path), {
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    if (options.throwOn404 && res.status === 404) {
      throw new UpstreamNotFoundError(path);
    }
    const upstreamError = getUpstreamError(res.status);
    if (upstreamError) throw upstreamError;
    throw new Error(`API ${res.status}: ${path}`);
  }
  return res.json();
}

/**
 * Classify transient/quota upstream failures (429, 403, timeout, network)
 * that warrant a graceful checkpointed pause rather than crashing the sync job.
 */
export function classifyUpstreamStopReason(
  error: unknown
): UpstreamStopReason | null {
  if (isUpstreamRateLimitError(error)) return "rate_limit";
  if (error instanceof Error && error.message === UPSTREAM_FORBIDDEN) {
    return "forbidden";
  }

  const name =
    error instanceof Error || error instanceof DOMException ? error.name : "";
  const message = error instanceof Error ? error.message : String(error ?? "");
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  if (
    name === "TimeoutError" ||
    name === "AbortError" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    /timeout|timed out|aborted/i.test(message)
  ) {
    return "timeout";
  }

  if (
    error instanceof TypeError ||
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    /fetch failed|network/i.test(message)
  ) {
    return "network_error";
  }

  return null;
}

/** Read and parse a JSONB state record from `sync_state` by key. */
export async function readSyncState<T>(
  db: DbClient,
  key: string
): Promise<T | null> {
  const rows = await db.query(
    "SELECT value FROM sync_state WHERE key = $1 LIMIT 1",
    [key]
  );
  if (rows.length === 0) return null;
  const raw = rows[0]?.value;
  if (raw === undefined || raw === null) return null;
  return typeof raw === "string" ? (JSON.parse(raw) as T) : (raw as T);
}

/** Idempotently persist a JSONB state record in `sync_state`. */
export async function upsertSyncState(
  db: DbClient,
  key: string,
  value: unknown
): Promise<void> {
  await db.query(
    `INSERT INTO sync_state (key, value, updated_at)
     VALUES ($1, $2::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = NOW()`,
    [key, JSON.stringify(value)]
  );
}
