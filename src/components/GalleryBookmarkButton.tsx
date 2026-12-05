"use client";

import { Bookmark } from "lucide-react";
import { useEffect } from "react";
import type { GalleryListItem } from "@/lib/types";
import { useAuth } from "./AuthProvider";
import { useInteractions } from "./InteractionsProvider";

export default function GalleryBookmarkButton({
  gallery,
}: {
  gallery: GalleryListItem;
}) {
  const { authenticated } = useAuth();
  const { hydrateIds, isBookmarked, toggleBookmark } = useInteractions();
  const saved = isBookmarked(gallery.id);

  useEffect(() => {
    if (!authenticated) return;
    void hydrateIds([gallery.id]);
  }, [authenticated, gallery.id, hydrateIds]);

  return (
    <button
      type="button"
      onClick={() => void toggleBookmark(gallery.id)}
      aria-pressed={saved}
      aria-label={saved ? `取消收藏 ${gallery.title}` : `收藏 ${gallery.title}`}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] active:scale-95 ${
        saved
          ? "bg-saved/15 text-foreground ring-1 ring-saved/30"
          : "bg-surface text-foreground hover:bg-surface-hover"
      }`}
    >
      <Bookmark
        className={`h-3.5 w-3.5 ${saved ? "fill-saved text-saved" : "text-muted"}`}
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <span>{saved ? "已收藏" : "收藏"}</span>
    </button>
  );
}
