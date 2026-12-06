"use client";

import { useCallback, useEffect, useRef } from "react";

export const FEED_SCROLL_CACHE_STORAGE_KEY = "veil:feed-scroll-cache:v1";
export const FEED_SCROLL_CACHE_MAX_ENTRIES = 5;
export const FEED_SCROLL_CACHE_TTL_MS = 10 * 60 * 1000;
export const FEED_BEFORE_LEAVE_EVENT = "veil:feed-before-leave";

const POP_INTENT_TTL_MS = 3000;

export interface FeedStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface FeedScrollSnapshot<T = unknown> {
  key: string;
  scrollY: number;
  savedAt: number;
  state: T;
}

export interface FeedCacheOptions {
  storage?: FeedStorageLike | null;
  now?: number;
  maxEntries?: number;
  ttlMs?: number;
}

interface PendingPopIntent {
  url: string | null;
  at: number;
}

const memoryCache = new Map<string, FeedScrollSnapshot<unknown>>();
let trackerWindowRef: unknown = null;
let popStateListener: (() => void) | null = null;
let pendingPopIntent: PendingPopIntent | null = null;
let consumedBackForwardWindowRef: unknown = null;

function isClientAvailable(storage?: FeedStorageLike | null): boolean {
  return typeof window !== "undefined" || storage !== undefined;
}

function resolveStorage(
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

function normalizeScrollY(raw: number): number {
  if (!Number.isFinite(raw) || raw < 0) return 0;
  return Math.round(raw);
}

function isExpired(savedAt: number, now: number, ttlMs: number): boolean {
  if (!Number.isFinite(savedAt)) return true;
  return now - savedAt > ttlMs;
}

function isValidSnapshotEntry(raw: unknown): raw is FeedScrollSnapshot<unknown> {
  if (!raw || typeof raw !== "object") return false;
  const candidate = raw as Partial<FeedScrollSnapshot<unknown>>;
  return (
    typeof candidate.key === "string" &&
    candidate.key.length > 0 &&
    typeof candidate.scrollY === "number" &&
    Number.isFinite(candidate.scrollY) &&
    candidate.scrollY >= 0 &&
    typeof candidate.savedAt === "number" &&
    Number.isFinite(candidate.savedAt) &&
    "state" in candidate
  );
}

function readStorageEntries(
  storage: FeedStorageLike | null,
  now: number,
  ttlMs: number
): FeedScrollSnapshot<unknown>[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(FEED_SCROLL_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: FeedScrollSnapshot<unknown>[] = [];
    for (const item of parsed) {
      if (!isValidSnapshotEntry(item)) continue;
      if (isExpired(item.savedAt, now, ttlMs)) continue;
      valid.push(item);
    }
    return valid;
  } catch {
    return [];
  }
}

function writeStorageEntries(
  storage: FeedStorageLike | null,
  entries: readonly FeedScrollSnapshot<unknown>[]
): void {
  if (!storage) return;
  try {
    if (entries.length === 0) {
      storage.removeItem(FEED_SCROLL_CACHE_STORAGE_KEY);
      return;
    }
    storage.setItem(FEED_SCROLL_CACHE_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Degrade silently to in-memory cache when sessionStorage throws or is full.
  }
}

function hydrateMemoryFromStorage(
  storage: FeedStorageLike | null,
  now: number,
  ttlMs: number,
  maxEntries: number
): void {
  if (!storage) return;
  const stored = readStorageEntries(storage, now, ttlMs);
  for (const entry of stored) {
    if (!memoryCache.has(entry.key)) {
      memoryCache.set(entry.key, entry);
    }
  }
  pruneMemory(now, ttlMs, maxEntries);
}

function pruneMemory(now: number, ttlMs: number, maxEntries: number): void {
  const cap = Math.max(1, Math.floor(maxEntries));
  for (const [key, entry] of Array.from(memoryCache.entries())) {
    if (isExpired(entry.savedAt, now, ttlMs)) {
      memoryCache.delete(key);
    }
  }
  while (memoryCache.size > cap) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    memoryCache.delete(oldestKey);
  }
}

export function buildDiscoverFeedCacheKey(category?: string | null): string {
  const cleanCategory = (category ?? "").trim();
  return `discover:${cleanCategory}`;
}

export function buildPopularFeedCacheKey(params: {
  window: string;
  period?: string | null;
}): string {
  const win = (params.window || "day").trim() || "day";
  const period = (params.period ?? "").trim();
  return `popular:${win}:${period}`;
}

export function buildSearchFeedCacheKey(params: {
  q?: string | null;
  category?: string | null;
  tags?: readonly string[];
  sort?: string | null;
}): string {
  const q = (params.q ?? "").trim();
  const category = (params.category ?? "").trim();
  const tags = (params.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const sort = (params.sort ?? "relevance").trim() || "relevance";
  return `search:${JSON.stringify([q, category, tags, sort])}`;
}

/**
 * Canonicalize a relative URL so `%20` vs `+` query encoding and parameter order
 * compare identically across browser locations and URLSearchParams builders.
 */
export function canonicalizeRelativeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed, "https://veil.local");
    parsed.searchParams.sort();
    const qs = parsed.searchParams.toString();
    return qs ? `${parsed.pathname}?${qs}` : parsed.pathname;
  } catch {
    return trimmed;
  }
}

