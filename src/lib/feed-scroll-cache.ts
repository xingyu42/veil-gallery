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
let lastWrittenStorageRef: FeedStorageLike | null = null;
let lastWrittenSerialized: string | null = null;
let trackerWindowRef: unknown = null;
let popStateListener: (() => void) | null = null;
let pendingPopIntent: PendingPopIntent | null = null;
let consumedBackForwardWindowRef: unknown = null;
let initialDocumentNavWindowRef: unknown = null;
let initialDocumentNavConsumed = false;
let initialDocumentUrl: string | null = null;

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

function touchLruEntry(key: string, entry: FeedScrollSnapshot<unknown>): void {
  memoryCache.delete(key);
  memoryCache.set(key, entry);
}

function writeStorageEntries(
  storage: FeedStorageLike | null,
  entries: readonly FeedScrollSnapshot<unknown>[]
): void {
  if (!storage) return;
  try {
    if (entries.length === 0) {
      storage.removeItem(FEED_SCROLL_CACHE_STORAGE_KEY);
      lastWrittenStorageRef = storage;
      lastWrittenSerialized = null;
      return;
    }
    const serialized = JSON.stringify(entries);
    storage.setItem(FEED_SCROLL_CACHE_STORAGE_KEY, serialized);
    lastWrittenStorageRef = storage;
    lastWrittenSerialized = serialized;
  } catch {}
}

function hydrateMemoryFromStorage(
  storage: FeedStorageLike | null,
  now: number,
  ttlMs: number,
  maxEntries: number
): void {
  if (!storage) return;
  if (
    lastWrittenStorageRef === storage &&
    lastWrittenSerialized !== null &&
    memoryCache.size > 0
  ) {
    try {
      if (storage.getItem(FEED_SCROLL_CACHE_STORAGE_KEY) === lastWrittenSerialized) {
        pruneMemory(now, ttlMs, maxEntries);
        return;
      }
    } catch {}
  }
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

  touchLruEntry(key, entry);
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

  touchLruEntry(key, entry);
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
  lastWrittenStorageRef = null;
  lastWrittenSerialized = null;
  if (!isClientAvailable(options?.storage)) return;
  const storage = resolveStorage(options?.storage);
  writeStorageEntries(storage, []);
}

export function notifyBeforeFeedLeave(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new Event(FEED_BEFORE_LEAVE_EVENT));
  } catch {}
}

function readNavigationEntry(): { type: string | null; url: string | null } {
  if (typeof window === "undefined") return { type: null, url: null };
  try {
    const perf = window.performance;
    if (!perf || typeof perf.getEntriesByType !== "function") {
      return { type: null, url: null };
    }
    const entries = perf.getEntriesByType("navigation");
    const first = entries[0] as { type?: unknown; name?: unknown } | undefined;
    const type = typeof first?.type === "string" ? first.type : null;
    let url: string | null = null;
    if (typeof first?.name === "string" && first.name.trim()) {
      try {
        const parsed = new URL(first.name, "http://localhost");
        url = canonicalizeRelativeUrl(`${parsed.pathname}${parsed.search}`);
      } catch {
        url = null;
      }
    }
    return { type, url };
  } catch {
    return { type: null, url: null };
  }
}

function ensureInitialDocumentNavState(): void {
  if (typeof window === "undefined") return;
  if (initialDocumentNavWindowRef === window) return;
  initialDocumentNavWindowRef = window;
  initialDocumentNavConsumed = false;
  const entry = readNavigationEntry();
  initialDocumentUrl = entry.url ?? getCurrentRelativeUrl();
}

export function getCurrentRelativeUrl(): string {
  if (typeof window === "undefined" || !window.location) return "";
  return canonicalizeRelativeUrl(
    `${window.location.pathname ?? ""}${window.location.search ?? ""}`
  );
}

function normalizeExpectedUrls(
  expectedUrl?: string | readonly string[]
): string[] {
  return expectedUrl === undefined
    ? [getCurrentRelativeUrl()]
    : Array.isArray(expectedUrl)
      ? expectedUrl.map((u) => canonicalizeRelativeUrl(u)).filter(Boolean)
      : [canonicalizeRelativeUrl(expectedUrl as string)];
}

