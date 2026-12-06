"use client";

import * as Popover from "@radix-ui/react-popover";
import { type ReactNode, useRef } from "react";
import { Clock, X } from "lucide-react";

interface SearchHistoryDropdownProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  items: readonly string[];
  onSelect: (term: string) => void;
  onRemove: (term: string) => void;
  onClearAll: () => void;
  className?: string;
  anchorClassName?: string;
  children?: ReactNode;
}

export default function SearchHistoryDropdown({
  open,
  onOpenChange,
  items,
  onSelect,
  onRemove,
  onClearAll,
  className = "",
  anchorClassName,
  children,
}: SearchHistoryDropdownProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const isOpen = (open ?? true) && items.length > 0;

  if (!children && !isOpen) return null;

  return (
    <Popover.Root
      modal={false}
      open={isOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onOpenChange?.(false);
      }}
    >
      {children ? (
        <Popover.Anchor ref={anchorRef} className={anchorClassName}>
          {children}
        </Popover.Anchor>
      ) : (
        <Popover.Anchor
          ref={anchorRef}
          className="sr-only"
          aria-hidden="true"
        />
      )}

      <Popover.Portal>
        <Popover.Content
          align="start"
          side="bottom"
          sideOffset={6}
          collisionPadding={12}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            if (anchorRef.current?.contains(e.target as Node)) {
              e.preventDefault();
              return;
            }
            onOpenChange?.(false);
          }}
          onFocusOutside={(e) => {
            if (anchorRef.current?.contains(e.target as Node)) {
              e.preventDefault();
            }
          }}
          onMouseDown={(e) => e.preventDefault()}
          role="region"
          aria-label="最近搜索"
          className={`veil-dropdown-content z-50 w-[min(var(--radix-popover-trigger-width),calc(100vw-1.5rem))] min-w-[220px] overflow-hidden rounded-xl border border-border bg-surface p-1.5 text-xs text-foreground outline-none ${className}`}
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
                  <X
                    className="h-3 w-3"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
