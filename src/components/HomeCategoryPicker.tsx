"use client";

import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, Search, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import ModalDialog from "./ModalDialog";
import type { CategoryItem } from "@/lib/types";

export type CategoryPickerMode = "closed" | "popover" | "drawer";

export interface HomeCategoryPickerProps {
  categories: CategoryItem[];
  activeCategory: string | null;
  isFeedTab: boolean;
  mode: CategoryPickerMode;
  onModeChange: (next: CategoryPickerMode) => void;
  onSelectCategory: (name: string) => void;
  onSelectLatest: () => void;
}

export function filterCategories(
  categories: readonly CategoryItem[],
  query: string
): CategoryItem[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [...categories];
  return categories.filter((cat) =>
    cat.name.toLocaleLowerCase().includes(normalized)
  );
}

export default function HomeCategoryPicker({
  categories,
  activeCategory,
  isFeedTab,
  mode,
  onModeChange,
  onSelectCategory,
  onSelectLatest,
}: HomeCategoryPickerProps) {
  const [filterQuery, setFilterQuery] = useState("");
  const filteredCategories = filterCategories(categories, filterQuery);
  const isFiltered = filterQuery.trim().length > 0;

  useEffect(() => {
    if (
      mode === "closed" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(min-width: 768px)");
    const handleViewportChange = (event: MediaQueryListEvent) => {
      if (
        (mode === "popover" && !event.matches) ||
        (mode === "drawer" && event.matches)
      ) {
        setFilterQuery("");
        onModeChange("closed");
      }
    };
    mq.addEventListener("change", handleViewportChange);
    return () => {
      mq.removeEventListener("change", handleViewportChange);
    };
  }, [mode, onModeChange]);

  const handlePopoverOpenChange = (open: boolean) => {
    if (!open) {
      setFilterQuery("");
      if (mode === "popover") {
        onModeChange("closed");
      }
      return;
    }
    onModeChange("popover");
  };

  const handleDrawerOpenChange = (open: boolean) => {
    if (!open) {
      setFilterQuery("");
      if (mode === "drawer") {
        onModeChange("closed");
      }
      return;
    }
    onModeChange("drawer");
  };

  const handlePickCategory = (name: string) => {
    setFilterQuery("");
    onSelectCategory(name);
  };

  const handlePickLatest = () => {
    setFilterQuery("");
    onSelectLatest();
  };

  const handleFilterKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && filteredCategories.length === 1) {
      event.preventDefault();
      handlePickCategory(filteredCategories[0]!.name);
    }
  };

  const renderPickerBody = (surface: "popover" | "drawer") => {
    const isDrawer = surface === "drawer";
    return (
      <div className={isDrawer ? "mt-3.5" : ""}>
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-subtle"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <input
            type="text"
            inputMode="search"
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
            onKeyDown={handleFilterKeyDown}
            placeholder="筛选分类..."
            aria-label="按名称筛选分类"
            className={`w-full rounded-lg border border-border bg-background pl-8 pr-8 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] focus:border-foreground/30 ${
              isDrawer ? "h-10" : "h-8"
            }`}
          />
          {filterQuery.length > 0 && (
            <button
              type="button"
              aria-label="清空分类筛选"
              onClick={() => setFilterQuery("")}
              className="absolute right-1.5 flex h-6 w-6 items-center justify-center rounded-md text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="mb-2 mt-2.5 flex items-center justify-between gap-2 text-xs text-subtle">
          <span className="tabular-nums">
            {isFiltered
              ? `匹配 ${filteredCategories.length} / ${categories.length}`
              : `全部分类 ${categories.length}`}
          </span>
          {activeCategory && (
            <button
              type="button"
              onClick={handlePickLatest}
              className="text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground"
            >
              回到最新
            </button>
          )}
        </div>

        {filteredCategories.length > 0 ? (
          <div
            className={`flex flex-wrap gap-1.5 overflow-y-auto pr-0.5 ${
              isDrawer ? "max-h-[50dvh]" : "max-h-72"
            }`}
          >
            {filteredCategories.map((cat) => {
              const active = isFeedTab && activeCategory === cat.name;
              return (
                <button
                  key={cat.name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handlePickCategory(cat.name)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 text-xs transition-colors duration-150 ease-[var(--ease-out)] ${
                    isDrawer ? "min-h-10 py-2" : "py-1.5"
                  } ${
                    active
                      ? "bg-accent font-medium text-accent-foreground"
                      : "text-muted hover:bg-surface-hover hover:text-foreground"
                  }`}
                >
                  <span>{cat.name}</span>
                  <span
                    className={`tabular-nums text-[11px] ${
                      active ? "text-accent-foreground/70" : "text-subtle"
                    }`}
                  >
                    {cat.gallery_count}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="py-6 text-center text-xs text-subtle">
            未找到匹配的分类
          </p>
        )}
      </div>
    );
  };

  return (
    <>
      <Popover.Root
        modal={false}
        open={mode === "popover"}
        onOpenChange={handlePopoverOpenChange}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className="group hidden shrink-0 items-center gap-1 py-2 text-[13px] text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground data-[state=open]:font-medium data-[state=open]:text-foreground md:inline-flex"
          >
            <span>全部分类</span>
            <ChevronDown
              className="h-3.5 w-3.5 transition-transform duration-150 ease-[var(--ease-out)] group-data-[state=open]:rotate-180"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            id="home-all-categories-popover"
            align="start"
            side="bottom"
            sideOffset={8}
            collisionPadding={12}
            aria-label="全部分类"
            className="veil-dropdown-content z-50 w-[min(28rem,calc(100vw-1.5rem))] rounded-xl border border-border bg-surface p-3.5 text-foreground outline-none"
          >
            {renderPickerBody("popover")}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <button
        type="button"
        aria-expanded={mode === "drawer"}
        aria-haspopup="dialog"
        data-state={mode === "drawer" ? "open" : "closed"}
        onClick={() => handleDrawerOpenChange(mode !== "drawer")}
        className="group inline-flex shrink-0 items-center gap-1 py-2 text-[13px] text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground data-[state=open]:font-medium data-[state=open]:text-foreground md:hidden"
      >
        <span>全部分类</span>
        <ChevronDown
          className="h-3.5 w-3.5 transition-transform duration-150 ease-[var(--ease-out)] group-data-[state=open]:rotate-180"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      <ModalDialog
        open={mode === "drawer"}
        onOpenChange={handleDrawerOpenChange}
        placement="bottom"
        title="全部分类"
        closeLabel="关闭分类面板"
      >
        {renderPickerBody("drawer")}
      </ModalDialog>
    </>
  );
}
