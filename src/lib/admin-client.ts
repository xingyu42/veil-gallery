import { ACCOUNT_UNAVAILABLE_MESSAGE } from "./account-types";

export const ADMIN_RETURN_STORAGE_KEY = "veil:admin-return-to";

const SAFE_URL_ORIGIN = "http://veil.local";

/**
 * Validate and normalize a storefront return path for `/admin`.
 * Only allows same-origin relative paths outside `/admin` to prevent open redirects or loops.
 */
export function sanitizeAdminReturnPath(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const parsed = new URL(raw, SAFE_URL_ORIGIN);
    if (parsed.origin !== SAFE_URL_ORIGIN) return null;
    if (parsed.pathname === "/admin" || parsed.pathname.startsWith("/admin/")) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

/**
 * Persist the current (or provided) storefront path in `sessionStorage` so `/admin`
 * can return directly to the previous page even after tab switches or reloads.
 */
export function saveAdminReturnPath(path?: string): void {
  if (typeof window === "undefined") return;
  const candidate =
    path ??
    `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const safe = sanitizeAdminReturnPath(candidate);
  if (!safe) return;
  try {
    window.sessionStorage.setItem(ADMIN_RETURN_STORAGE_KEY, safe);
  } catch {}
}

/**
 * Resolve the storefront return target for `/admin`:
 * 1) saved same-tab `sessionStorage` path
 * 2) same-origin non-admin `document.referrer` (also persisted for reloads)
 * 3) fallback `"/"`
 */
export function resolveAdminReturnPath(): string {
  if (typeof window === "undefined") return "/";
  try {
    const stored = sanitizeAdminReturnPath(
      window.sessionStorage.getItem(ADMIN_RETURN_STORAGE_KEY)
    );
    if (stored) return stored;
  } catch {}

  if (typeof document !== "undefined" && document.referrer) {
    try {
      const refUrl = new URL(document.referrer);
      if (refUrl.origin === window.location.origin) {
        const safeRef = sanitizeAdminReturnPath(
          `${refUrl.pathname}${refUrl.search}${refUrl.hash}`
        );
        if (safeRef) {
          saveAdminReturnPath(safeRef);
          return safeRef;
        }
      }
    } catch {}
  }

  return "/";
}

export type AdminJsonResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export interface RequestAdminJsonOptions extends RequestInit {
  fallbackError?: string;
}

/**
 * Format an ISO-8601 timestamp deterministically in UTC+8 (`YYYY-MM-DD HH:mm:ss`)
 * to prevent SSR/client timezone hydration mismatches.
 */
export function formatUtc8DateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso || "—";
  return new Date(ms + 8 * 3_600_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

/**
 * Perform a same-origin, no-store JSON request against `/api/admin/*` endpoints.
 * Returns `{ ok: false, error: "" }` when aborted so callers can ignore aborted requests.
 */
export async function requestAdminJson<T>(
  url: string,
  options: RequestAdminJsonOptions = {}
): Promise<AdminJsonResult<T>> {
  const { fallbackError, ...init } = options;
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
    });
    const body = (await res.json().catch(() => null)) as
      | (T & { error?: string })
      | null;
    if (!res.ok) {
      return {
        ok: false,
        error:
          typeof body?.error === "string" && body.error
            ? body.error
            : `${fallbackError ?? "请求失败"} (${res.status})`,
      };
    }
    return { ok: true, data: (body ?? {}) as T };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, error: "" };
    }
    return { ok: false, error: ACCOUNT_UNAVAILABLE_MESSAGE };
  }
}

export interface AdminBatchItemOutcome {
  ok: boolean;
  error?: string;
  skipped?: boolean;
}

export interface AdminBatchResult<TItem> {
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  aborted?: boolean;
  errors: Array<{ item: TItem; error: string }>;
}

export async function runAdminBatch<TItem>(
  items: readonly TItem[],
  worker: (item: TItem) => Promise<AdminBatchItemOutcome>,
  options: {
    onProgress?: (completed: number, total: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<AdminBatchResult<TItem>> {
  const total = items.length;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  let aborted = false;
  const errors: Array<{ item: TItem; error: string }> = [];

  for (let i = 0; i < total; i += 1) {
    if (options.signal?.aborted) {
      aborted = true;
      break;
    }
    const item = items[i]!;
    let outcome: AdminBatchItemOutcome;
    try {
      outcome = await worker(item);
    } catch (err) {
      outcome = {
        ok: false,
        error: err instanceof Error && err.message ? err.message : "操作失败",
      };
    }
    if (outcome.ok) {
      if (outcome.skipped) {
        skipped += 1;
      } else {
        succeeded += 1;
      }
    } else {
      failed += 1;
      errors.push({
        item,
        error: outcome.error || "操作失败",
      });
    }
    options.onProgress?.(i + 1, total);
  }

  return aborted
    ? { total, succeeded, failed, skipped, aborted: true, errors }
    : { total, succeeded, failed, skipped, errors };
}

export function formatBatchFailureDetails<TItem>(
  errors: ReadonlyArray<{ item: TItem; error: string }>,
  formatItem: (item: TItem) => string,
  options?: number | { maxItems?: number; allFailed?: boolean }
): string {
  if (errors.length === 0) return "";
  const maxItems =
    typeof options === "number" ? options : (options?.maxItems ?? 3);
  const allFailed = typeof options === "object" && Boolean(options?.allFailed);
  const shown = errors
    .slice(0, maxItems)
    .map((entry) => `${formatItem(entry.item)}：${entry.error}`);
  const remaining = errors.length - shown.length;
  const suffix = remaining > 0 ? `；另有 ${remaining} 项失败` : "";
  const prefix = allFailed ? "操作失败" : "部分失败";
  return `${prefix}（共 ${errors.length} 项）：${shown.join("；")}${suffix}`;
}

export interface AdminBatchSummary {
  tone: "success" | "warning" | "error";
  message: string;
}

export function formatBatchSummary(
  actionLabel: string,
  counts: { succeeded: number; failed: number; skipped?: number }
): AdminBatchSummary {
  const skipped = counts.skipped ?? 0;

  if (counts.succeeded === 0 && counts.failed === 0) {
    if (skipped > 0) {
      return {
        tone: "warning",
        message: `未执行变更：所选 ${skipped} 项均无需${actionLabel}`,
      };
    }
    return {
      tone: "warning",
      message: `未执行${actionLabel}`,
    };
  }

  if (counts.failed === 0) {
    return {
      tone: "success",
      message:
        skipped > 0
          ? `已${actionLabel} ${counts.succeeded} 项（跳过 ${skipped} 项）`
          : `已${actionLabel} ${counts.succeeded} 项`,
    };
  }

  if (counts.succeeded === 0) {
    return {
      tone: "error",
      message: `${actionLabel}失败（共 ${counts.failed} 项）`,
    };
  }

  return {
    tone: "warning",
    message:
      skipped > 0
        ? `${actionLabel}完成：成功 ${counts.succeeded} 项，失败 ${counts.failed} 项，跳过 ${skipped} 项`
        : `${actionLabel}完成：成功 ${counts.succeeded} 项，失败 ${counts.failed} 项`,
  };
}
