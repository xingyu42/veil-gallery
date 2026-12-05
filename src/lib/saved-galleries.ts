"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { GalleryListItem } from "./types";

const STORAGE_KEY = "veil-saved-galleries-v1";
const MAX_SAVED_ITEMS = 500;
const EMPTY_LIST: GalleryListItem[] = [];

type Listener = () => void;
const listeners = new Set<Listener>();
let cachedRaw: string | null = null;
let cachedParsed: GalleryListItem[] = EMPTY_LIST;

function readSnapshot(): GalleryListItem[] {
  if (typeof window === "undefined") return EMPTY_LIST;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedParsed;
    cachedRaw = raw;
    if (!raw) {
      cachedParsed = EMPTY_LIST;
      return cachedParsed;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedParsed = EMPTY_LIST;
      return cachedParsed;
    }
    cachedParsed = parsed.filter(
      (item): item is GalleryListItem =>
        Boolean(item) && typeof item === "object" && typeof item.id === "number"
    );
    return cachedParsed;
  } catch {
    return EMPTY_LIST;
  }
}

function getServerSnapshot(): GalleryListItem[] {
  return EMPTY_LIST;
}

function writeSnapshot(items: GalleryListItem[]): void {
  if (typeof window === "undefined") return;
  const trimmed = items.slice(0, MAX_SAVED_ITEMS);
  try {
    const serialized = JSON.stringify(trimmed);
    window.localStorage.setItem(STORAGE_KEY, serialized);
    cachedRaw = serialized;
    cachedParsed = trimmed;
  } catch {
    // Storage quota or privacy mode: keep in-memory cache updated for this tab.
    cachedParsed = trimmed;
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => listeners.delete(listener);
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cachedRaw = null;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/**
 * Client-side localStorage bookmark store for saving photo sets without an account.
 */
export function useSavedGalleries() {
  const savedItems = useSyncExternalStore(subscribe, readSnapshot, getServerSnapshot);

  const savedIds = useMemo(
    () => new Set(savedItems.map((item) => item.id)),
    [savedItems]
  );

  const isSaved = useCallback(
    (id: number) => savedIds.has(id),
    [savedIds]
  );

  const toggleSaved = useCallback((item: GalleryListItem) => {
    const current = readSnapshot();
    const exists = current.some((entry) => entry.id === item.id);
    const next = exists
      ? current.filter((entry) => entry.id !== item.id)
      : [item, ...current];
    writeSnapshot(next);
  }, []);

  return {
    savedItems,
    savedIds,
    count: savedItems.length,
    isSaved,
    toggleSaved,
  };
}
