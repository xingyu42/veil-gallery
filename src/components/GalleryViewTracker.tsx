"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "./AuthProvider";

interface Props {
  id: number;
  title: string;
  coverId: number;
  category: string | null;
  imageCount: number;
}

function storageKey(id: number): string {
  return `vg:pv:${id}`;
}

function historyStorageKey(userId: number, id: number): string {
  return `vg:hist:${userId}:${id}`;
}

/**
 * Client beacon for gallery detail PV and Member gallery-level View History.
 * ISR-safe (page HTML may be cached).
 * sessionStorage: once per tab session per id (StrictMode + soft navigations).
 * Server still enforces 1/300s per IP+id for PV.
 */
export default function GalleryViewTracker({
  id,
  title,
  coverId,
  category,
  imageCount,
}: Props) {
  const { authenticated, user } = useAuth();
  const recordedHistoryKeysRef = useRef(new Set<string>());

  useEffect(() => {
    if (!id || id <= 0) return;

    try {
      if (sessionStorage.getItem(storageKey(id))) return;
      sessionStorage.setItem(storageKey(id), "1");
    } catch {
      // Private mode / blocked storage — still attempt one POST; server dedupes.
    }

    const body = JSON.stringify({
      id,
      title,
      coverId,
      category,
      imageCount,
    });

    fetch("/api/view/gallery", {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body,
    }).catch(() => {});
  }, [id, title, coverId, category, imageCount]);

  const userId = user?.id ?? null;
  const historyPaused = user?.historyPaused ?? false;

  useEffect(() => {
    if (!authenticated || !userId || historyPaused || !Number.isSafeInteger(id) || id <= 0) {
      return;
    }

    const key = historyStorageKey(userId, id);
    if (recordedHistoryKeysRef.current.has(key)) {
      return;
    }

    try {
      if (typeof sessionStorage !== "undefined") {
        if (sessionStorage.getItem(key)) {
          recordedHistoryKeysRef.current.add(key);
          return;
        }
        sessionStorage.setItem(key, "1");
      }
    } catch {
      // Private mode / blocked storage — still attempt one POST; ref dedupes in-memory.
    }

    recordedHistoryKeysRef.current.add(key);

    Promise.resolve(
      fetch(`/api/me/history/${id}`, {
        method: "POST",
        keepalive: true,
        credentials: "same-origin",
      })
    ).catch(() => {});
  }, [authenticated, userId, historyPaused, id]);

  return null;
}
