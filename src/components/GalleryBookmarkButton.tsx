"use client";

import { Bookmark } from "lucide-react";
import { useSavedGalleries } from "@/lib/saved-galleries";
import type { GalleryListItem } from "@/lib/types";

export default function GalleryBookmarkButton({
  gallery,
}: {
  gallery: GalleryListItem;
}) {
  const { isSaved, toggleSaved } = useSavedGalleries();
  const saved = isSaved(gallery.id);

  return (
    <button
      type="button"
      onClick={() => toggleSaved(gallery)}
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
