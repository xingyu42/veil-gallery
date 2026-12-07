"use client";

import * as Popover from "@radix-ui/react-popover";
import Link from "next/link";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { ChevronRight, Plus } from "lucide-react";
import { markInAppNavigation } from "@/lib/in-app-navigation";
import type { TagItem } from "@/lib/types";

const DEBOUNCE_MS = 300;
const MAX_SUGGESTIONS = 10;
const ARROW_REPEAT_INTERVAL_MS = 65;

interface TagAutocompleteInputProps {
  selectedTags: readonly string[];
  popularTags?: readonly TagItem[];
  onSelectTag: (tagName: string) => void;
  onRemoveLastTag?: () => void;
  onSubmitSearch?: () => void;
  openPopularOnFocus?: boolean;
  allTagsHref?: string;
  onNavigateAllTags?: () => void;
  portal?: boolean;
  className?: string;
  inputClassName?: string;
}

function normalizeTagKey(tag: string): string {
  return tag.trim().normalize("NFKC").toLowerCase();
}

function computeNextOptionIndex(
  prev: number,
  count: number,
  isDown: boolean,
  wrap: boolean
): number {
  if (wrap) {
    return isDown ? (prev + 1) % count : (prev - 1 + count) % count;
  }
  if (isDown) {
    return prev < 0 ? 0 : Math.min(prev + 1, count - 1);
  }
  return prev < 0 ? count - 1 : Math.max(prev - 1, 0);
}

