"use client";

import {
  Flame,
  Layers,
  Loader2,
  Search,
} from "lucide-react";
import Link from "next/link";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type {
  AdminGalleriesResponse,
  AdminGalleryFilter,
  AdminGallerySummary,
  AdminPopularItem,
  AdminPopularRemoveWindow,
  AdminPopularResponse,
  AdminPopularWindow,
} from "@/lib/account-types";
import {
  formatBatchSummary,
  requestAdminJson,
  runAdminBatch,
} from "@/lib/admin-client";
import {
  preventShiftTextSelection,
  useShiftRangeSelection,
} from "@/lib/use-shift-range-selection";
import AdminBatchActionBar from "./AdminBatchActionBar";
import AdminStatusPill from "./AdminStatusPill";
import AdminStickyTableWrap from "./AdminStickyTableWrap";
import ModalDialog, { ModalDialogClose } from "./ModalDialog";

const GALLERY_PAGE_SIZE = 24;
const POPULAR_LIMIT = 50;

export type AdminCatalogViewMode = "all" | "galleries" | "popular";

export interface AdminCatalogTabProps {
  refreshSignal?: number;
  initialFilter?: AdminGalleryFilter;
  onFilterChange?: (filter: AdminGalleryFilter) => void;
}

export function getCatalogViewPanels(viewMode: AdminCatalogViewMode): {
  showCatalog: boolean;
  showPopular: boolean;
} {
  return {
    showCatalog: viewMode === "all" || viewMode === "galleries",
    showPopular: viewMode === "all" || viewMode === "popular",
  };
}

const VIEW_MODE_OPTIONS: ReadonlyArray<{
  key: AdminCatalogViewMode;
  label: string;
}> = [
  { key: "all", label: "全部视图" },
  { key: "galleries", label: "仅看图集目录" },
  { key: "popular", label: "仅看热门榜单" },
];

const FILTER_OPTIONS: ReadonlyArray<{
  key: AdminGalleryFilter;
  label: string;
}> = [
  { key: "all", label: "全部" },
  { key: "hidden", label: "已屏蔽" },
  { key: "unenriched", label: "未富化" },
];

const POPULAR_WINDOW_OPTIONS: ReadonlyArray<{
  key: AdminPopularWindow;
  label: string;
}> = [
  { key: "day", label: "今日" },
  { key: "week", label: "本周" },
  { key: "month", label: "本月" },
  { key: "all", label: "总榜" },
];

const POPULAR_WINDOW_LABELS: Record<AdminPopularWindow, string> = {
  day: "今日榜",
  week: "本周榜",
  month: "本月榜",
  all: "总榜",
};

export function AdminHideGalleryDialog({
  target,
  reason,
  submitting,
  error,
  onReasonChange,
  onOpenChange,
  onConfirm,
}: {
  target: AdminGallerySummary | null;
  reason: string;
  submitting: boolean;
  error: string | null;
  onReasonChange: (next: string) => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const reasonInputId = useId();
  return (
    <ModalDialog
      open={target !== null}
      onOpenChange={onOpenChange}
      title={target ? `屏蔽图集 #${target.id}` : "屏蔽图集"}
      description="屏蔽后将立即从首页、搜索、热门榜单、个人列表及详情页隐藏，且后续同步会自动保留屏蔽状态。"
      variant="admin"
      closeLabel="关闭弹窗"
      closeDisabled={submitting}
    >
      {target && (
        <p className="mt-3 truncate rounded-md border border-border/70 bg-surface px-3 py-2 text-xs text-foreground">
          {target.title}
        </p>
      )}

      <div className="mt-4">
        <label
          htmlFor={reasonInputId}
          className="mb-1.5 block text-xs font-medium text-muted"
        >
          屏蔽原因（可选）
        </label>
        <input
          id={reasonInputId}
          type="text"
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          maxLength={200}
          disabled={submitting}
          placeholder="例如：缺图、坏图或内容不适"
          className="h-9 w-full rounded-md border border-border bg-surface px-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:border-foreground/40 focus:bg-surface-hover disabled:opacity-60"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-md border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        >
          {error}
        </div>
      )}

      <div className="mt-5 flex items-center justify-end gap-2">
        <ModalDialogClose asChild>
          <button
            type="button"
            disabled={submitting}
            className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
          >
            取消
          </button>
        </ModalDialogClose>
        <button
          type="button"
          disabled={submitting}
          onClick={onConfirm}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger/15 px-3.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          <span>确认屏蔽</span>
        </button>
      </div>
    </ModalDialog>
  );
}

