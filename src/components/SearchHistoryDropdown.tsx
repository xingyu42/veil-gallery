"use client";

import { Clock, X } from "lucide-react";

interface SearchHistoryDropdownProps {
  items: readonly string[];
  onSelect: (term: string) => void;
  onRemove: (term: string) => void;
  onClearAll: () => void;
  className?: string;
}

export default function SearchHistoryDropdown({
  items,
  onSelect,
  onRemove,
  onClearAll,
  className = "",
}: SearchHistoryDropdownProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="最近搜索"
      onMouseDown={(e) => e.preventDefault()}
      className={`absolute left-0 right-0 top-full z-40 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface p-1.5 text-xs text-foreground ${className}`}
    >
      <div className="flex items-center justify-between px-2 py-1">
        <span className="text-[11px] font-medium text-subtle">最近搜索</span>
        <button
          type="button"
          onClick={onClearAll}
          className="rounded px-1.5 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:bg-surface-hover hover:text-foreground"
        >
          清空历史
        </button>
      </div>

      <ul className="max-h-64 overflow-y-auto">
        {items.map((term) => (
          <li
            key={term}
            className="flex items-center gap-1 rounded-lg transition-colors duration-150 hover:bg-surface-hover"
          >
            <button
              type="button"
              onClick={() => onSelect(term)}
              className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-foreground"
            >
              <Clock
                className="h-3 w-3 shrink-0 text-subtle"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">{term}</span>
            </button>
            <button
              type="button"
              onClick={() => onRemove(term)}
              aria-label={`删除搜索历史 ${term}`}
              className="mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-subtle transition-colors duration-150 hover:text-foreground"
            >
              <X className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