export default function TagAutocompleteInput({
  selectedTags,
  popularTags,
  onSelectTag,
  onRemoveLastTag,
  onSubmitSearch,
  openPopularOnFocus = false,
  allTagsHref,
  onNavigateAllTags,
  portal = true,
  className = "",
  inputClassName = "",
}: TagAutocompleteInputProps) {
  const listboxId = useId();
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState<TagItem[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);
  const focusedRef = useRef(false);
  const composingRef = useRef(false);
  const lastArrowStepAtRef = useRef(0);

  const selectedKeySet = useMemo(
    () => new Set(selectedTags.map(normalizeTagKey)),
    [selectedTags]
  );

  const trimmedInput = inputValue.trim();

  const rawOptions = useMemo(() => {
    if (trimmedInput) return suggestions;
    return popularTags ? [...popularTags] : [];
  }, [popularTags, suggestions, trimmedInput]);

  const visibleOptions = useMemo(() => {
    const filtered: TagItem[] = [];
    const seen = new Set<string>();
    for (const tag of rawOptions) {
      const key = normalizeTagKey(tag.name);
      if (!key || selectedKeySet.has(key) || seen.has(key)) continue;
      seen.add(key);
      filtered.push(tag);
      if (filtered.length >= MAX_SUGGESTIONS) break;
    }
    return filtered;
  }, [rawOptions, selectedKeySet]);

  const cancelPendingFetch = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const closeMenu = useCallback(() => {
    requestSeqRef.current += 1;
    lastArrowStepAtRef.current = 0;
    cancelPendingFetch();
    setLoading(false);
    setOpen(false);
    setActiveIndex(-1);
  }, [cancelPendingFetch]);

  useEffect(() => {
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;
    cancelPendingFetch();

    if (!trimmedInput || !focusedRef.current) {
      setSuggestions([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      if (seq !== requestSeqRef.current || !focusedRef.current) return;
      const controller = new AbortController();
      abortRef.current = controller;

      const url = `/api/tags?q=${encodeURIComponent(trimmedInput)}&sort=popular&limit=${MAX_SUGGESTIONS}`;
      void fetch(url, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return { items: [] as TagItem[] };
          return (await res.json()) as { items?: TagItem[] };
        })
        .then((payload) => {
          if (seq !== requestSeqRef.current || !focusedRef.current) return;
          const items = Array.isArray(payload?.items) ? payload.items : [];
          setSuggestions(items);
          setOpen(true);
          setActiveIndex(items.length > 0 ? 0 : -1);
          setLoading(false);
        })
        .catch(() => {
          if (seq !== requestSeqRef.current) return;
          if (controller.signal.aborted) return;
          setSuggestions([]);
          setLoading(false);
        });
    }, DEBOUNCE_MS);

    return () => {
      cancelPendingFetch();
    };
  }, [cancelPendingFetch, trimmedInput]);

  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    if (visibleOptions.length === 0) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((prev) =>
      prev < 0 || prev >= visibleOptions.length ? 0 : prev
    );
  }, [open, visibleOptions.length]);

  useEffect(() => {
    return () => {
      focusedRef.current = false;
      requestSeqRef.current += 1;
      cancelPendingFetch();
    };
  }, [cancelPendingFetch]);

  const commitTag = useCallback(
    (rawTag: string) => {
      const clean = rawTag.trim();
      if (!clean) return;
      onSelectTag(clean);
      setInputValue("");
      setSuggestions([]);
      closeMenu();
    },
    [closeMenu, onSelectTag]
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      composingRef.current ||
      event.nativeEvent?.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (visibleOptions.length === 0) return;
      event.preventDefault();
      focusedRef.current = true;
      const isDown = event.key === "ArrowDown";
      const now = Date.now();
      if (
        event.repeat &&
        now - lastArrowStepAtRef.current < ARROW_REPEAT_INTERVAL_MS
      ) {
        return;
      }
      lastArrowStepAtRef.current = now;
      if (!open) {
        setOpen(true);
        setActiveIndex(isDown ? 0 : visibleOptions.length - 1);
        return;
      }
      setActiveIndex((prev) =>
        computeNextOptionIndex(prev, visibleOptions.length, isDown, !event.repeat)
      );
      return;
    }

    if (event.key === "Escape") {
      if (open || loading) {
        event.preventDefault();
        closeMenu();
      }
      return;
    }

    if (event.key === "Backspace") {
      if (inputValue === "" && selectedTags.length > 0 && onRemoveLastTag) {
        event.preventDefault();
        onRemoveLastTag();
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      if (open) {
        const activeOption =
          activeIndex >= 0 ? visibleOptions[activeIndex] : undefined;
        if (activeOption) {
          commitTag(activeOption.name);
        } else if (trimmedInput) {
          commitTag(trimmedInput);
        }
        return;
      }
      if (trimmedInput) {
        commitTag(trimmedInput);
        return;
      }
      onSubmitSearch?.();
    }
  };

  const hasPopularFallback =
    openPopularOnFocus && (visibleOptions.length > 0 || Boolean(allTagsHref));

  const isExpanded =
    open &&
    (visibleOptions.length > 0 ||
      (trimmedInput.length > 0 && !loading) ||
      (!trimmedInput && Boolean(allTagsHref) && openPopularOnFocus));
  const activeOptionId =
    isExpanded && activeIndex >= 0 && visibleOptions[activeIndex]
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  const popoverContent = (
    <Popover.Content
      align="start"
      side="bottom"
      sideOffset={6}
      collisionPadding={12}
      onOpenAutoFocus={(e) => e.preventDefault()}
      onCloseAutoFocus={(e) => e.preventDefault()}
      onPointerDownOutside={(e) => {
        if (containerRef.current?.contains(e.target as Node)) {
          e.preventDefault();
          return;
        }
        focusedRef.current = false;
        closeMenu();
      }}
      onFocusOutside={(e) => {
        if (containerRef.current?.contains(e.target as Node)) {
          e.preventDefault();
        }
      }}
      className="veil-dropdown-content pointer-events-auto z-[60] w-[var(--radix-popover-trigger-width)] min-w-60 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-xl border border-border bg-surface p-1 text-xs text-foreground outline-none"
    >
      <div className="max-h-60 overflow-y-auto">
        {!trimmedInput && visibleOptions.length > 0 && (
          <div className="px-2.5 pt-1.5 pb-1 text-[11px] text-subtle">
            热门标签
          </div>
        )}
        <ul id={listboxId} role="listbox" aria-label="标签建议">
          {visibleOptions.length > 0 ? (
            visibleOptions.map((tag, index) => {
              const highlighted = index === activeIndex;
              return (
                <li
                  key={tag.id}
                  id={`${listboxId}-opt-${index}`}
                  role="option"
                  aria-selected={highlighted}
                  onPointerDown={(e) => e.preventDefault()}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => commitTag(tag.name)}
                  className={`flex cursor-pointer select-none items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 transition-colors duration-75 ${
                    highlighted
                      ? "bg-surface-hover text-foreground"
                      : "text-muted hover:bg-surface-hover hover:text-foreground"
                  }`}
                >
                  <span className="min-w-0 truncate">#{tag.name}</span>
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-subtle">
                    {tag.gallery_count.toLocaleString()}
                  </span>
                </li>
              );
            })
          ) : trimmedInput ? (
            <li className="px-2.5 py-2 text-subtle">未找到匹配标签</li>
          ) : null}
        </ul>
      </div>

      {allTagsHref && (
        <div className="mt-1 border-t border-border pt-1">
          <Link
            href={allTagsHref}
            onPointerDown={(e) => e.preventDefault()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              if (
                e.metaKey ||
                e.ctrlKey ||
                e.shiftKey ||
                e.altKey ||
                e.button !== 0
              ) {
                return;
              }
              closeMenu();
              onNavigateAllTags?.();
              markInAppNavigation();
            }}
            className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs text-muted transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
          >
            <span>全部标签</span>
            <ChevronRight
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </Link>
        </div>
      )}
    </Popover.Content>
  );

  return (
    <Popover.Root
      modal={false}
      open={isExpanded}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          closeMenu();
        }
      }}
    >
      <Popover.Anchor
        ref={containerRef}
        className={`relative flex items-center ${className}`}
      >
        <input
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isExpanded}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-label="添加标签筛选"
          value={inputValue}
          onFocus={() => {
            focusedRef.current = true;
            if (!trimmedInput && hasPopularFallback) {
              setOpen(true);
            }
          }}
          onClick={() => {
            focusedRef.current = true;
            if (!open && !trimmedInput && hasPopularFallback) {
              setOpen(true);
            }
          }}
          onChange={(e) => {
            const next = e.target.value;
            if (next.trim()) {
              focusedRef.current = true;
            }
            setInputValue(next);
            if (!next.trim()) {
              if (focusedRef.current && hasPopularFallback) {
                cancelPendingFetch();
                setSuggestions([]);
                setLoading(false);
                setOpen(true);
                setActiveIndex(0);
              } else {
                closeMenu();
              }
            }
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={handleKeyDown}
          onKeyUp={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              lastArrowStepAtRef.current = 0;
            }
          }}
          onBlur={() => {
            focusedRef.current = false;
            closeMenu();
          }}
          placeholder="+ 添加标签"
          className={`h-9 w-40 rounded-full bg-surface pl-3.5 pr-9 text-xs text-foreground placeholder:text-[13px] placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover sm:w-44 md:placeholder:text-xs ${inputClassName}`}
        />

        {trimmedInput && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => commitTag(trimmedInput)}
            aria-label="确认添加标签"
            className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-foreground transition-colors duration-150 hover:bg-surface-hover"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </Popover.Anchor>

      {portal ? <Popover.Portal>{popoverContent}</Popover.Portal> : popoverContent}
    </Popover.Root>
  );
}