export function AdminRemovePopularDialog({
  target,
  activeWindow,
  submitting,
  error,
  onOpenChange,
  onConfirm,
}: {
  target: AdminPopularItem | null;
  activeWindow: AdminPopularWindow;
  submitting: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (window: AdminPopularRemoveWindow) => void;
}) {
  const currentLabel = POPULAR_WINDOW_LABELS[activeWindow];
  return (
    <ModalDialog
      open={target !== null}
      onOpenChange={onOpenChange}
      title={target ? `移出热门榜单 #${target.galleryId}` : "移出热门榜单"}
      description={`选择仅将此图集移出当前「${currentLabel}」，或一次性从全部四个时间窗口榜单中移除（不影响图集本身展示）。`}
      variant="admin"
      closeLabel="关闭弹窗"
      closeDisabled={submitting}
    >
      {target && (
        <p className="mt-3 truncate rounded-md border border-border/70 bg-surface px-3 py-2 text-xs text-foreground">
          {target.title}
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-md border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        >
          {error}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        <ModalDialogClose asChild>
          <button
            type="button"
            disabled={submitting}
            className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
          >
            取消
          </button>
        </ModalDialogClose>
        <button
          type="button"
          disabled={submitting}
          onClick={() => onConfirm(activeWindow)}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          <span>仅移出{currentLabel}</span>
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => onConfirm("all_windows")}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger/15 px-3.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          <span>移出全部四个榜单</span>
        </button>
      </div>
    </ModalDialog>
  );
}

export function AdminBatchHideGalleriesDialog({
  open,
  eligibleCount,
  skippedCount,
  reason,
  submitting,
  error,
  onReasonChange,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  eligibleCount: number;
  skippedCount: number;
  reason: string;
  submitting: boolean;
  error: string | null;
  onReasonChange: (next: string) => void;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const reasonInputId = useId();
  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`批量屏蔽 ${eligibleCount} 套图集`}
      description="屏蔽后所选图集将立即从首页、搜索、热门榜单、个人列表及详情页隐藏，且每套实际变更都会写入操作审计日志。"
      variant="admin"
      closeLabel="关闭弹窗"
      closeDisabled={submitting}
    >
      {skippedCount > 0 && (
        <p className="mt-3 rounded-md border border-border bg-surface px-3 py-2 text-xs tabular-nums text-muted">
          已自动跳过 {skippedCount} 套已屏蔽图集。
        </p>
      )}

      <div className="mt-4">
        <label
          htmlFor={reasonInputId}
          className="mb-1.5 block text-xs font-medium text-muted"
        >
          批量屏蔽原因（可选）
        </label>
        <input
          id={reasonInputId}
          type="text"
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          maxLength={200}
          disabled={submitting}
          placeholder="例如：批量清理缺图、坏图或内容不适"
          className="h-9 w-full rounded-md border border-border bg-surface px-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:border-foreground/40 focus:bg-surface-hover disabled:opacity-60"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-md border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
        >
          {error}
        </div>
      )}

      <div className="mt-5 flex items-center justify-end gap-2">
        <ModalDialogClose asChild>
          <button
            type="button"
            disabled={submitting}
            className="inline-flex h-9 items-center justify-center rounded-md border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
          >
            取消
          </button>
        </ModalDialogClose>
        <button
          type="button"
          disabled={submitting || eligibleCount <= 0}
          onClick={onConfirm}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger/15 px-3.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          <span>确认批量屏蔽</span>
        </button>
      </div>
    </ModalDialog>
  );
}