export function saveFeedScrollSnapshot<T>(
  key: string,
  snapshot: { scrollY: number; state: T },
  options?: FeedCacheOptions
): boolean {
  if (!key || !isClientAvailable(options?.storage)) {
    return false;
  }
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? FEED_SCROLL_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? FEED_SCROLL_CACHE_MAX_ENTRIES;
  const storage = resolveStorage(options?.storage);

  hydrateMemoryFromStorage(storage, now, ttlMs, maxEntries);

  const entry: FeedScrollSnapshot<T> = {
    key,
    scrollY: normalizeScrollY(snapshot.scrollY),
    savedAt: now,
    state: snapshot.state,
  };

  memoryCache.delete(key);
  memoryCache.set(key, entry);
  pruneMemory(now, ttlMs, maxEntries);
  writeStorageEntries(storage, Array.from(memoryCache.values()));
  return true;
}

export function readFeedScrollSnapshot<T>(
  key: string,
  options?: FeedCacheOptions
): FeedScrollSnapshot<T> | null {
  if (!key || !isClientAvailable(options?.storage)) {
    return null;
  }
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? FEED_SCROLL_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? FEED_SCROLL_CACHE_MAX_ENTRIES;
  const storage = resolveStorage(options?.storage);

  let entry = memoryCache.get(key) ?? null;
  if (!entry && storage) {
    hydrateMemoryFromStorage(storage, now, ttlMs, maxEntries);
    entry = memoryCache.get(key) ?? null;
  }

  if (!entry) return null;

  if (isExpired(entry.savedAt, now, ttlMs)) {
    memoryCache.delete(key);
    pruneMemory(now, ttlMs, maxEntries);
    writeStorageEntries(storage, Array.from(memoryCache.values()));
    return null;
  }

  // Refresh LRU recency on hit
  memoryCache.delete(key);
  memoryCache.set(key, entry);
  writeStorageEntries(storage, Array.from(memoryCache.values()));
  return entry as FeedScrollSnapshot<T>;
}

export function deleteFeedScrollSnapshot(
  key: string,
  options?: FeedCacheOptions
): void {
  if (!key || !isClientAvailable(options?.storage)) return;
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? FEED_SCROLL_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? FEED_SCROLL_CACHE_MAX_ENTRIES;
  const storage = resolveStorage(options?.storage);

  hydrateMemoryFromStorage(storage, now, ttlMs, maxEntries);
  memoryCache.delete(key);
  pruneMemory(now, ttlMs, maxEntries);
  writeStorageEntries(storage, Array.from(memoryCache.values()));
}

