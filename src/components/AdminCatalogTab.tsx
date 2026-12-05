"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  Heart,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  AdminGalleriesResponse,
  AdminGalleryFilter,
  AdminGallerySummary,
  AdminPopularItem,
  AdminPopularRemoveWindow,
  AdminPopularResponse,
  AdminPopularWindow,
} from "@/lib/account-types";
import { requestAdminJson } from "@/lib/admin-client";
import AdminStatusPill from "./AdminStatusPill";

const GALLERY_PAGE_SIZE = 24;
const POPULAR_LIMIT = 50;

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
    <Dialog.Root open={target !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                {target ? `屏蔽图集 #${target.id}` : "屏蔽图集"}
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                屏蔽后将立即从首页、搜索、热门榜单、个人列表及详情页隐藏，且后续同步会自动保留屏蔽状态。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭弹窗"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          {target && (
            <p className="mt-3 truncate rounded-lg bg-surface px-3 py-2 text-xs text-foreground">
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
              className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover focus:border-foreground/40"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
            >
              {error}
            </div>
          )}

          <div className="mt-5 flex items-center justify-end gap-2">
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={submitting}
                className="rounded-full bg-surface px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
              >
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              disabled={submitting}
              onClick={onConfirm}
              className="inline-flex items-center gap-1.5 rounded-full bg-status-danger/15 px-4 py-2 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
            >
              {submitting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>确认屏蔽</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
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
    <Dialog.Root open={target !== null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                {target ? `移出热门榜单 #${target.galleryId}` : "移出热门榜单"}
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                选择仅将此图集移出当前「{currentLabel}」，或一次性从全部四个时间窗口榜单中移除（不影响图集本身展示）。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭弹窗"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          {target && (
            <p className="mt-3 truncate rounded-lg bg-surface px-3 py-2 text-xs text-foreground">
              {target.title}
            </p>
          )}

          {error && (
            <div
              role="alert"
              className="mt-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
            >
              {error}
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
            <Dialog.Close asChild>
              <button
                type="button"
                disabled={submitting}
                className="rounded-full bg-surface px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
              >
                取消
              </button>
            </Dialog.Close>
            <button
              type="button"
              disabled={submitting}
              onClick={() => onConfirm(activeWindow)}
              className="inline-flex items-center gap-1.5 rounded-full bg-surface px-4 py-2 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-60"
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
              className="inline-flex items-center gap-1.5 rounded-full bg-status-danger/15 px-4 py-2 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
            >
              {submitting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>移出全部四个榜单</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AdminCatalogSection({
  galleries,
  filter,
  queryInput,
  offset,
  loading,
  error,
  notice,
  busyGalleryIds,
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
  offset: number;
  loading: boolean;
  error: string | null;
  notice: string | null;
  busyGalleryIds: ReadonlySet<number>;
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
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="flex items-center gap-2">
          <EyeOff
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

        <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-border bg-background/60 p-0.5">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => onFilterChange(opt.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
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
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/30 px-4 py-2.5"
      >
        <div className="relative min-w-[220px] flex-1 sm:max-w-md">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <input
            type="search"
            value={queryInput}
            onChange={(e) => onQueryInputChange(e.target.value)}
            placeholder="输入图集 ID、标题或模特关键词…"
            aria-label="检索图集"
            className="h-9 w-full rounded-full border border-border bg-surface pl-9 pr-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:border-foreground/40 focus:bg-surface-hover"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={loading}
            className="h-8 rounded-full border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-60"
          >
            搜索
          </button>
          {queryInput.trim().length > 0 && (
            <button
              type="button"
              onClick={onResetSearch}
              className="h-8 rounded-full border border-border bg-surface px-3 text-xs text-muted transition-colors hover:bg-surface-hover hover:text-foreground"
            >
              清空
            </button>
          )}
          {galleries && (
            <>
              <button
                type="button"
                disabled={loading || offset <= 0}
                onClick={() =>
                  onPageChange(Math.max(0, offset - GALLERY_PAGE_SIZE))
                }
                className="h-8 rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-45"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={loading || !galleries.has_next}
                onClick={() => onPageChange(galleries.next_offset)}
                className="h-8 rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-45"
              >
                下一页
              </button>
            </>
          )}
        </div>
      </form>

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border bg-background/40 px-4 py-2.5 text-xs text-foreground"
        >
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0 text-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-3 text-xs text-status-danger"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !galleries ? (
        <div
          role="status"
          aria-label="正在加载图集列表"
          className="space-y-2 p-4"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-10 animate-pulse rounded-lg bg-background/60"
            />
          ))}
        </div>
      ) : galleries && galleries.items.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-muted">
          未找到符合条件的图集
        </div>
      ) : galleries ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-background/40 text-[11px] text-muted">
                <th className="px-4 py-2.5 font-medium">编号</th>
                <th className="px-4 py-2.5 font-medium">标题</th>
                <th className="px-4 py-2.5 font-medium">分类</th>
                <th className="w-24 px-3 py-2.5 text-center font-medium">张数</th>
                <th className="px-4 py-2.5 font-medium">状态</th>
                <th className="w-20 px-3 py-2.5 text-center font-medium">赞数</th>
                <th className="w-px whitespace-nowrap px-4 py-2.5 text-left font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {galleries.items.map((item) => {
                const isBusy = busyGalleryIds.has(item.id);
                const isHidden = item.hiddenAt !== null;
                return (
                  <tr
                    key={item.id}
                    className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/50"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 align-middle font-mono tabular-nums text-muted">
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
                    <td className="max-w-xs truncate px-4 py-2.5 align-middle font-medium text-foreground">
                      {item.title}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 align-middle text-muted">
                      {item.category ?? "—"}
                    </td>
                    <td className="w-24 whitespace-nowrap px-3 py-2.5 text-center align-middle font-mono text-[11px] tabular-nums text-muted">
                      {item.uploadedImages}/{item.imageCount}P
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 align-middle">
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
                    <td className="w-20 whitespace-nowrap px-3 py-2.5 text-center align-middle tabular-nums text-foreground">
                      {item.likeCount.toLocaleString()}
                    </td>
                    <td className="w-px whitespace-nowrap px-4 py-2.5 text-left align-middle">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRefreshGallery(item.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background/60 px-2.5 text-xs font-medium leading-none text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3 w-3 text-muted ${
                              isBusy ? "animate-spin" : ""
                            }`}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="translate-y-px">刷新元数据</span>
                        </button>
                        {isHidden ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onUnhideGallery(item.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-full border border-foreground/20 bg-foreground/10 px-2.5 text-xs font-medium leading-none text-foreground transition-colors hover:bg-foreground/20 disabled:opacity-50"
                          >
                            <Eye
                              className="h-3 w-3"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span className="translate-y-px">恢复展示</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => onOpenHideDialog(item)}
                            className="inline-flex h-7 items-center gap-1 rounded-full border border-status-danger/25 bg-status-danger/10 px-2.5 text-xs font-medium leading-none text-status-danger transition-colors hover:bg-status-danger/20 disabled:opacity-50"
                          >
                            <EyeOff
                              className="h-3 w-3"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span className="translate-y-px">屏蔽</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export function AdminPopularSection({
  window,
  board,
  loading,
  error,
  notice,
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
  notice: string | null;
  busyGalleryIds: ReadonlySet<number>;
  onWindowChange: (next: AdminPopularWindow) => void;
  onRetry: () => void;
  onOpenRemoveDialog: (item: AdminPopularItem) => void;
  onRecalibrateLikes: (galleryId: number) => void;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5">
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

        <div className="inline-flex flex-wrap items-center gap-0.5 rounded-full border border-border bg-background/60 p-0.5">
          {POPULAR_WINDOW_OPTIONS.map((opt) => {
            const active = window === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => onWindowChange(opt.key)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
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

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-border bg-background/40 px-4 py-2.5 text-xs text-foreground"
        >
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0 text-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-3 text-xs text-status-danger"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !board ? (
        <div
          role="status"
          aria-label="正在加载热门榜单"
          className="space-y-2 p-4"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-10 animate-pulse rounded-lg bg-background/60"
            />
          ))}
        </div>
      ) : board && board.items.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-muted">
          当前周期暂无上榜图集
        </div>
      ) : board ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-background/40 text-[11px] text-muted">
                <th className="w-16 px-3 py-2.5 text-center font-medium">名次</th>
                <th className="px-4 py-2.5 font-medium">编号</th>
                <th className="px-4 py-2.5 font-medium">标题</th>
                <th className="px-4 py-2.5 font-medium">分类</th>
                <th className="w-28 px-3 py-2.5 text-center font-medium">综合热度分</th>
                <th className="w-24 px-3 py-2.5 text-center font-medium">公开赞数</th>
                <th className="w-px whitespace-nowrap px-4 py-2.5 text-left font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {board.items.map((item) => {
                const isBusy = busyGalleryIds.has(item.galleryId);
                return (
                  <tr
                    key={item.galleryId}
                    className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/50"
                  >
                    <td
                      className={`w-16 whitespace-nowrap px-3 py-2.5 text-center align-middle font-mono tabular-nums ${
                        item.rank <= 3
                          ? "font-semibold text-foreground"
                          : "text-muted"
                      }`}
                    >
                      #{item.rank}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 align-middle font-mono tabular-nums text-muted">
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
                    <td className="max-w-xs px-4 py-2.5 align-middle font-medium text-foreground">
                      <div className="flex items-center gap-2">
                        <span className="truncate">{item.title}</span>
                        {item.hidden && (
                          <AdminStatusPill tone="danger" label="已屏蔽" />
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 align-middle text-muted">
                      {item.category ?? "—"}
                    </td>
                    <td className="w-28 whitespace-nowrap px-3 py-2.5 text-center align-middle font-mono tabular-nums text-foreground">
                      {item.score.toLocaleString()}
                    </td>
                    <td className="w-24 whitespace-nowrap px-3 py-2.5 text-center align-middle tabular-nums text-foreground">
                      {item.likeCount.toLocaleString()}
                    </td>
                    <td className="w-px whitespace-nowrap px-4 py-2.5 text-left align-middle">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onRecalibrateLikes(item.galleryId)}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-background/60 px-2.5 text-xs font-medium leading-none text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
                        >
                          <Heart
                            className="h-3 w-3 text-muted"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="translate-y-px">校准赞数</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => onOpenRemoveDialog(item)}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-status-danger/25 bg-status-danger/10 px-2.5 text-xs font-medium leading-none text-status-danger transition-colors hover:bg-status-danger/20 disabled:opacity-50"
                        >
                          <Trash2
                            className="h-3 w-3"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="translate-y-px">移出榜单</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export default function AdminCatalogTab({
  refreshSignal = 0,
}: {
  refreshSignal?: number;
}) {
  // Catalog search & moderation state
  const [filter, setFilter] = useState<AdminGalleryFilter>("all");
  const [queryInput, setQueryInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [galleries, setGalleries] = useState<AdminGalleriesResponse | null>(
    null
  );
  const [galleriesLoading, setGalleriesLoading] = useState(false);
  const [galleriesError, setGalleriesError] = useState<string | null>(null);
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [busyCatalogIds, setBusyCatalogIds] = useState<Set<number>>(
    () => new Set()
  );
  const galleriesAbortRef = useRef<AbortController | null>(null);

  // Hide dialog state
  const [hideTarget, setHideTarget] = useState<AdminGallerySummary | null>(
    null
  );
  const [hideReason, setHideReason] = useState("");
  const [hideSubmitting, setHideSubmitting] = useState(false);
  const [hideError, setHideError] = useState<string | null>(null);

  // Popular board patrol state
  const [popularWindow, setPopularWindow] = useState<AdminPopularWindow>("day");
  const [popularBoard, setPopularBoard] = useState<AdminPopularResponse | null>(
    null
  );
  const [popularLoading, setPopularLoading] = useState(false);
  const [popularError, setPopularError] = useState<string | null>(null);
  const [popularNotice, setPopularNotice] = useState<string | null>(null);
  const [busyPopularIds, setBusyPopularIds] = useState<Set<number>>(
    () => new Set()
  );
  const popularAbortRef = useRef<AbortController | null>(null);

  // Remove popular dialog state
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
    void loadGalleries(filter, submittedQuery, offset);
  }, [filter, loadGalleries, offset, submittedQuery]);

  useEffect(() => {
    void loadPopular(popularWindow);
  }, [loadPopular, popularWindow]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void loadGalleries(filter, submittedQuery, offset);
      void loadPopular(popularWindow);
    }
  }, [
    filter,
    loadGalleries,
    loadPopular,
    offset,
    popularWindow,
    refreshSignal,
    submittedQuery,
  ]);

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
    setGalleriesError(null);
    setCatalogNotice(null);

    const res = await requestAdminJson<{
      ok: boolean;
      gallery: AdminGallerySummary;
    }>(`/api/admin/galleries/${galleryId}/refresh`, {
      method: "POST",
      fallbackError: "操作失败",
    });

    setCatalogBusy(galleryId, false);
    if (!res.ok) {
      if (res.error) setGalleriesError(res.error);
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
    setCatalogNotice(`已刷新图集 #${galleryId} 元数据`);
  }, []);

  const handleConfirmHide = useCallback(async () => {
    if (!hideTarget || hideSubmitting) return;
    setHideSubmitting(true);
    setHideError(null);
    setCatalogNotice(null);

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
    setCatalogNotice(`已屏蔽图集 #${targetId}`);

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
      setGalleriesError(null);
      setCatalogNotice(null);

      const res = await requestAdminJson<{ ok: boolean; hidden: boolean }>(
        `/api/admin/galleries/${galleryId}/hide`,
        { method: "DELETE", fallbackError: "操作失败" }
      );

      setCatalogBusy(galleryId, false);
      if (!res.ok) {
        if (res.error) setGalleriesError(res.error);
        return;
      }

      setCatalogNotice(`已恢复图集 #${galleryId} 展示`);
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
      setPopularNotice(null);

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
      setPopularNotice(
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
    setPopularError(null);
    setPopularNotice(null);

    const res = await requestAdminJson<{
      galleryId: number;
      likeCount: number;
    }>(`/api/admin/popular/${galleryId}/recalibrate-likes`, {
      method: "POST",
      fallbackError: "操作失败",
    });

    setPopularBusy(galleryId, false);
    if (!res.ok) {
      if (res.error) setPopularError(res.error);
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
    setPopularNotice(
      `图集 #${galleryId} 点赞数已校准为 ${nextCount.toLocaleString()}`
    );
  }, []);

  return (
    <div className="space-y-8">
      <AdminCatalogSection
        galleries={galleries}
        filter={filter}
        queryInput={queryInput}
        offset={offset}
        loading={galleriesLoading}
        error={galleriesError}
        notice={catalogNotice}
        busyGalleryIds={busyCatalogIds}
        onFilterChange={(next) => {
          setFilter(next);
          setOffset(0);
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

      <div className="border-t border-border/70 pt-6">
        <AdminPopularSection
          window={popularWindow}
          board={popularBoard}
          loading={popularLoading}
          error={popularError}
          notice={popularNotice}
          busyGalleryIds={busyPopularIds}
          onWindowChange={(next) => setPopularWindow(next)}
          onRetry={() => void loadPopular(popularWindow)}
          onOpenRemoveDialog={(item) => {
            setRemoveError(null);
            setRemoveTarget(item);
          }}
          onRecalibrateLikes={(id) => void handleRecalibrateLikes(id)}
        />
      </div>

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