export function AdminCatalogSection({
  galleries,
  filter,
  queryInput,
  hasActiveQuery = false,
  offset,
  loading,
  error,
  busyGalleryIds,
  selectedIds,
  allSelected = false,
  someSelected = false,
  batchBusy = false,
  onToggleItem,
  onToggleAll,
  onFilterChange,
  onQueryInputChange,
  onSearchSubmit,
  onResetSearch,
  onPageChange,
  onRetry,
  onRefreshGallery,
  onOpenHideDialog,
  onUnhideGallery,
}: {
  galleries: AdminGalleriesResponse | null;
  filter: AdminGalleryFilter;
  queryInput: string;
  hasActiveQuery?: boolean;
  offset: number;
  loading: boolean;
  error: string | null;
  busyGalleryIds: ReadonlySet<number>;
  selectedIds?: ReadonlySet<number>;
  allSelected?: boolean;
  someSelected?: boolean;
  batchBusy?: boolean;
  onToggleItem?: (galleryId: number, shiftKey: boolean) => void;
  onToggleAll?: () => void;
  onFilterChange: (next: AdminGalleryFilter) => void;
  onQueryInputChange: (next: string) => void;
  onSearchSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onResetSearch: () => void;
  onPageChange: (nextOffset: number) => void;
  onRetry: () => void;
  onRefreshGallery: (galleryId: number) => void;
  onOpenHideDialog: (gallery: AdminGallerySummary) => void;
  onUnhideGallery: (galleryId: number) => void;
}) {
  const showReset = queryInput.trim().length > 0 || hasActiveQuery;

  return (
    <section className="border-b border-border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/40 px-4 py-2.5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Layers
              className="h-4 w-4 text-muted"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <h2 className="text-sm font-medium text-foreground">图集管理</h2>
            {galleries && (
              <span className="text-xs tabular-nums text-subtle">
                共 {galleries.total.toLocaleString()} 条
              </span>
            )}
          </div>

          <div
            role="group"
            aria-label="图集状态筛选"
            className="inline-flex h-8 items-center rounded-md border border-border bg-background p-0.5"
          >
            {FILTER_OPTIONS.map((opt) => {
              const active = filter === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onFilterChange(opt.key)}
                  className={`inline-flex h-full items-center rounded-[4px] px-2.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                    active
                      ? "bg-foreground text-background"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <form
          onSubmit={onSearchSubmit}
          className="flex flex-wrap items-center gap-2"
        >
          <div className="relative min-w-[200px] flex-1 sm:w-60 sm:flex-initial">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              type="search"
              value={queryInput}
              onChange={(e) => onQueryInputChange(e.target.value)}
              placeholder="输入图集 ID、标题或模特关键词…"
              aria-label="检索图集"
              className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:border-foreground/25 focus:border-foreground/40"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-50"
          >
            搜索
          </button>

          {showReset && (
            <button
              type="button"
              onClick={onResetSearch}
              className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
            >
              清空
            </button>
          )}

          {galleries && (
            <div
              role="group"
              aria-label="图集列表分页"
              className="inline-flex h-8 divide-x divide-border overflow-hidden rounded-md border border-border bg-background"
            >
              <button
                type="button"
                disabled={loading || offset <= 0}
                onClick={() =>
                  onPageChange(Math.max(0, offset - GALLERY_PAGE_SIZE))
                }
                className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={loading || !galleries.has_next}
                onClick={() => onPageChange(galleries.next_offset)}
                className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          )}
        </form>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger sm:px-6"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !galleries ? (
        <div
          role="status"
          aria-label="正在加载图集列表"
          className="space-y-2 px-4 py-4 sm:px-6"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-9 animate-pulse rounded-md bg-surface/60"
            />
          ))}
        </div>
      ) : galleries && galleries.items.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-muted sm:px-6">
          未找到符合条件的图集
        </div>
      ) : galleries ? (
        <AdminStickyTableWrap surface="background">
          <table className="w-full min-w-[860px] table-fixed border-separate border-spacing-0 text-left text-xs [&_tbody_tr:not(:last-child)_td]:border-b [&_tbody_tr:not(:last-child)_td]:border-border/60 [&_thead_th]:border-b [&_thead_th]:border-border">
            <colgroup>
              <col className="w-[44px]" />
              <col className="w-[84px]" />
              <col />
              <col className="w-[132px]" />
              <col className="w-[92px]" />
              <col className="w-[160px]" />
              <col className="w-[76px]" />
              <col className="w-[184px]" />
            </colgroup>
            <thead>
              <tr className="admin-sticky-head-row text-[11px] font-medium text-muted">
                <th className="py-2.5 pl-4 pr-1 text-center font-medium sm:pl-6">
                  <input
                    type="checkbox"
                    ref={(el) => {
                      if (el) {
                        el.indeterminate = Boolean(someSelected && !allSelected);
                      }
                    }}
                    checked={allSelected}
                    aria-checked={
                      allSelected ? "true" : someSelected ? "mixed" : "false"
                    }
                    aria-label="全选当前页图集"
                    disabled={batchBusy || galleries.items.length === 0}
                    onChange={() => onToggleAll?.()}
                    className="h-3.5 w-3.5 align-middle accent-current disabled:opacity-40"
                  />
                </th>
                <th className="px-2.5 py-2.5 font-medium">编号</th>
                <th className="px-3 py-2.5 font-medium">标题</th>
                <th className="px-3 py-2.5 font-medium">分类</th>
                <th className="px-3 py-2.5 text-right font-medium">张数</th>
                <th className="py-2.5 pl-5 pr-3 font-medium">状态</th>
                <th className="px-3 py-2.5 text-right font-medium">赞数</th>
                <th className="admin-sticky-action-cell sticky right-0 py-2.5 pl-3 pr-4 text-left font-medium sm:pr-6">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {galleries.items.map((item) => {
                const isBusy = batchBusy || busyGalleryIds.has(item.id);
                const isHidden = item.hiddenAt !== null;
                const isSelected = selectedIds?.has(item.id) ?? false;
                return (
                  <tr
                    key={item.id}
                    data-selected={isSelected ? "true" : undefined}
                    className="admin-sticky-row"
                  >
                    <td className="py-3 pl-4 pr-1 text-center align-middle sm:pl-6">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        aria-label={`选择图集 #${item.id}`}
                        disabled={batchBusy}
                        onMouseDown={preventShiftTextSelection}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleItem?.(item.id, e.shiftKey);
                        }}
                        onChange={() => {}}
                        className="h-3.5 w-3.5 align-middle accent-current disabled:opacity-40"
                      />
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3 align-middle font-mono tabular-nums text-muted">
                      {isHidden ? (
                        `#${item.id}`
                      ) : (
                        <Link
                          href={`/gallery/${item.id}`}
                          className="text-foreground underline-offset-4 hover:underline"
                        >
                          #{item.id}
                        </Link>
                      )}
                    </td>
                    <td
                      title={item.title}
                      className="truncate px-3 py-3 align-middle font-medium text-foreground"
                    >
                      {item.title}
                    </td>
                    <td className="truncate whitespace-nowrap px-3 py-3 align-middle text-muted">
                      {item.category ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right align-middle font-mono text-[11px] tabular-nums text-muted">
                      {item.uploadedImages}/{item.imageCount}P
                    </td>
                    <td className="whitespace-nowrap py-3 pl-5 pr-3 align-middle">
                      <div className="flex items-center gap-1.5">
                        {isHidden && (
                          <AdminStatusPill tone="danger" label="已屏蔽" />
                        )}
                        <AdminStatusPill
                          tone={item.enrichedAt ? "ok" : "warning"}
                          label={item.enrichedAt ? "已富化" : "未富化"}
                        />
                      </div>
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-3 text-right align-middle font-mono tabular-nums ${
                        item.likeCount > 0
                          ? "font-medium text-foreground"
                          : "text-subtle"
                      }`}
                    >
                      {item.likeCount.toLocaleString()}
                    </td>
                    <td className="admin-sticky-action-cell sticky right-0 whitespace-nowrap py-3 pl-3 pr-4 text-left align-middle sm:pr-6">
                      <div
                        role="group"
                        aria-label={`图集 #${item.id} 操作`}
                        className="grid h-7 w-[148px] grid-cols-[1fr_72px] divide-x divide-border overflow-hidden rounded-md border border-border bg-background"
                      >
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRefreshGallery(item.id)}
                          className="inline-flex items-center justify-center gap-0.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
                        >
                          {isBusy && (
                            <Loader2
                              className="h-3 w-3 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          )}
                          <span>刷新元数据</span>
                        </button>
                        {isHidden ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onUnhideGallery(item.id)}
                            className="inline-flex items-center justify-center text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
                          >
                            恢复展示
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onOpenHideDialog(item)}
                            className="inline-flex items-center justify-center text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/15 hover:text-status-danger disabled:opacity-40"
                          >
                            屏蔽
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </AdminStickyTableWrap>
      ) : null}
    </section>
  );
}