export function clearFeedScrollCache(options?: {
  storage?: FeedStorageLike | null;
}): void {
  memoryCache.clear();
  if (!isClientAvailable(options?.storage)) return;
  const storage = resolveStorage(options?.storage);
  writeStorageEntries(storage, []);
}

export function notifyBeforeFeedLeave(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(FEED_BEFORE_LEAVE_EVENT));
  } catch {
    // Ignore dispatch failures in restricted environments.
  }
}

function readNavigationEntryType(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const perf = window.performance;
    if (!perf || typeof perf.getEntriesByType !== "function") return null;
    const entries = perf.getEntriesByType("navigation");
    const first = entries[0] as { type?: unknown } | undefined;
    return typeof first?.type === "string" ? first.type : null;
  } catch {
    return null;
  }
}

export function isReloadNavigation(): boolean {
  return readNavigationEntryType() === "reload";
}

export function isBackForwardNavigation(): boolean {
  return readNavigationEntryType() === "back_forward";
}

export function getCurrentRelativeUrl(): string {
  if (typeof window === "undefined" || !window.location) return "";
  return canonicalizeRelativeUrl(
    `${window.location.pathname ?? ""}${window.location.search ?? ""}`
  );
}

export function installFeedNavigationTracker(): void {
  if (typeof window === "undefined") return;
  if (trackerWindowRef === window && popStateListener) return;
  if (
    trackerWindowRef &&
    popStateListener &&
    typeof (trackerWindowRef as Window).removeEventListener === "function"
  ) {
    (trackerWindowRef as Window).removeEventListener(
      "popstate",
      popStateListener
    );
  }
  const onPopState = () => {
    pendingPopIntent = {
      url: getCurrentRelativeUrl(),
      at: Date.now(),
    };
  };
  trackerWindowRef = window;
  popStateListener = onPopState;
  window.addEventListener("popstate", onPopState);
}

export function markPopNavigationExpected(targetUrl?: string | null): void {
  if (typeof window === "undefined") return;
  pendingPopIntent = {
    url: targetUrl ? canonicalizeRelativeUrl(targetUrl) : null,
    at: Date.now(),
  };
}

export function consumePopRestoreEligibility(
  expectedUrl?: string | readonly string[],
  now = Date.now()
): "restore" | "discard" {
  if (typeof window === "undefined") return "discard";

  if (isReloadNavigation()) {
    pendingPopIntent = null;
    return "discard";
  }

  const targetUrls =
    expectedUrl === undefined
      ? [getCurrentRelativeUrl()]
      : Array.isArray(expectedUrl)
        ? expectedUrl.map((u) => canonicalizeRelativeUrl(u)).filter(Boolean)
        : [canonicalizeRelativeUrl(expectedUrl as string)];

  if (pendingPopIntent) {
    const age = now - pendingPopIntent.at;
    const intent = pendingPopIntent;
    if (age <= POP_INTENT_TTL_MS) {
      if (
        intent.url === null ||
        targetUrls.includes(canonicalizeRelativeUrl(intent.url))
      ) {
        pendingPopIntent = null;
        return "restore";
      }
      return "discard";
    }
    pendingPopIntent = null;
  }

  if (isBackForwardNavigation() && consumedBackForwardWindowRef !== window) {
    consumedBackForwardWindowRef = window;
    return "restore";
  }

  return "discard";
}

export function scheduleScrollRestore(scrollY: number): () => void {
  if (typeof window === "undefined") return () => {};
  const targetY = normalizeScrollY(scrollY);
  if (targetY <= 0) return () => {};

  let cancelled = false;
  let raf1: number | null = null;
  let raf2: number | null = null;

  const applyScroll = () => {
    if (cancelled) return;
    if (typeof window.scrollTo === "function") {
      window.scrollTo({ top: targetY, behavior: "auto" });
    }
  };

  if (typeof window.requestAnimationFrame === "function") {
    raf1 = window.requestAnimationFrame(() => {
      raf1 = null;
      if (cancelled) return;
      raf2 = window.requestAnimationFrame(() => {
        raf2 = null;
        applyScroll();
      });
    });
  } else {
    applyScroll();
  }

  return () => {
    cancelled = true;
    if (typeof window.cancelAnimationFrame === "function") {
      if (raf1 !== null) window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    }
  };
}

