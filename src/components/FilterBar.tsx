"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useState, useTransition } from "react";
import type { CategoryItem } from "@/lib/types";

const DEFAULT_VISIBLE_COUNT = 12;

interface Props {
  categories: CategoryItem[];
  currentCategory?: string;
  basePath?: string; // default /galleries
}

export default function FilterBar({
  categories,
  currentCategory,
  basePath = "/galleries",
}: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();
  const [expanded, setExpanded] = useState(false);

  const setCategory = useCallback(
    (cat: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (cat) {
        params.set("category", cat);
      } else {
        params.delete("category");
      }
      params.delete("page");
      const qs = params.toString();
      startTransition(() => {
        router.push(`${basePath}${qs ? `?${qs}` : ""}`);
      });
    },
    [router, searchParams, basePath]
  );

  const canExpand = categories.length > DEFAULT_VISIBLE_COUNT;

  const visibleCategories = useMemo(() => {
    if (expanded || !canExpand) return categories;
    const top = categories.slice(0, DEFAULT_VISIBLE_COUNT);
    if (
      currentCategory &&
      !top.some((item) => item.name === currentCategory)
    ) {
      const activeItem = categories.find(
        (item) => item.name === currentCategory
      );
      if (activeItem) return [...top, activeItem];
    }
    return top;
  }, [categories, expanded, canExpand, currentCategory]);

  return (
    <div
      className={`mb-8 flex flex-wrap items-center gap-2 transition-opacity ${
        isPending ? "opacity-60" : "opacity-100"
      }`}
    >
      <button
        type="button"
        onClick={() => setCategory(null)}
        className={`rounded-full px-3 py-1.5 text-sm transition ${
          !currentCategory
            ? "bg-accent/10 text-accent ring-1 ring-accent/40"
            : "border border-border bg-card text-muted hover:border-accent/40 hover:text-foreground"
        }`}
      >
        全部
      </button>
      {visibleCategories.map((c) => (
        <button
          key={c.name}
          type="button"
          onClick={() => setCategory(c.name)}
          className={`rounded-full px-3 py-1.5 text-sm transition ${
            currentCategory === c.name
              ? "bg-accent/10 text-accent ring-1 ring-accent/40"
              : "border border-border bg-card text-muted hover:border-accent/40 hover:text-foreground"
          }`}
        >
          {c.name}
          <span className="ml-1.5 text-xs opacity-60">{c.gallery_count}</span>
        </button>
      ))}
      {canExpand && (
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="rounded-full border border-dashed border-border px-3 py-1.5 text-xs text-subtle transition hover:border-accent/50 hover:text-accent"
        >
          {expanded ? "收起分类" : `展开全部分类 (${categories.length})`}
        </button>
      )}
    </div>
  );
}
