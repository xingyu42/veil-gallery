"use client";

import * as Popover from "@radix-ui/react-popover";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Clock, X } from "lucide-react";

export interface UseSearchHistoryListboxOptions {
  open: boolean;
  items: readonly string[];
  onSelect: (term: string) => void;
  onRemove: (term: string) => void;
  onClose: () => void;
  onOpen?: () => void;
}

export function useSearchHistoryListbox({
  open,
  items,
  onSelect,
  onRemove,
  onClose,
  onOpen,
}: UseSearchHistoryListboxOptions) {
  const listboxId = useId();
  const isOpen = open && items.length > 0;
  const [activeIndex, setActiveIndex] = useState(-1);

  useEffect(() => {
    if (!isOpen) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((prev) =>
      prev >= items.length ? Math.max(items.length - 1, -1) : prev
    );
  }, [isOpen, items.length]);

  const activeOptionId =
    isOpen && activeIndex >= 0 && activeIndex < items.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent?.isComposing || event.keyCode === 229) {
        return;
      }

      if (!isOpen) {
        if (event.key === "ArrowDown" && items.length > 0 && onOpen) {
          event.preventDefault();
          onOpen();
          setActiveIndex(0);
        }
        return;
      }

      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % items.length));
        return;
      }

      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
        return;
      }

      if (event.key === "Enter") {
        if (activeIndex >= 0 && activeIndex < items.length) {
          event.preventDefault();
          onSelect(items[activeIndex]);
        }
        return;
      }

      if (event.key === "Delete") {
        if (activeIndex >= 0 && activeIndex < items.length) {
          event.preventDefault();
          const target = items[activeIndex];
          const remaining = items.length - 1;
          setActiveIndex(
            remaining <= 0 ? -1 : Math.min(activeIndex, remaining - 1)
          );
          onRemove(target);
        }
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setActiveIndex(-1);
        onClose();
      }
    },
    [activeIndex, isOpen, items, onClose, onOpen, onRemove, onSelect]
  );

  const inputAriaProps = {
    role: "combobox" as const,
    "aria-autocomplete": "list" as const,
    "aria-expanded": isOpen,
    "aria-controls": isOpen ? listboxId : undefined,
    "aria-activedescendant": activeOptionId,
  };

  return {
    listboxId,
    activeIndex,
    setActiveIndex,
    activeOptionId,
    inputAriaProps,
    handleKeyDown,
  };
}

interface SearchHistoryDropdownProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  items: readonly string[];
  onSelect: (term: string) => void;
  onRemove: (term: string) => void;
  onClearAll: () => void;
  listboxId?: string;
  activeIndex?: number;
  onActiveIndexChange?: (index: number) => void;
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
  listboxId,
  activeIndex = -1,
  onActiveIndexChange,
  className = "",
  anchorClassName,
  children,
}: SearchHistoryDropdownProps) {
  const fallbackId = useId();
  const resolvedListboxId = listboxId ?? fallbackId;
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

          <ul
            id={resolvedListboxId}
            role="listbox"
            aria-label="最近搜索"
            className="max-h-64 overflow-y-auto"
          >
            {items.map((term, index) => {
              const highlighted = index === activeIndex;
              return (
                <li
                  key={term}
                  id={`${resolvedListboxId}-opt-${index}`}
                  role="option"
                  aria-selected={highlighted}
                  onMouseEnter={() => onActiveIndexChange?.(index)}
                  className={`flex items-center gap-1 rounded-lg transition-colors duration-150 ${
                    highlighted
                      ? "bg-surface-hover"
                      : "hover:bg-surface-hover"
                  }`}
                >
                  <button
                    type="button"
                    tabIndex={-1}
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
                    tabIndex={-1}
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
              );
            })}
          </ul>

          <div
            aria-hidden="true"
            className="mt-1 hidden items-center justify-between border-t border-border/60 px-2 pt-1.5 text-[10px] text-subtle sm:flex"
          >
            <span>↑↓ 选择</span>
            <span>Enter 搜索</span>
            <span>Delete 删除</span>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
