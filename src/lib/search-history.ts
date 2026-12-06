"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const SEARCH_HISTORY_STORAGE_KEY = "veil:search-history:v1";
export const SEARCH_HISTORY_EVENT = "veil:search-history-change";
export const MAX_SEARCH_HISTORY = 16;
const MAX_TERM_LENGTH = 120;

export interface SearchHistoryStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function normalizeHistoryKey(term: string): string {
  return term.trim().normalize("NFKC").toLowerCase();
}

export function normalizeHistoryTerm(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed) return "";
  return trimmed.slice(0, MAX_TERM_LENGTH);
}

function resolveStorage(
  storage?: SearchHistoryStorageLike | null
): SearchHistoryStorageLike | null {
  if (storage !== undefined) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function notifyHistoryChange(next: readonly string[]): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent(SEARCH_HISTORY_EVENT, { detail: { items: [...next] } })
    );
  } catch {
    // Ignore event dispatch failures in restricted environments.
  }
}

export function addHistoryTerm(
  history: readonly string[],
  term: string,
  maxItems = MAX_SEARCH_HISTORY
): string[] {
  const normalized = normalizeHistoryTerm(term);
  if (!normalized) return [...history];
  const cap = Math.max(1, Math.floor(maxItems));
  const targetKey = normalizeHistoryKey(normalized);
  const next = [normalized];
  const seen = new Set<string>([targetKey]);

  for (const item of history) {
    const clean = normalizeHistoryTerm(item);
    if (!clean) continue;
    const key = normalizeHistoryKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(clean);
    if (next.length >= cap) break;
  }

  return next.slice(0, cap);
}

export function removeHistoryTerm(
  history: readonly string[],
  term: string
): string[] {
  const targetKey = normalizeHistoryKey(term);
  if (!targetKey) return [...history];
  return history.filter((item) => normalizeHistoryKey(item) !== targetKey);
}

export function readSearchHistory(
  storage?: SearchHistoryStorageLike | null
): string[] {
  const target = resolveStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(SEARCH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const items: string[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "string") continue;
      const clean = normalizeHistoryTerm(entry);
      if (!clean) continue;
      const key = normalizeHistoryKey(clean);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(clean);
      if (items.length >= MAX_SEARCH_HISTORY) break;
    }
    return items;
  } catch {
    return [];
  }
}

export function writeSearchHistory(
  items: readonly string[],
  storage?: SearchHistoryStorageLike | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    if (items.length === 0) {
      target.removeItem(SEARCH_HISTORY_STORAGE_KEY);
    } else {
      target.setItem(
        SEARCH_HISTORY_STORAGE_KEY,
        JSON.stringify(items.slice(0, MAX_SEARCH_HISTORY))
      );
    }
    return true;
  } catch {
    return false;
  }
}

export function recordSearchHistory(
  term: string,
  storage?: SearchHistoryStorageLike | null
): string[] {
  const current = readSearchHistory(storage);
  const next = addHistoryTerm(current, term);
  writeSearchHistory(next, storage);
  if (storage === undefined) {
    notifyHistoryChange(next);
  }
  return next;
}

export function deleteSearchHistoryItem(
  term: string,
  storage?: SearchHistoryStorageLike | null
): string[] {
  const current = readSearchHistory(storage);
  const next = removeHistoryTerm(current, term);
  writeSearchHistory(next, storage);
  if (storage === undefined) {
    notifyHistoryChange(next);
  }
  return next;
}

export function clearSearchHistory(
  storage?: SearchHistoryStorageLike | null
): string[] {
  writeSearchHistory([], storage);
  if (storage === undefined) {
    notifyHistoryChange([]);
  }
  return [];
}

export function useSearchHistory(): {
  history: string[];
  addTerm: (term: string) => void;
  removeTerm: (term: string) => void;
  clearAll: () => void;
} {
  const [history, setHistory] = useState<string[]>([]);
  const historyRef = useRef<string[]>([]);

  useEffect(() => {
    const initial = readSearchHistory();
    historyRef.current = initial;
    setHistory(initial);

    const onCustomSync = (event: Event) => {
      const detail = (event as CustomEvent<{ items?: string[] }>).detail;
      const next = Array.isArray(detail?.items)
        ? detail.items
        : readSearchHistory();
      historyRef.current = next;
      setHistory(next);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SEARCH_HISTORY_STORAGE_KEY) {
        const next = readSearchHistory();
        historyRef.current = next;
        setHistory(next);
      }
    };

    window.addEventListener(SEARCH_HISTORY_EVENT, onCustomSync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SEARCH_HISTORY_EVENT, onCustomSync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const addTerm = useCallback((term: string) => {
    const clean = normalizeHistoryTerm(term);
    if (!clean) return;
    const next = addHistoryTerm(historyRef.current, clean);
    historyRef.current = next;
    writeSearchHistory(next);
    setHistory(next);
    notifyHistoryChange(next);
  }, []);

  const removeTerm = useCallback((term: string) => {
    const next = removeHistoryTerm(historyRef.current, term);
    historyRef.current = next;
    writeSearchHistory(next);
    setHistory(next);
    notifyHistoryChange(next);
  }, []);

  const clearAll = useCallback(() => {
    historyRef.current = [];
    writeSearchHistory([]);
    setHistory([]);
    notifyHistoryChange([]);
  }, []);

  return { history, addTerm, removeTerm, clearAll };
}