export function installFeedNavigationTracker(): void {
  if (typeof window === "undefined") return;
  ensureInitialDocumentNavState();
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
    initialDocumentNavConsumed = true;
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

export function isPopRestorePendingForUrl(
  expectedUrl?: string | readonly string[],
  now = Date.now()
): boolean {
  if (typeof window === "undefined") return false;
  ensureInitialDocumentNavState();
  const targetUrls = normalizeExpectedUrls(expectedUrl);

  if (pendingPopIntent && now - pendingPopIntent.at > POP_INTENT_TTL_MS) {
    pendingPopIntent = null;
  }

  const entry = readNavigationEntry();
  const matchesInitialDocUrl =
    !initialDocumentUrl || targetUrls.includes(initialDocumentUrl);

  if (!initialDocumentNavConsumed && entry.type === "reload" && matchesInitialDocUrl) {
    return false;
  }

  if (pendingPopIntent) {
    return (
      pendingPopIntent.url === null ||
      targetUrls.includes(canonicalizeRelativeUrl(pendingPopIntent.url))
    );
  }

  if (
    !initialDocumentNavConsumed &&
    entry.type === "back_forward" &&
    matchesInitialDocUrl &&
    consumedBackForwardWindowRef !== window
  ) {
    return true;
  }

  return false;
}

export function consumePopRestoreEligibility(
  expectedUrl?: string | readonly string[],
  now = Date.now()
): "restore" | "discard" {
  if (typeof window === "undefined") return "discard";
  ensureInitialDocumentNavState();

  const targetUrls = normalizeExpectedUrls(expectedUrl);
  const entry = readNavigationEntry();
  const matchesInitialDocUrl =
    !initialDocumentNavConsumed &&
    (!initialDocumentUrl || targetUrls.includes(initialDocumentUrl));

  if (!initialDocumentNavConsumed && entry.type === "reload" && matchesInitialDocUrl) {
    initialDocumentNavConsumed = true;
    pendingPopIntent = null;
    return "discard";
  }

  if (pendingPopIntent && now - pendingPopIntent.at > POP_INTENT_TTL_MS) {
    pendingPopIntent = null;
  }

  if (pendingPopIntent) {
    const intent = pendingPopIntent;
    if (
      intent.url === null ||
      targetUrls.includes(canonicalizeRelativeUrl(intent.url))
    ) {
      initialDocumentNavConsumed = true;
      pendingPopIntent = null;
      return "restore";
    }
    return "discard";
  }

  if (
    !initialDocumentNavConsumed &&
    entry.type === "back_forward" &&
    matchesInitialDocUrl &&
    consumedBackForwardWindowRef !== window
  ) {
    initialDocumentNavConsumed = true;
    consumedBackForwardWindowRef = window;
    return "restore";
  }

  initialDocumentNavConsumed = true;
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
  restoreKey: string;
  expectedUrl?: string | readonly string[];
  resolveRestoreTarget?: () => {
    restoreKey: string;
    expectedUrl?: string | readonly string[];
  } | null;
  getPersistKey?: () => string;
  getSnapshotState: () => T | null;
  hasExtraItems?: () => boolean;
  onRestore: (state: T, scrollY: number) => boolean;
  onRestoreMiss?: () => void;
}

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
    const resolvedTarget = optionsRef.current.resolveRestoreTarget
      ? optionsRef.current.resolveRestoreTarget()
      : { restoreKey, expectedUrl: optionsRef.current.expectedUrl };
    if (!resolvedTarget) return;

    const effectiveKey = resolvedTarget.restoreKey;
    const eligibility = consumePopRestoreEligibility(
      resolvedTarget.expectedUrl
    );
    if (eligibility === "restore") {
      const snapshot = readFeedScrollSnapshot<T>(effectiveKey);
      if (snapshot && optionsRef.current.onRestore(snapshot.state, snapshot.scrollY)) {
        lastScrollYRef.current = snapshot.scrollY;
        return scheduleScrollRestore(snapshot.scrollY);
      }
      optionsRef.current.onRestoreMiss?.();
      return;
    }
    deleteFeedScrollSnapshot(effectiveKey);
    optionsRef.current.onRestoreMiss?.();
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
  initialDocumentNavWindowRef = null;
  initialDocumentNavConsumed = false;
  initialDocumentUrl = null;
}
