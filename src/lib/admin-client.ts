/**
 * Pure client-side helpers for `/admin` console requests and deterministic UTC+8 display formatting.
 * Must NEVER import Node builtins or server-only modules.
 */

import { ACCOUNT_UNAVAILABLE_MESSAGE } from "./account-types";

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