export interface UseFeedScrollSnapshotOptions<T> {
  /** Cache key used for POP restore on mount (and default persist key). */
  restoreKey: string;
  /** Expected relative URL(s) used to validate POP navigation eligibility. */
  expectedUrl?: string | readonly string[];
  /** Optional dynamic cache key getter for persistence (e.g. after in-place filter updates). */
  getPersistKey?: () => string;
  /** Returns current feed state to persist, or null when nothing should be saved. */
  getSnapshotState: () => T | null;
  /** Returns true when current state has extra loaded items beyond initial render. */
  hasExtraItems?: () => boolean;
  /** Validates and applies a restored snapshot; return true when restored. */
  onRestore: (state: T, scrollY: number) => boolean;
}

/**
 * Shared POP-only feed scroll & pagination snapshot hook across Discover, Popular, and Search feeds.
 * Restores snapshots strictly on matching POP navigations and persists via debounced scroll,
 * `FEED_BEFORE_LEAVE_EVENT`, and `pagehide`.
 */
export function useFeedScrollSnapshot<T>(
  options: UseFeedScrollSnapshotOptions<T>
): void {
  const { restoreKey, expectedUrl } = options;
  const lastScrollYRef = useRef(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const expectedUrlKey = Array.isArray(expectedUrl)
    ? expectedUrl.map(canonicalizeRelativeUrl).join("\u0000")
    : expectedUrl
      ? canonicalizeRelativeUrl(expectedUrl as string)
      : "";

  const persistSnapshot = useCallback(() => {
    const current = optionsRef.current;
    const state = current.getSnapshotState();
    if (state === null) return;
    const key = current.getPersistKey ? current.getPersistKey() : restoreKey;
    const scrollY =
      typeof window !== "undefined"
        ? Math.max(0, window.scrollY || lastScrollYRef.current)
        : lastScrollYRef.current;
    saveFeedScrollSnapshot<T>(key, { scrollY, state });
  }, [restoreKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    installFeedNavigationTracker();
    const eligibility = consumePopRestoreEligibility(
      optionsRef.current.expectedUrl
    );
    if (eligibility === "restore") {
      const snapshot = readFeedScrollSnapshot<T>(restoreKey);
      if (snapshot && optionsRef.current.onRestore(snapshot.state, snapshot.scrollY)) {
        lastScrollYRef.current = snapshot.scrollY;
        return scheduleScrollRestore(snapshot.scrollY);
      }
      return;
    }
    deleteFeedScrollSnapshot(restoreKey);
  }, [restoreKey, expectedUrlKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let debounceTimer: number | null = null;

    const shouldPersist = () =>
      lastScrollYRef.current > 0 ||
      Boolean(optionsRef.current.hasExtraItems?.());

    const handleScroll = () => {
      lastScrollYRef.current = Math.max(0, window.scrollY || 0);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        if (shouldPersist()) {
          persistSnapshot();
        }
      }, 200);
    };

    const handleBeforeLeave = () => {
      persistSnapshot();
    };

    const handlePageHide = () => {
      if (shouldPersist()) {
        persistSnapshot();
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener(FEED_BEFORE_LEAVE_EVENT, handleBeforeLeave);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener(FEED_BEFORE_LEAVE_EVENT, handleBeforeLeave);
      window.removeEventListener("pagehide", handlePageHide);
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
      }
    };
  }, [persistSnapshot]);
}

export function resetFeedNavigationTrackerForTests(): void {
  if (
    trackerWindowRef &&
    popStateListener &&
    typeof (trackerWindowRef as Window).removeEventListener === "function"
  ) {
    (trackerWindowRef as Window).removeEventListener(
      "popstate",
      popStateListener
    );
  }
  trackerWindowRef = null;
  popStateListener = null;
  pendingPopIntent = null;
  consumedBackForwardWindowRef = null;
}