export function AdminPopularSection({
  window,
  board,
  loading,
  error,
  busyGalleryIds,
  onWindowChange,
  onRetry,
  onOpenRemoveDialog,
  onRecalibrateLikes,
}: {
  window: AdminPopularWindow;
  board: AdminPopularResponse | null;
  loading: boolean;
  error: string | null;
  busyGalleryIds: ReadonlySet<number>;
  onWindowChange: (next: AdminPopularWindow) => void;
  onRetry: () => void;
  onOpenRemoveDialog: (item: AdminPopularItem) => void;
  onRecalibrateLikes: (galleryId: number) => void;
}) {
  return (
    <section className="border-b border-border bg-background">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/40 px-4 py-2.5 sm:px-6">
        <div className="flex items-center gap-2">
          <Flame
            className="h-4 w-4 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <h2 className="text-sm font-medium text-foreground">热门榜巡检</h2>
          {board && (
            <span className="text-xs tabular-nums text-subtle">
              共 {board.total.toLocaleString()} 套上榜
            </span>
          )}
        </div>

        <div
          role="group"
          aria-label="热门榜时间窗口"
          className="inline-flex h-8 items-center rounded-md border border-border bg-background p-0.5"
        >
          {POPULAR_WINDOW_OPTIONS.map((opt) => {
            const active = window === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => onWindowChange(opt.key)}
                className={`inline-flex h-full items-center rounded-[4px] px-2.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                  active
                    ? "bg-foreground text-background"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger sm:px-6"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !board ? (
        <div
          role="status"
          aria-label="正在加载热门榜单"
          className="space-y-2 px-4 py-4 sm:px-6"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-9 animate-pulse rounded-md bg-surface/60"
            />
          ))}
        </div>
      ) : board && board.items.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-muted sm:px-6">
          当前周期暂无上榜图集
        </div>
      ) : board ? (
        <AdminStickyTableWrap surface="background">
          <table className="w-full min-w-[840px] table-fixed border-separate border-spacing-0 text-left text-xs [&_tbody_tr:not(:last-child)_td]:border-b [&_tbody_tr:not(:last-child)_td]:border-border/60 [&_thead_th]:border-b [&_thead_th]:border-border">
            <colgroup>
              <col className="w-[76px]" />
              <col className="w-[92px]" />
              <col />
              <col className="w-[136px]" />
              <col className="w-[104px]" />
              <col className="w-[88px]" />
              <col className="w-[184px]" />
            </colgroup>
            <thead>
              <tr className="admin-sticky-head-row text-[11px] font-medium text-muted">
                <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">名次</th>
                <th className="px-3 py-2.5 font-medium">编号</th>
                <th className="px-3 py-2.5 font-medium">标题</th>
                <th className="px-3 py-2.5 font-medium">分类</th>
                <th className="px-3 py-2.5 text-right font-medium">
                  综合热度分
                </th>
                <th className="px-3 py-2.5 text-right font-medium">公开赞数</th>
                <th className="admin-sticky-action-cell sticky right-0 py-2.5 pl-3 pr-4 text-left font-medium sm:pr-6">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {board.items.map((item) => {
                const isBusy = busyGalleryIds.has(item.galleryId);
                return (
                  <tr key={item.galleryId} className="admin-sticky-row">
                    <td
                      className={`whitespace-nowrap py-3 pl-4 pr-3 align-middle font-mono tabular-nums sm:pl-6 ${
                        item.rank <= 3
                          ? "font-semibold text-foreground"
                          : "text-muted"
                      }`}
                    >
                      #{item.rank}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 align-middle font-mono tabular-nums text-muted">
                      {item.hidden ? (
                        `#${item.galleryId}`
                      ) : (
                        <Link
                          href={`/gallery/${item.galleryId}`}
                          className="text-foreground underline-offset-4 hover:underline"
                        >
                          #{item.galleryId}
                        </Link>
                      )}
                    </td>
                    <td
                      title={item.title}
                      className="px-3 py-3 align-middle font-medium text-foreground"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate">{item.title}</span>
                        {item.hidden && (
                          <AdminStatusPill tone="danger" label="已屏蔽" />
                        )}
                      </div>
                    </td>
                    <td className="truncate whitespace-nowrap px-3 py-3 align-middle text-muted">
                      {item.category ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right align-middle font-mono tabular-nums text-foreground">
                      {item.score.toLocaleString()}
                    </td>
                    <td
                      className={`whitespace-nowrap px-3 py-3 text-right align-middle font-mono tabular-nums ${
                        item.likeCount > 0
                          ? "font-medium text-foreground"
                          : "text-subtle"
                      }`}
                    >
                      {item.likeCount.toLocaleString()}
                    </td>
                    <td className="admin-sticky-action-cell sticky right-0 whitespace-nowrap py-3 pl-3 pr-4 text-left align-middle sm:pr-6">
                      <div
                        role="group"
                        aria-label={`榜单图集 #${item.galleryId} 操作`}
                        className="grid h-7 w-[148px] grid-cols-2 divide-x divide-border overflow-hidden rounded-md border border-border bg-background"
                      >
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRecalibrateLikes(item.galleryId)}
                          className="inline-flex items-center justify-center gap-0.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
                        >
                          {isBusy && (
                            <Loader2
                              className="h-3 w-3 shrink-0 animate-spin"
                              aria-hidden="true"
                            />
                          )}
                          <span>校准赞数</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenRemoveDialog(item)}
                          className="inline-flex items-center justify-center text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/15 hover:text-status-danger disabled:opacity-40"
                        >
                          移出榜单
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </AdminStickyTableWrap>
      ) : null}
    </section>
  );
}

