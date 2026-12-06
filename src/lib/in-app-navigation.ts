"use client";

import type { FeedStorageLike } from "./feed-scroll-cache";

export const DESKTOP_NEW_TAB_MEDIA_QUERY =
  "(min-width: 768px) and (hover: hover)";
export const IN_APP_NAV_STORAGE_KEY = "veil:in-app-nav:v1";

export interface CardNavigationEnv {
  matchMedia?: ((query: string) => { matches: boolean }) | null;
  innerWidth?: number | null;
}

export interface BackNavigationEnv {
  historyLength?: number;
  referrer?: string;
  currentOrigin?: string;
  currentPath?: string;
  storage?: FeedStorageLike | null;
}

interface InAppNavRecord {
  from: string;
  at: number;
}

let inMemoryNavRecord: InAppNavRecord | null = null;

function resolveSessionStorage(
  storage?: FeedStorageLike | null
): FeedStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function shouldOpenCardInNewTab(env?: CardNavigationEnv): boolean {
  const hasExplicitMatchMedia = env !== undefined && "matchMedia" in env;
  const matchMediaFn = hasExplicitMatchMedia
    ? env.matchMedia
    : typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : null;

  if (typeof matchMediaFn === "function") {
    try {
      const result = matchMediaFn(DESKTOP_NEW_TAB_MEDIA_QUERY);
      if (result && typeof result.matches === "boolean") {
        return result.matches;
      }
    } catch {}
  }

  const width =
    env !== undefined && "innerWidth" in env
      ? env.innerWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : null;

  if (typeof width === "number" && Number.isFinite(width) && width > 0) {
    return width >= 768;
  }

  return true;
}

export function markInAppNavigation(
  fromPath?: string,
  storage?: FeedStorageLike | null
): void {
  const resolvedFrom =
    typeof fromPath === "string"
      ? fromPath
      : typeof window !== "undefined" && window.location
        ? `${window.location.pathname ?? ""}${window.location.search ?? ""}`
        : "";

  if (!resolvedFrom) return;
  const record: InAppNavRecord = {
    from: resolvedFrom,
    at: Date.now(),
  };
  inMemoryNavRecord = record;

  const target = resolveSessionStorage(storage);
  if (!target) return;
  try {
    target.setItem(IN_APP_NAV_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Degrade silently to in-memory marker.
  }
}

function readInAppNavRecord(
  storage?: FeedStorageLike | null
): InAppNavRecord | null {
  if (inMemoryNavRecord) return inMemoryNavRecord;
  const target = resolveSessionStorage(storage);
  if (!target) return null;
  try {
    const raw = target.getItem(IN_APP_NAV_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<InAppNavRecord> | null;
    if (
      parsed &&
      typeof parsed.from === "string" &&
      parsed.from.length > 0 &&
      typeof parsed.at === "number" &&
      Number.isFinite(parsed.at)
    ) {
      inMemoryNavRecord = { from: parsed.from, at: parsed.at };
      return inMemoryNavRecord;
    }
  } catch {
    return null;
  }
  return null;
}

export function canNavigateBackInSite(env?: BackNavigationEnv): boolean {
  const historyLength =
    env?.historyLength ??
    (typeof window !== "undefined" && window.history
      ? window.history.length
      : 0);

  if (!(historyLength > 1)) {
    return false;
  }

  const currentOrigin =
    env?.currentOrigin ??
    (typeof window !== "undefined" && window.location
      ? window.location.origin
      : "");

  const currentPath =
    env?.currentPath ??
    (typeof window !== "undefined" && window.location
      ? `${window.location.pathname ?? ""}${window.location.search ?? ""}`
      : "");

  const recorded = readInAppNavRecord(env?.storage);
  if (recorded && recorded.from && recorded.from !== currentPath) {
    return true;
  }

  const referrer =
    env?.referrer ??
    (typeof document !== "undefined" ? document.referrer : "");

  if (referrer && currentOrigin) {
    try {
      const refUrl = new URL(referrer);
      const refPath = `${refUrl.pathname}${refUrl.search}`;
      if (refUrl.origin === currentOrigin && refPath !== currentPath) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function resetInAppNavigationForTests(): void {
  inMemoryNavRecord = null;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage?.removeItem(IN_APP_NAV_STORAGE_KEY);
    } catch {}
  }
}
