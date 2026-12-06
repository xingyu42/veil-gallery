"use client";

import {
  matchesMediaQueryOrMinWidth,
  subscribeMediaQueryChange,
  type ViewportQueryEnv,
} from "./dom-helpers";
import {
  canonicalizeRelativeUrl,
  type FeedStorageLike,
} from "./feed-scroll-cache";

export const DESKTOP_NEW_TAB_MEDIA_QUERY =
  "(min-width: 768px) and (hover: hover)";
export const IN_APP_NAV_STORAGE_KEY = "veil:in-app-nav:v1";
export const IN_APP_NAV_MAX_DEPTH = 20;

export type CardNavigationEnv = ViewportQueryEnv;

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

let inMemoryNavStack: InAppNavRecord[] = [];
let inMemoryWindowRef: unknown = null;

function syncMemoryScope(storage?: FeedStorageLike | null): void {
  if (storage !== undefined) return;
  const currentWin = typeof window !== "undefined" ? window : null;
  if (inMemoryWindowRef !== currentWin) {
    inMemoryWindowRef = currentWin;
    inMemoryNavStack = [];
  }
}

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

function parseNavRecord(raw: unknown): InAppNavRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<InAppNavRecord>;
  if (
    typeof candidate.from !== "string" ||
    candidate.from.length === 0 ||
    typeof candidate.at !== "number" ||
    !Number.isFinite(candidate.at)
  ) {
    return null;
  }
  const canonical = canonicalizeRelativeUrl(candidate.from);
  if (!canonical) return null;
  return { from: canonical, at: candidate.at };
}

function readInAppNavStack(
  storage?: FeedStorageLike | null
): InAppNavRecord[] {
  syncMemoryScope(storage);
  const target = resolveSessionStorage(storage);
  if (!target) {
    return [...inMemoryNavStack];
  }
  try {
    const raw = target.getItem(IN_APP_NAV_STORAGE_KEY);
    if (!raw) {
      if (storage === undefined) {
        inMemoryNavStack = [];
      }
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      if (storage === undefined) {
        inMemoryNavStack = [];
      }
      return [];
    }
    const records: InAppNavRecord[] = [];
    for (const item of parsed) {
      const rec = parseNavRecord(item);
      if (rec) records.push(rec);
    }
    const bounded = records.slice(-IN_APP_NAV_MAX_DEPTH);
    if (storage === undefined) {
      inMemoryNavStack = bounded;
    }
    return [...bounded];
  } catch {
    return [...inMemoryNavStack];
  }
}

function writeInAppNavStack(
  stack: InAppNavRecord[],
  storage?: FeedStorageLike | null
): void {
  syncMemoryScope(storage);
  const bounded = stack.slice(-IN_APP_NAV_MAX_DEPTH);
  if (storage === undefined) {
    inMemoryNavStack = bounded;
  }
  const target = resolveSessionStorage(storage);
  if (!target) {
    if (storage !== undefined) {
      inMemoryNavStack = bounded;
    }
    return;
  }
  try {
    if (bounded.length === 0) {
      target.removeItem(IN_APP_NAV_STORAGE_KEY);
    } else {
      target.setItem(IN_APP_NAV_STORAGE_KEY, JSON.stringify(bounded));
    }
  } catch {
    inMemoryNavStack = bounded;
  }
}

function resolveCurrentCanonicalPath(env?: BackNavigationEnv): string {
  const raw =
    env?.currentPath ??
    (typeof window !== "undefined" && window.location
      ? `${window.location.pathname ?? ""}${window.location.search ?? ""}`
      : "");
  return canonicalizeRelativeUrl(raw);
}

function findBackTargetIndex(
  stack: readonly InAppNavRecord[],
  canonicalCurrentPath: string
): number {
  let idx = stack.length - 1;
  while (idx >= 0 && stack[idx]!.from === canonicalCurrentPath) {
    idx -= 1;
  }
  return idx;
}

export function shouldOpenCardInNewTab(env?: CardNavigationEnv): boolean {
  return matchesMediaQueryOrMinWidth(DESKTOP_NEW_TAB_MEDIA_QUERY, 768, env);
}

let newTabListenerWindow: unknown = null;
let newTabUnsubscribe: (() => void) | null = null;
const newTabSubscribers = new Set<() => void>();

export function subscribeOpenCardInNewTab(listener: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  if (newTabListenerWindow !== window) {
    newTabUnsubscribe?.();
    newTabUnsubscribe = null;
    newTabSubscribers.clear();
    newTabListenerWindow = window;
  }
  newTabSubscribers.add(listener);
  if (!newTabUnsubscribe) {
    newTabUnsubscribe = subscribeMediaQueryChange(
      DESKTOP_NEW_TAB_MEDIA_QUERY,
      () => {
        for (const cb of newTabSubscribers) cb();
      }
    );
  }
  return () => {
    newTabSubscribers.delete(listener);
    if (newTabSubscribers.size === 0) {
      newTabUnsubscribe?.();
      newTabUnsubscribe = null;
      newTabListenerWindow = null;
    }
  };
}

export function markInAppNavigation(
  fromPath?: string,
  storage?: FeedStorageLike | null
): void {
  const rawFrom =
    typeof fromPath === "string"
      ? fromPath
      : typeof window !== "undefined" && window.location
        ? `${window.location.pathname ?? ""}${window.location.search ?? ""}`
        : "";

  const resolvedFrom = canonicalizeRelativeUrl(rawFrom);
  if (!resolvedFrom) return;

  const stack = readInAppNavStack(storage);
  const now = Date.now();
  const top = stack[stack.length - 1];
  if (top && top.from === resolvedFrom) {
    top.at = now;
  } else {
    stack.push({ from: resolvedFrom, at: now });
  }
  writeInAppNavStack(stack, storage);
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

  const canonicalCurrentPath = resolveCurrentCanonicalPath(env);
  const stack = readInAppNavStack(env?.storage);
  if (findBackTargetIndex(stack, canonicalCurrentPath) >= 0) {
    return true;
  }

  const referrer =
    env?.referrer ??
    (typeof document !== "undefined" ? document.referrer : "");

  if (referrer && currentOrigin) {
    try {
      const refUrl = new URL(referrer);
      const refPath = canonicalizeRelativeUrl(
        `${refUrl.pathname}${refUrl.search}`
      );
      if (refUrl.origin === currentOrigin && refPath !== canonicalCurrentPath) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function consumeInAppBackNavigation(
  env?: BackNavigationEnv
): string | null {
  const canonicalCurrentPath = resolveCurrentCanonicalPath(env);
  const stack = readInAppNavStack(env?.storage);
  const targetIdx = findBackTargetIndex(stack, canonicalCurrentPath);
  if (targetIdx < 0) {
    return null;
  }
  const targetFrom = stack[targetIdx]!.from;
  writeInAppNavStack(stack.slice(0, targetIdx), env?.storage);
  return targetFrom;
}

export function resetInAppNavigationForTests(): void {
  inMemoryNavStack = [];
  inMemoryWindowRef = null;
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage?.removeItem(IN_APP_NAV_STORAGE_KEY);
    } catch {}
  }
}