export default function AdminCatalogTab({
  refreshSignal = 0,
  initialFilter,
  onFilterChange,
}: AdminCatalogTabProps) {
  const [viewMode, setViewMode] = useState<AdminCatalogViewMode>("all");

  const [filter, setFilter] = useState<AdminGalleryFilter>(
    initialFilter ?? "all"
  );
  const [queryInput, setQueryInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [galleries, setGalleries] = useState<AdminGalleriesResponse | null>(
    null
  );
  const [galleriesLoading, setGalleriesLoading] = useState(false);
  const [galleriesError, setGalleriesError] = useState<string | null>(null);
  const [busyCatalogIds, setBusyCatalogIds] = useState<Set<number>>(
    () => new Set()
  );
  const galleriesAbortRef = useRef<AbortController | null>(null);

  const [hideTarget, setHideTarget] = useState<AdminGallerySummary | null>(
    null
  );
  const [hideReason, setHideReason] = useState("");
  const [hideSubmitting, setHideSubmitting] = useState(false);
  const [hideError, setHideError] = useState<string | null>(null);

  const [batchHideOpen, setBatchHideOpen] = useState(false);
  const [batchHideReason, setBatchHideReason] = useState("");
  const [batchHideError, setBatchHideError] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState<string | null>(
    null
  );

  const [popularWindow, setPopularWindow] = useState<AdminPopularWindow>("day");
  const [popularBoard, setPopularBoard] = useState<AdminPopularResponse | null>(
    null
  );
  const [popularLoading, setPopularLoading] = useState(false);
  const [popularError, setPopularError] = useState<string | null>(null);
  const [busyPopularIds, setBusyPopularIds] = useState<Set<number>>(
    () => new Set()
  );
  const popularAbortRef = useRef<AbortController | null>(null);

  const [removeTarget, setRemoveTarget] = useState<AdminPopularItem | null>(
    null
  );
  const [removeSubmitting, setRemoveSubmitting] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const loadGalleries = useCallback(
    async (
      nextFilter: AdminGalleryFilter,
      nextQuery: string,
      nextOffset: number
    ) => {
      galleriesAbortRef.current?.abort();
      const controller = new AbortController();
      galleriesAbortRef.current = controller;

      setGalleriesLoading(true);
      setGalleriesError(null);

      const sp = new URLSearchParams({
        filter: nextFilter,
        limit: String(GALLERY_PAGE_SIZE),
        offset: String(nextOffset),
      });
      if (nextQuery) sp.set("q", nextQuery);

      const res = await requestAdminJson<AdminGalleriesResponse>(
        `/api/admin/galleries?${sp.toString()}`,
        { method: "GET", signal: controller.signal, fallbackError: "操作失败" }
      );
      if (controller.signal.aborted) return;

      setGalleriesLoading(false);
      if (!res.ok) {
        if (res.error) setGalleriesError(res.error);
        return;
      }
      setGalleries(res.data);
      setOffset(nextOffset);
    },
    []
  );

  const loadPopular = useCallback(async (nextWindow: AdminPopularWindow) => {
    popularAbortRef.current?.abort();
    const controller = new AbortController();
    popularAbortRef.current = controller;

    setPopularLoading(true);
    setPopularError(null);

    const res = await requestAdminJson<AdminPopularResponse>(
      `/api/admin/popular?window=${nextWindow}&limit=${POPULAR_LIMIT}`,
      { method: "GET", signal: controller.signal, fallbackError: "操作失败" }
    );
    if (controller.signal.aborted) return;

    setPopularLoading(false);
    if (!res.ok) {
      if (res.error) setPopularError(res.error);
      return;
    }
    setPopularBoard(res.data);
  }, []);

  useEffect(() => {
    if (initialFilter === undefined) return;
    setFilter((prev) => {
      if (prev === initialFilter) return prev;
      setOffset(0);
      return initialFilter;
    });
  }, [initialFilter]);

  useEffect(() => {
    void loadGalleries(filter, submittedQuery, offset);
  }, [filter, loadGalleries, offset, refreshSignal, submittedQuery]);

  useEffect(() => {
    void loadPopular(popularWindow);
  }, [loadPopular, popularWindow, refreshSignal]);

  useEffect(() => {
    return () => {
      galleriesAbortRef.current?.abort();
      popularAbortRef.current?.abort();
    };
  }, []);

  const setCatalogBusy = (id: number, busy: boolean) => {
    setBusyCatalogIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const setPopularBusy = (id: number, busy: boolean) => {
    setBusyPopularIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleRefreshGallery = useCallback(async (galleryId: number) => {
    setCatalogBusy(galleryId, true);

    const res = await requestAdminJson<{
      ok: boolean;
      gallery: AdminGallerySummary;
    }>(`/api/admin/galleries/${galleryId}/refresh`, {
      method: "POST",
      fallbackError: "操作失败",
    });

    setCatalogBusy(galleryId, false);
    if (!res.ok) {
      if (res.error) toast.error(res.error);
      return;
    }

    const updated = res.data.gallery;
    setGalleries((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === galleryId ? updated : item
            ),
          }
        : prev
    );
    setPopularBoard((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.galleryId === galleryId
                ? {
                    ...item,
                    title: updated.title,
                    category: updated.category,
                    imageCount: updated.imageCount,
                    coverId: updated.coverImageId,
                  }
                : item
            ),
          }
        : prev
    );
    toast.success(`已刷新图集 #${galleryId} 元数据`);
  }, []);

  const handleConfirmHide = useCallback(async () => {
    if (!hideTarget || hideSubmitting) return;
    setHideSubmitting(true);
    setHideError(null);

    const trimmedReason = hideReason.trim();
    const res = await requestAdminJson<{ ok: boolean; hidden: boolean }>(
      `/api/admin/galleries/${hideTarget.id}/hide`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(trimmedReason ? { reason: trimmedReason } : {}),
        fallbackError: "操作失败",
      }
    );

    setHideSubmitting(false);
    if (!res.ok) {
      setHideError(res.error || "屏蔽操作失败");
      return;
    }

    const targetId = hideTarget.id;
    setHideTarget(null);
    setHideReason("");
    toast.success(`已屏蔽图集 #${targetId}`);

    if (filter === "unenriched") {
      void loadGalleries(filter, submittedQuery, offset);
    } else {
      const nowIso = new Date().toISOString();
      setGalleries((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) =>
                item.id === targetId ? { ...item, hiddenAt: nowIso } : item
              ),
            }
          : prev
      );
    }
    void loadPopular(popularWindow);
  }, [
    filter,
    hideReason,
    hideSubmitting,
    hideTarget,
    loadGalleries,
    loadPopular,
    offset,
    popularWindow,
    submittedQuery,
  ]);

  const handleUnhideGallery = useCallback(
    async (galleryId: number) => {
      setCatalogBusy(galleryId, true);

      const res = await requestAdminJson<{ ok: boolean; hidden: boolean }>(
        `/api/admin/galleries/${galleryId}/hide`,
        { method: "DELETE", fallbackError: "操作失败" }
      );

      setCatalogBusy(galleryId, false);
      if (!res.ok) {
        if (res.error) toast.error(res.error);
        return;
      }

      toast.success(`已恢复图集 #${galleryId} 展示`);
      if (filter === "hidden") {
        void loadGalleries(filter, submittedQuery, offset);
      } else {
        setGalleries((prev) =>
          prev
            ? {
                ...prev,
                items: prev.items.map((item) =>
                  item.id === galleryId ? { ...item, hiddenAt: null } : item
                ),
              }
            : prev
        );
      }
      setPopularBoard((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) =>
                item.galleryId === galleryId ? { ...item, hidden: false } : item
              ),
            }
          : prev
      );
    },
    [filter, loadGalleries, offset, submittedQuery]
  );

  const handleConfirmRemovePopular = useCallback(
    async (targetWindow: AdminPopularRemoveWindow) => {
      if (!removeTarget || removeSubmitting) return;
      setRemoveSubmitting(true);
      setRemoveError(null);

      const targetId = removeTarget.galleryId;
      const res = await requestAdminJson<{ ok: boolean }>(
        `/api/admin/popular/${targetId}?window=${targetWindow}`,
        { method: "DELETE", fallbackError: "操作失败" }
      );

      setRemoveSubmitting(false);
      if (!res.ok) {
        setRemoveError(res.error || "移出榜单失败");
        return;
      }

      setRemoveTarget(null);
      toast.success(
        targetWindow === "all_windows"
          ? `已将图集 #${targetId} 移出全部四个榜单`
          : `已将图集 #${targetId} 移出${POPULAR_WINDOW_LABELS[popularWindow]}`
      );
      setPopularBoard((prev) => {
        if (!prev) return prev;
        const remaining = prev.items
          .filter((item) => item.galleryId !== targetId)
          .map((item, idx) => ({ ...item, rank: idx + 1 }));
        return {
          ...prev,
          total: Math.max(0, prev.total - 1),
          items: remaining,
        };
      });
    },
    [popularWindow, removeSubmitting, removeTarget]
  );

  const handleRecalibrateLikes = useCallback(async (galleryId: number) => {
    setPopularBusy(galleryId, true);

    const res = await requestAdminJson<{
      galleryId: number;
      likeCount: number;
    }>(`/api/admin/popular/${galleryId}/recalibrate-likes`, {
      method: "POST",
      fallbackError: "操作失败",
    });

    setPopularBusy(galleryId, false);
    if (!res.ok) {
      if (res.error) toast.error(res.error);
      return;
    }

    const nextCount = res.data.likeCount;
    setPopularBoard((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.galleryId === galleryId
                ? { ...item, likeCount: nextCount }
                : item
            ),
          }
        : prev
    );
    setGalleries((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === galleryId ? { ...item, likeCount: nextCount } : item
            ),
          }
        : prev
    );
    toast.success(
      `图集 #${galleryId} 点赞数已校准为 ${nextCount.toLocaleString()}`
    );
  }, []);

  const galleryItems = useMemo(() => galleries?.items ?? [], [galleries]);
  const orderedGalleryIds = useMemo(
    () => galleryItems.map((item) => item.id),
    [galleryItems]
  );
  const catalogSelection = useShiftRangeSelection<number>({
    orderedIds: orderedGalleryIds,
    resetKey: `${filter}:${submittedQuery}:${offset}`,
  });

  const selectedGalleries = useMemo(
    () => galleryItems.filter((item) => catalogSelection.selectedIds.has(item.id)),
    [catalogSelection.selectedIds, galleryItems]
  );
  const visibleSelectedGalleries = useMemo(
    () => selectedGalleries.filter((item) => item.hiddenAt === null),
    [selectedGalleries]
  );
  const hiddenSelectedGalleries = useMemo(
    () => selectedGalleries.filter((item) => item.hiddenAt !== null),
    [selectedGalleries]
  );

  const emitBatchToast = useCallback(
    (actionLabel: string, counts: { succeeded: number; failed: number; skipped?: number }) => {
      const summary = formatBatchSummary(actionLabel, counts);
      if (summary.tone === "success") {
        toast.success(summary.message);
      } else if (summary.tone === "warning") {
        toast.warning(summary.message);
      } else {
        toast.error(summary.message);
      }
    },
    []
  );

  const handleConfirmBatchHide = useCallback(async () => {
    if (batchBusy || visibleSelectedGalleries.length === 0) return;
    setBatchBusy(true);
    setBatchHideError(null);
    setBatchProgressText(`处理中 0 / ${visibleSelectedGalleries.length}`);

    const trimmedReason = batchHideReason.trim();
    const skippedCount = hiddenSelectedGalleries.length;
    try {
      const result = await runAdminBatch(
        visibleSelectedGalleries,
        async (item) => {
          const res = await requestAdminJson<{ ok: boolean; hidden: boolean }>(
            `/api/admin/galleries/${item.id}/hide`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(
                trimmedReason ? { reason: trimmedReason } : {}
              ),
              fallbackError: "屏蔽失败",
            }
          );
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        },
        {
          onProgress: (done, total) => {
            setBatchProgressText(`处理中 ${done} / ${total}`);
          },
        }
      );

      setBatchHideOpen(false);
      setBatchHideReason("");
      catalogSelection.clear();
      emitBatchToast("屏蔽图集", {
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: skippedCount,
      });
      await Promise.all([
        loadGalleries(filter, submittedQuery, offset),
        loadPopular(popularWindow),
      ]);
    } finally {
      setBatchBusy(false);
      setBatchProgressText(null);
    }
  }, [
    batchBusy,
    batchHideReason,
    catalogSelection,
    emitBatchToast,
    filter,
    hiddenSelectedGalleries.length,
    loadGalleries,
    loadPopular,
    offset,
    popularWindow,
    submittedQuery,
    visibleSelectedGalleries,
  ]);

  const handleBatchUnhide = useCallback(async () => {
    if (batchBusy || hiddenSelectedGalleries.length === 0) return;
    setBatchBusy(true);
    setBatchProgressText(`处理中 0 / ${hiddenSelectedGalleries.length}`);

    const skippedCount = visibleSelectedGalleries.length;
    try {
      const result = await runAdminBatch(
        hiddenSelectedGalleries,
        async (item) => {
          const res = await requestAdminJson<{ ok: boolean; hidden: boolean }>(
            `/api/admin/galleries/${item.id}/hide`,
            { method: "DELETE", fallbackError: "恢复失败" }
          );
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        },
        {
          onProgress: (done, total) => {
            setBatchProgressText(`处理中 ${done} / ${total}`);
          },
        }
      );

      catalogSelection.clear();
      emitBatchToast("恢复展示", {
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: skippedCount,
      });
      await Promise.all([
        loadGalleries(filter, submittedQuery, offset),
        loadPopular(popularWindow),
      ]);
    } finally {
      setBatchBusy(false);
      setBatchProgressText(null);
    }
  }, [
    batchBusy,
    catalogSelection,
    emitBatchToast,
    filter,
    hiddenSelectedGalleries,
    loadGalleries,
    loadPopular,
    offset,
    popularWindow,
    submittedQuery,
    visibleSelectedGalleries.length,
  ]);

  const handleBatchRefresh = useCallback(async () => {
    if (batchBusy || selectedGalleries.length === 0) return;
    setBatchBusy(true);
    setBatchProgressText(`处理中 0 / ${selectedGalleries.length}`);

    try {
      const result = await runAdminBatch(
        selectedGalleries,
        async (item) => {
          const res = await requestAdminJson<{
            ok: boolean;
            gallery: AdminGallerySummary;
          }>(`/api/admin/galleries/${item.id}/refresh`, {
            method: "POST",
            fallbackError: "刷新失败",
          });
          if (!res.ok) return { ok: false, error: res.error };
          const updated = res.data.gallery;
          setGalleries((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((row) =>
                    row.id === item.id ? updated : row
                  ),
                }
              : prev
          );
          setPopularBoard((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((row) =>
                    row.galleryId === item.id
                      ? {
                          ...row,
                          title: updated.title,
                          category: updated.category,
                          imageCount: updated.imageCount,
                          coverId: updated.coverImageId,
                        }
                      : row
                  ),
                }
              : prev
          );
          return { ok: true };
        },
        {
          onProgress: (done, total) => {
            setBatchProgressText(`处理中 ${done} / ${total}`);
          },
        }
      );

      catalogSelection.clear();
      emitBatchToast("刷新元数据", {
        succeeded: result.succeeded,
        failed: result.failed,
      });
    } finally {
      setBatchBusy(false);
      setBatchProgressText(null);
    }
  }, [batchBusy, catalogSelection, emitBatchToast, selectedGalleries]);

  const { showCatalog, showPopular } = getCatalogViewPanels(viewMode);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border bg-surface/25 px-4 py-2 sm:px-6">
        <div
          role="group"
          aria-label="内容与榜单视图切换"
          className="inline-flex h-8 items-center rounded-md border border-border bg-background p-0.5"
        >
          {VIEW_MODE_OPTIONS.map((opt) => {
            const active = viewMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => setViewMode(opt.key)}
                className={`inline-flex h-full items-center rounded-[4px] px-2.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                  active
                    ? "bg-foreground text-background"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <span className="text-xs text-subtle">
          支持联动巡检，或切换至单表独立聚焦
        </span>
      </div>

      {showCatalog && (
        <AdminCatalogSection
          galleries={galleries}
          filter={filter}
          queryInput={queryInput}
          hasActiveQuery={submittedQuery.length > 0}
          offset={offset}
          loading={galleriesLoading}
          error={galleriesError}
          busyGalleryIds={busyCatalogIds}
          selectedIds={catalogSelection.selectedIds}
          allSelected={catalogSelection.allSelected}
          someSelected={catalogSelection.someSelected}
          batchBusy={batchBusy}
          onToggleItem={catalogSelection.toggleItem}
          onToggleAll={catalogSelection.toggleAll}
          onFilterChange={(next) => {
            setFilter(next);
            setOffset(0);
            onFilterChange?.(next);
          }}
          onQueryInputChange={setQueryInput}
          onSearchSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setSubmittedQuery(queryInput.trim());
          }}
          onResetSearch={() => {
            setQueryInput("");
            setOffset(0);
            setSubmittedQuery("");
          }}
          onPageChange={(nextOffset) => setOffset(nextOffset)}
          onRetry={() => void loadGalleries(filter, submittedQuery, offset)}
          onRefreshGallery={(id) => void handleRefreshGallery(id)}
          onOpenHideDialog={(item) => {
            setHideError(null);
            setHideReason("");
            setHideTarget(item);
          }}
          onUnhideGallery={(id) => void handleUnhideGallery(id)}
        />
      )}

      {viewMode === "all" && (
        <div
          aria-hidden="true"
          className="h-2.5 border-b border-border bg-surface/20"
        />
      )}

      {showPopular && (
        <AdminPopularSection
          window={popularWindow}
          board={popularBoard}
          loading={popularLoading}
          error={popularError}
          busyGalleryIds={busyPopularIds}
          onWindowChange={(next) => setPopularWindow(next)}
          onRetry={() => void loadPopular(popularWindow)}
          onOpenRemoveDialog={(item) => {
            setRemoveError(null);
            setRemoveTarget(item);
          }}
          onRecalibrateLikes={(id) => void handleRecalibrateLikes(id)}
        />
      )}

      {showCatalog && (
        <AdminBatchActionBar
          selectedCount={catalogSelection.selectedCount}
          totalCount={catalogSelection.totalSelectable}
          busy={batchBusy}
          progressText={batchProgressText}
          onClear={catalogSelection.clear}
        >
          <button
            type="button"
            disabled={batchBusy || selectedGalleries.length === 0}
            onClick={() => void handleBatchRefresh()}
            className="inline-flex h-7 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
          >
            批量刷新元数据
          </button>
          <button
            type="button"
            disabled={batchBusy || hiddenSelectedGalleries.length === 0}
            onClick={() => void handleBatchUnhide()}
            className="inline-flex h-7 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
          >
            批量恢复
          </button>
          <button
            type="button"
            disabled={batchBusy || visibleSelectedGalleries.length === 0}
            onClick={() => {
              setBatchHideError(null);
              setBatchHideReason("");
              setBatchHideOpen(true);
            }}
            className="inline-flex h-7 items-center justify-center rounded-md border border-status-danger/30 bg-status-danger/15 px-2.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-40"
          >
            批量屏蔽
          </button>
        </AdminBatchActionBar>
      )}

      <AdminBatchHideGalleriesDialog
        open={batchHideOpen}
        eligibleCount={visibleSelectedGalleries.length}
        skippedCount={hiddenSelectedGalleries.length}
        reason={batchHideReason}
        submitting={batchBusy}
        error={batchHideError}
        onReasonChange={setBatchHideReason}
        onOpenChange={(open) => {
          if (!open && !batchBusy) {
            setBatchHideOpen(false);
            setBatchHideError(null);
          }
        }}
        onConfirm={() => void handleConfirmBatchHide()}
      />

      <AdminHideGalleryDialog
        target={hideTarget}
        reason={hideReason}
        submitting={hideSubmitting}
        error={hideError}
        onReasonChange={setHideReason}
        onOpenChange={(open) => {
          if (!open && !hideSubmitting) {
            setHideTarget(null);
            setHideError(null);
          }
        }}
        onConfirm={() => void handleConfirmHide()}
      />

      <AdminRemovePopularDialog
        target={removeTarget}
        activeWindow={popularWindow}
        submitting={removeSubmitting}
        error={removeError}
        onOpenChange={(open) => {
          if (!open && !removeSubmitting) {
            setRemoveTarget(null);
            setRemoveError(null);
          }
        }}
        onConfirm={(targetWindow) =>
          void handleConfirmRemovePopular(targetWindow)
        }
      />
    </div>
  );
}
