"use client";

import * as Tabs from "@radix-ui/react-tabs";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Database,
  FileText,
  Layers,
  Loader2,
  Mail,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Server,
  Sun,
  UserCheck,
  Users,
} from "lucide-react";
import Link from "next/link";
import {
  type ComponentType,
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  ADMIN_TABS,
  type AdminAuditLogsResponse,
  type AdminGalleryFilter,
  type AdminOverviewResponse,
  type AdminTab,
  type AdminUserFilter,
  type AuthUser,
  normalizeAdminGalleryFilter,
  normalizeAdminTab,
  normalizeAdminUserFilter,
  validatePassword,
} from "@/lib/account-types";
import {
  formatUtc8DateTime,
  requestAdminJson,
  resolveAdminReturnPath,
} from "@/lib/admin-client";
import {
  isSidebarToggleShortcut,
  readAdminSidebarCollapsed,
  writeAdminSidebarCollapsed,
} from "@/lib/admin-sidebar";
import { changeMePassword } from "@/lib/me-client";
import AdminCatalogTab from "./AdminCatalogTab";
import AdminMembersTab from "./AdminMembersTab";
import {
  AdminActivityTrendChart,
  AdminCatalogCoverageCard,
  AdminCategoryBreakdownChart,
  AdminMemberHealthCard,
} from "./AdminOverviewCharts";
import AdminStatusPill from "./AdminStatusPill";
import ModalDialog, { ModalDialogClose } from "./ModalDialog";
import { useAuth } from "./AuthProvider";
import PasswordInput from "./PasswordInput";
import { useTheme } from "./ThemeProvider";

export interface AdminConsoleProps {
  initialUser: AuthUser;
  initialTab?: AdminTab;
  initialUserFilter?: AdminUserFilter;
  initialGalleryFilter?: AdminGalleryFilter;
}

export type AdminDrillDownTarget =
  | { tab: "members"; filter: AdminUserFilter }
  | { tab: "catalog"; filter: AdminGalleryFilter };

/**
 * Build a clean `/admin` URL for a given tab and optional non-default list filter.
 */
export function buildAdminTabUrl(
  tab: AdminTab,
  filter?: AdminUserFilter | AdminGalleryFilter
): string {
  if (tab === "overview") return "/admin";
  const params = new URLSearchParams({ tab });
  if (
    (tab === "members" || tab === "catalog") &&
    filter &&
    filter !== "all"
  ) {
    params.set("filter", filter);
  }
  return `/admin?${params.toString()}`;
}

const AUDIT_PAGE_SIZE = 24;

const TAB_LABELS: Record<AdminTab, string> = {
  overview: "概览",
  members: "成员与风控",
  catalog: "内容与榜单",
  audit: "操作日志",
};

const TAB_ICONS: Record<
  AdminTab,
  ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean | "true" }>
> = {
  overview: Activity,
  members: Users,
  catalog: Layers,
  audit: FileText,
};

const SYNC_STATE_LABELS: Record<string, string> = {
  galleries_cursor: "图集游标",
  tags_cursor: "标签游标",
  site_controls: "站点开关",
  search_capabilities: "检索能力",
  enrichment_cursor: "富化游标",
};

function formatSyncEntryValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "boolean") return val ? "是" : "否";
  if (typeof val === "number") return val.toLocaleString();
  if (typeof val === "string") return val;
  if (typeof val === "object") {
    const entries = Object.entries(val as Record<string, unknown>);
    if (entries.length === 0) return "—";
    return entries.map(([k, v]) => `${k}=${String(v)}`).join(" ");
  }
  return String(val);
}

export function AdminInitialPasswordDialog({
  open,
  currentPassword,
  newPassword,
  submitting,
  error,
  onCurrentPasswordChange,
  onNewPasswordChange,
  onClose,
  onSubmit,
}: {
  open: boolean;
  currentPassword: string;
  newPassword: string;
  submitting: boolean;
  error: string | null;
  onCurrentPasswordChange: (next: string) => void;
  onNewPasswordChange: (next: string) => void;
  onClose: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const currentPwId = useId();
  const newPwId = useId();

  return (
    <ModalDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
      title="修改初始管理员密码"
      description="当前仍在使用初始一次性密码，请立即更新为高强度个人密码；修改完成后其他设备上的登录将自动失效。"
      variant="admin"
      closeDisabled={submitting}
    >
      <form onSubmit={onSubmit} className="mt-4 space-y-3.5" noValidate>
        <div>
          <label
            htmlFor={currentPwId}
            className="mb-1.5 block text-xs font-medium text-muted"
          >
            当前初始密码
          </label>
          <PasswordInput
            id={currentPwId}
            name="currentPassword"
            value={currentPassword}
            onChange={onCurrentPasswordChange}
            placeholder="请输入当前密码"
            autoComplete="current-password"
            disabled={submitting}
            tone="surface"
          />
        </div>

        <div>
          <label
            htmlFor={newPwId}
            className="mb-1.5 block text-xs font-medium text-muted"
          >
            新密码
          </label>
          <PasswordInput
            id={newPwId}
            name="newPassword"
            value={newPassword}
            onChange={onNewPasswordChange}
            placeholder="8–128 位新密码"
            autoComplete="new-password"
            disabled={submitting}
            tone="surface"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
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
            type="submit"
            disabled={submitting}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95 disabled:opacity-60"
          >
            {submitting && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                aria-hidden="true"
              />
            )}
            <span>立即更新密码</span>
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}

export function AdminOverviewSection({
  overview,
  loading,
  error,
  onRetry,
  onDrillDown,
}: {
  overview: AdminOverviewResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onDrillDown?: (target: AdminDrillDownTarget) => void;
}) {
  const unenrichedCount = overview
    ? (overview.charts?.catalogBreakdown?.displayableUnenriched ??
      Math.max(
        0,
        overview.metrics.galleriesDisplayable -
          overview.metrics.galleriesEnriched
      ))
    : 0;
  return (
    <div>
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger sm:px-6"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !overview ? (
        <div
          role="status"
          aria-label="正在加载后台概览"
          className="divide-y divide-border border-b border-border"
        >
          <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-[68px] animate-pulse border-border bg-surface/30 sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b lg:[&:nth-child(odd)]:border-r-0 lg:[&:nth-child(-n+2)]:border-b-0"
              />
            ))}
          </div>
          <div className="grid grid-cols-2 divide-x divide-border lg:grid-cols-4">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="h-[112px] animate-pulse bg-surface/20" />
            ))}
          </div>
          <div className="grid grid-cols-1 divide-y divide-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="h-[320px] animate-pulse bg-surface/25 lg:col-span-8" />
            <div className="h-[320px] animate-pulse bg-surface/15 lg:col-span-4" />
          </div>
        </div>
      ) : overview ? (
        <div>
          <section
            aria-label="服务健康与运行状态"
            className="border-b border-border bg-surface/25"
          >
            <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              <div className="flex flex-col justify-between gap-2 border-border px-4 py-3 sm:px-6 sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b lg:[&:nth-child(odd)]:border-r-0 lg:[&:nth-child(-n+2)]:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Database
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Neon Postgres</span>
                  </div>
                  <AdminStatusPill
                    tone={
                      overview.services.db.ok
                        ? "ok"
                        : overview.services.db.configured
                          ? "danger"
                          : "neutral"
                    }
                    label={
                      overview.services.db.ok
                        ? "正常"
                        : overview.services.db.configured
                          ? "异常"
                          : "未配置"
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                    {overview.services.db.latencyMs !== null
                      ? `${overview.services.db.latencyMs} ms`
                      : "—"}
                  </span>
                  {overview.services.db.error && (
                    <span className="truncate text-[11px] text-status-danger">
                      {overview.services.db.error}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col justify-between gap-2 border-border px-4 py-3 sm:px-6 sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b lg:[&:nth-child(odd)]:border-r-0 lg:[&:nth-child(-n+2)]:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Server
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Upstash Redis</span>
                  </div>
                  <AdminStatusPill
                    tone={
                      overview.services.redis.ok
                        ? "ok"
                        : overview.services.redis.configured
                          ? "danger"
                          : "neutral"
                    }
                    label={
                      overview.services.redis.ok
                        ? "正常"
                        : overview.services.redis.configured
                          ? "异常"
                          : "未配置"
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-medium tabular-nums text-foreground">
                    {overview.services.redis.latencyMs !== null
                      ? `${overview.services.redis.latencyMs} ms`
                      : "—"}
                  </span>
                  {overview.services.redis.error && (
                    <span className="truncate text-[11px] text-status-danger">
                      {overview.services.redis.error}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col justify-between gap-2 border-border px-4 py-3 sm:px-6 sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b lg:[&:nth-child(odd)]:border-r-0 lg:[&:nth-child(-n+2)]:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Mail
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Resend 邮件</span>
                  </div>
                  <AdminStatusPill
                    tone={overview.services.emailEnabled ? "ok" : "neutral"}
                    label={
                      overview.services.emailEnabled ? "已启用" : "未启用"
                    }
                  />
                </div>
                <div className="truncate text-xs text-subtle">
                  {overview.services.emailEnabled
                    ? "支持邮箱绑定与找回密码"
                    : "未配置发信环境变量"}
                </div>
              </div>

              <div className="flex flex-col justify-between gap-2 border-border px-4 py-3 sm:px-6 sm:[&:nth-child(odd)]:border-r sm:[&:nth-child(-n+2)]:border-b lg:[&:nth-child(odd)]:border-r-0 lg:[&:nth-child(-n+2)]:border-b-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <UserCheck
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>开放注册</span>
                  </div>
                  <AdminStatusPill
                    tone={
                      overview.services.registrationPaused ? "warning" : "ok"
                    }
                    label={
                      overview.services.registrationPaused
                        ? "已暂停"
                        : "开放中"
                    }
                  />
                </div>
                <div className="truncate text-xs text-subtle">
                  {overview.services.registrationPaused
                    ? "当前禁止新成员注册"
                    : "允许新成员自由注册"}
                </div>
              </div>
            </div>
          </section>

          <section
            aria-label="核心站点指标"
            className="grid grid-cols-2 border-b border-border lg:grid-cols-4 lg:divide-x lg:divide-border"
          >
            <div className="flex flex-col justify-between border-b border-border lg:border-b-0">
              <button
                type="button"
                onClick={() => onDrillDown?.({ tab: "members", filter: "all" })}
                className="group block w-full flex-1 p-4 pb-2.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface/40 focus-visible:-outline-offset-2 sm:px-6 sm:pt-5 sm:pb-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground">
                    成员总数
                  </span>
                  <span className="flex items-center gap-1.5">
                    {overview.metrics.usersToday > 0 && (
                      <span className="rounded-md border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-foreground">
                        今日 +{overview.metrics.usersToday.toLocaleString()}
                      </span>
                    )}
                    <ChevronRight
                      className="h-3.5 w-3.5 text-subtle opacity-60 transition-transform duration-150 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-foreground group-hover:opacity-100"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </span>
                </div>
                <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-3xl">
                  {overview.metrics.usersTotal.toLocaleString()}
                </div>
                <span className="sr-only">，查看全部成员</span>
              </button>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-4 pt-1 text-[11px] tabular-nums text-subtle sm:px-6 sm:pb-5">
                <button
                  type="button"
                  onClick={() =>
                    onDrillDown?.({ tab: "members", filter: "verified" })
                  }
                  className="-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground focus-visible:-outline-offset-2"
                >
                  <span>已验邮箱</span>
                  <strong className="font-medium text-muted">
                    {overview.metrics.usersVerifiedEmail.toLocaleString()}
                  </strong>
                  <span className="sr-only">，筛选已绑邮箱成员</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDrillDown?.({ tab: "members", filter: "disabled" })
                  }
                  className="-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground focus-visible:-outline-offset-2"
                >
                  <span>已停用</span>
                  <strong className="font-medium text-muted">
                    {overview.metrics.usersDisabled.toLocaleString()}
                  </strong>
                  <span className="sr-only">，筛选已停用成员</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between border-b border-l border-border lg:border-b-0 lg:border-l-0">
              <button
                type="button"
                onClick={() => onDrillDown?.({ tab: "catalog", filter: "all" })}
                className="group block w-full flex-1 p-4 pb-2.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface/40 focus-visible:-outline-offset-2 sm:px-6 sm:pt-5 sm:pb-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground">
                    可展示图集
                  </span>
                  <ChevronRight
                    className="h-3.5 w-3.5 text-subtle opacity-60 transition-transform duration-150 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-foreground group-hover:opacity-100"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-3xl">
                  {overview.metrics.galleriesDisplayable.toLocaleString()}
                </div>
                <span className="sr-only">，查看图集管理</span>
              </button>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pb-4 pt-1 text-[11px] tabular-nums text-subtle sm:px-6 sm:pb-5">
                <span className="inline-flex items-center gap-1 py-0.5">
                  <span>已富化</span>
                  <strong className="font-medium text-muted">
                    {overview.metrics.galleriesEnriched.toLocaleString()}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onDrillDown?.({ tab: "catalog", filter: "unenriched" })
                  }
                  className="-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground focus-visible:-outline-offset-2"
                >
                  <span>待富化</span>
                  <strong className="font-medium text-muted">
                    {unenrichedCount.toLocaleString()}
                  </strong>
                  <span className="sr-only">，筛选未富化图集</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onDrillDown?.({ tab: "catalog", filter: "hidden" })
                  }
                  className="-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground focus-visible:-outline-offset-2"
                >
                  <span>已屏蔽</span>
                  <strong className="font-medium text-muted">
                    {overview.metrics.galleriesHidden.toLocaleString()}
                  </strong>
                  <span className="sr-only">，筛选已屏蔽图集</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-between p-4 sm:px-6 sm:py-5">
              <div>
                <div className="text-xs text-muted">收藏总数</div>
                <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-3xl">
                  {overview.metrics.bookmarksTotal.toLocaleString()}
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-subtle">
                <span>
                  公开点赞{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.likesTotal.toLocaleString()}
                  </strong>
                </span>
                <span>
                  观看历史{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.viewHistoryTotal.toLocaleString()}
                  </strong>
                </span>
              </div>
            </div>

            <div className="flex flex-col justify-between border-l border-border p-4 sm:px-6 sm:py-5 lg:border-l-0">
              <div>
                <div className="text-xs text-muted">有效会话</div>
                <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground sm:text-3xl">
                  {overview.metrics.activeSessions.toLocaleString()}
                </div>
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-subtle">
                <span>
                  全量标签{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.tagsTotal.toLocaleString()}
                  </strong>
                </span>
                <span>
                  今日新增{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.usersToday.toLocaleString()}
                  </strong>
                </span>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-1 divide-y divide-border border-b border-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="lg:col-span-8">
              <AdminActivityTrendChart
                series={overview.charts?.activitySeries ?? []}
              />
            </div>
            <div className="lg:col-span-4">
              <AdminCatalogCoverageCard
                metrics={overview.metrics}
                breakdown={overview.charts?.catalogBreakdown}
                onSelectGalleryFilter={
                  onDrillDown
                    ? (filter) => onDrillDown({ tab: "catalog", filter })
                    : undefined
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 divide-y divide-border border-b border-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <div className="lg:col-span-7">
              <AdminCategoryBreakdownChart
                categories={overview.charts?.topCategories ?? []}
                displayableTotal={overview.metrics.galleriesDisplayable}
              />
            </div>
            <div className="lg:col-span-5">
              <AdminMemberHealthCard metrics={overview.metrics} />
            </div>
          </div>

          <section className="border-b border-border">
            <div className="flex items-center justify-between gap-2 border-b border-border bg-surface/30 px-4 py-2.5 sm:px-6">
              <h2 className="text-xs font-medium text-foreground sm:text-sm">
                目录同步状态
              </h2>
              <span className="font-mono text-[11px] text-subtle">
                sync_state
              </span>
            </div>

            {overview.syncStates.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-muted sm:px-6">
                暂无同步游标记录
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] table-fixed border-collapse text-left text-xs">
                  <colgroup>
                    <col className="w-[228px]" />
                    <col className="w-[176px]" />
                    <col />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-border bg-surface/30 text-[11px] text-muted">
                      <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">
                        状态键
                      </th>
                      <th className="px-3 py-2.5 font-medium">更新时间</th>
                      <th className="py-2.5 pl-3 pr-4 font-medium sm:pr-6">
                        状态摘要
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {overview.syncStates.map((item) => {
                      const label = SYNC_STATE_LABELS[item.key];
                      const entries = Object.entries(item.summary);
                      return (
                        <tr
                          key={item.key}
                          className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface/50"
                        >
                          <td className="whitespace-nowrap py-2.5 pl-4 pr-3 sm:pl-6">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-foreground">
                                {item.key}
                              </span>
                              {label && (
                                <span className="rounded border border-border bg-surface px-1.5 py-0.5 text-[11px] text-subtle">
                                  {label}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[11px] tabular-nums text-muted">
                            {formatUtc8DateTime(item.updatedAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 sm:pr-6">
                            {entries.length === 0 ? (
                              <span className="text-subtle">—</span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {entries.map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface/50 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted"
                                  >
                                    <span className="text-subtle">{k}</span>
                                    <span className="text-foreground">
                                      {formatSyncEntryValue(v)}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

export function AdminAuditSection({
  auditLogs,
  offset,
  loading,
  error,
  onPageChange,
  onRetry,
}: {
  auditLogs: AdminAuditLogsResponse | null;
  offset: number;
  loading: boolean;
  error: string | null;
  onPageChange: (nextOffset: number) => void;
  onRetry: () => void;
}) {
  return (
    <section className="border-b border-border">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface/30 px-4 py-2.5 sm:px-6">
        <div className="flex flex-wrap items-center gap-2.5">
          <FileText
            className="h-4 w-4 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <h2 className="text-xs font-medium text-foreground sm:text-sm">
            操作审计日志
          </h2>
          {auditLogs && (
            <span className="text-xs tabular-nums text-subtle">
              共 {auditLogs.total.toLocaleString()} 条（最多保留最近 1,000 条）
            </span>
          )}
        </div>

        {auditLogs && (
          <div className="inline-flex h-8 divide-x divide-border overflow-hidden rounded-md border border-border bg-background">
            <button
              type="button"
              disabled={loading || offset <= 0}
              onClick={() => onPageChange(Math.max(0, offset - AUDIT_PAGE_SIZE))}
              className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={loading || !auditLogs.has_next}
              onClick={() => onPageChange(auditLogs.next_offset)}
              className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        )}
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
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !auditLogs ? (
        <div
          role="status"
          aria-label="正在加载操作日志"
          className="divide-y divide-border/60"
        >
          {[0, 1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="h-10 animate-pulse bg-surface/25"
            />
          ))}
        </div>
      ) : auditLogs && auditLogs.items.length === 0 ? (
        <div className="px-4 py-14 text-center text-xs text-muted sm:px-6">
          暂无后台操作日志
        </div>
      ) : auditLogs ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] table-fixed border-collapse text-left text-xs">
            <colgroup>
              <col className="w-[168px]" />
              <col className="w-[132px]" />
              <col className="w-[156px]" />
              <col className="w-[148px]" />
              <col />
            </colgroup>
            <thead>
              <tr className="border-b border-border bg-surface/35 text-[11px] font-medium text-muted">
                <th className="py-2.5 pl-4 pr-3 font-medium sm:pl-6">时间</th>
                <th className="px-3 py-2.5 font-medium">操作人</th>
                <th className="px-3 py-2.5 font-medium">动作</th>
                <th className="px-3 py-2.5 font-medium">目标</th>
                <th className="py-2.5 pl-3 pr-4 font-medium sm:pr-6">摘要</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {auditLogs.items.map((log) => (
                <tr
                  key={log.id}
                  className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface/50"
                >
                  <td className="whitespace-nowrap py-2.5 pl-4 pr-3 font-mono text-[11px] tabular-nums text-muted sm:pl-6">
                    {formatUtc8DateTime(log.createdAt)}
                  </td>
                  <td className="truncate px-3 py-2.5 font-medium text-foreground">
                    {log.actorUsername}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2.5">
                    <span className="inline-flex rounded-md border border-border bg-surface/60 px-2 py-0.5 font-mono text-[11px] text-muted">
                      {log.action}
                    </span>
                  </td>
                  <td className="truncate px-3 py-2.5 font-mono text-[11px] tabular-nums text-muted">
                    {log.targetId
                      ? `${log.targetType}#${log.targetId}`
                      : log.targetType}
                  </td>
                  <td className="py-2.5 pl-3 pr-4 text-foreground sm:pr-6">
                    {log.summary}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export function AdminMobileNavDrawer({
  open,
  activeTab,
  operatorUsername,
  returnHref,
  overview,
  onOpenChange,
  onSelectTab,
  onToggleTheme,
}: {
  open: boolean;
  activeTab: AdminTab;
  operatorUsername: string;
  returnHref: string;
  overview: AdminOverviewResponse | null;
  onOpenChange: (open: boolean) => void;
  onSelectTab: (tab: AdminTab) => void;
  onToggleTheme: () => void;
}) {
  const operatorInitial = (operatorUsername.trim()[0] ?? "A").toUpperCase();
  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      placement="left"
      variant="admin"
      title={
        <span className="inline-flex items-center gap-2">
          <span>Veil</span>
          <span className="rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-[11px] font-normal leading-none text-muted">
            管理台
          </span>
        </span>
      }
      closeLabel="关闭导航菜单"
    >
      <nav
        aria-label="移动端管理后台栏目"
        className="mt-4 flex flex-1 flex-col gap-1"
      >
        {ADMIN_TABS.map((tab) => {
          const Icon = TAB_ICONS[tab];
          const active = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => {
                onSelectTab(tab);
                onOpenChange(false);
              }}
              className={`flex h-10 w-full items-center gap-2.5 rounded-md px-3 text-left text-[13px] transition-colors duration-150 ease-[var(--ease-out)] ${
                active
                  ? "bg-background font-medium text-foreground ring-1 ring-inset ring-border"
                  : "text-muted hover:bg-surface-hover/70 hover:text-foreground"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${
                  active ? "text-foreground" : "text-subtle"
                }`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>{TAB_LABELS[tab]}</span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto space-y-3 border-t border-border pt-4">
        {overview && (
          <div
            aria-label="服务状态摘要"
            className="grid grid-cols-4 gap-1 rounded-md border border-border bg-surface/50 px-2 py-1.5 font-mono text-[11px] text-muted"
          >
            <span className="inline-flex items-center justify-center gap-1">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  overview.services.db.ok
                    ? "bg-foreground"
                    : overview.services.db.configured
                      ? "bg-status-danger"
                      : "bg-subtle"
                }`}
                aria-hidden="true"
              />
              <span>DB</span>
            </span>
            <span className="inline-flex items-center justify-center gap-1">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  overview.services.redis.ok
                    ? "bg-foreground"
                    : overview.services.redis.configured
                      ? "bg-status-danger"
                      : "bg-subtle"
                }`}
                aria-hidden="true"
              />
              <span>Redis</span>
            </span>
            <span className="inline-flex items-center justify-center gap-1">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  overview.services.emailEnabled
                    ? "bg-foreground"
                    : "bg-subtle"
                }`}
                aria-hidden="true"
              />
              <span>邮件</span>
            </span>
            <span className="inline-flex items-center justify-center gap-1">
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  overview.services.registrationPaused
                    ? "bg-status-warning"
                    : "bg-foreground"
                }`}
                aria-hidden="true"
              />
              <span>注册</span>
            </span>
          </div>
        )}

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface font-mono text-xs font-medium uppercase text-foreground"
            >
              {operatorInitial}
            </span>
            <span className="truncate font-mono text-xs font-medium text-foreground">
              {operatorUsername}
            </span>
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="切换明暗主题"
            title="切换明暗主题"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95"
          >
            <Sun
              className="theme-icon-dark h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <Moon
              className="theme-icon-light h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </button>
        </div>

        <Link
          href={returnHref}
          onClick={() => onOpenChange(false)}
          className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
        >
          <ArrowLeft
            className="h-3.5 w-3.5 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>返回前台</span>
        </Link>
      </div>
    </ModalDialog>
  );
}

export default function AdminConsole({
  initialUser,
  initialTab = "overview",
  initialUserFilter = "all",
  initialGalleryFilter = "all",
}: AdminConsoleProps) {
  const { user: authUser, refreshSession } = useAuth();
  const { toggle: toggleTheme } = useTheme();
  const activeUser = authUser ?? initialUser;

  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [membersFilter, setMembersFilter] =
    useState<AdminUserFilter>(initialUserFilter);
  const [catalogFilter, setCatalogFilter] =
    useState<AdminGalleryFilter>(initialGalleryFilter);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [pwDialogOpen, setPwDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwSubmitting, setPwSubmitting] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewAbortRef = useRef<AbortController | null>(null);

  const [auditLogs, setAuditLogs] = useState<AdminAuditLogsResponse | null>(
    null
  );
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const auditAbortRef = useRef<AbortController | null>(null);
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [membersRefreshKey, setMembersRefreshKey] = useState(0);
  const [returnHref, setReturnHref] = useState("/");

  useEffect(() => {
    setReturnHref(resolveAdminReturnPath());
    setSidebarCollapsed(readAdminSidebarCollapsed());
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeAdminSidebarCollapsed(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSidebarToggleShortcut(event)) return;
      event.preventDefault();
      toggleSidebarCollapsed();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebarCollapsed]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setMembersFilter(initialUserFilter);
  }, [initialUserFilter]);

  useEffect(() => {
    setCatalogFilter(initialGalleryFilter);
  }, [initialGalleryFilter]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      if (window.location.pathname !== "/admin") return;
      const params = new URLSearchParams(window.location.search);
      const nextTab = normalizeAdminTab(params.get("tab"));
      const filterParam = params.get("filter");
      setActiveTab(nextTab);
      if (nextTab === "members") {
        setMembersFilter(normalizeAdminUserFilter(filterParam));
      } else if (nextTab === "catalog") {
        setCatalogFilter(normalizeAdminGalleryFilter(filterParam));
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const loadOverview = useCallback(async () => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;

    setOverviewLoading(true);
    setOverviewError(null);

    const res = await requestAdminJson<AdminOverviewResponse>(
      "/api/admin/overview",
      { method: "GET", signal: controller.signal }
    );
    if (controller.signal.aborted) return;

    setOverviewLoading(false);
    if (!res.ok) {
      if (res.error) setOverviewError(res.error);
      return;
    }
    setOverview(res.data);
  }, []);

  const loadAuditLogs = useCallback(async (offset: number) => {
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;

    setAuditLoading(true);
    setAuditError(null);

    const res = await requestAdminJson<AdminAuditLogsResponse>(
      `/api/admin/audit-logs?limit=${AUDIT_PAGE_SIZE}&offset=${offset}`,
      { method: "GET", signal: controller.signal }
    );
    if (controller.signal.aborted) return;

    setAuditLoading(false);
    if (!res.ok) {
      if (res.error) setAuditError(res.error);
      return;
    }
    setAuditLogs(res.data);
    setAuditOffset(offset);
  }, []);

  useEffect(() => {
    if (activeTab === "overview") {
      void loadOverview();
    } else if (activeTab === "audit") {
      void loadAuditLogs(auditOffset);
    }
  }, [activeTab, auditOffset, loadAuditLogs, loadOverview]);

  useEffect(() => {
    return () => {
      overviewAbortRef.current?.abort();
      auditAbortRef.current?.abort();
    };
  }, []);

  const syncAdminUrl = useCallback(
    (
      nextTab: AdminTab,
      mode: "push" | "replace",
      filter?: AdminUserFilter | AdminGalleryFilter
    ) => {
      if (
        typeof window === "undefined" ||
        window.location.pathname !== "/admin"
      ) {
        return;
      }
      const target = buildAdminTabUrl(nextTab, filter);
      if (window.location.pathname + window.location.search !== target) {
        if (mode === "push") {
          window.history.pushState(null, "", target);
        } else {
          window.history.replaceState(null, "", target);
        }
      }
    },
    []
  );

  const handleTabChange = useCallback(
    (value: string) => {
      const nextTab = normalizeAdminTab(value);
      if (nextTab === "members") {
        setMembersFilter("all");
      } else if (nextTab === "catalog") {
        setCatalogFilter("all");
      }
      syncAdminUrl(nextTab, "push");
      setActiveTab(nextTab);
    },
    [syncAdminUrl]
  );

  const handleDrillDown = useCallback(
    (target: AdminDrillDownTarget) => {
      if (target.tab === "members") {
        setMembersFilter(target.filter);
        syncAdminUrl("members", "push", target.filter);
        setActiveTab("members");
      } else {
        setCatalogFilter(target.filter);
        syncAdminUrl("catalog", "push", target.filter);
        setActiveTab("catalog");
      }
    },
    [syncAdminUrl]
  );

  const handleMembersFilterChange = useCallback(
    (nextFilter: AdminUserFilter) => {
      setMembersFilter(nextFilter);
      syncAdminUrl("members", "replace", nextFilter);
    },
    [syncAdminUrl]
  );

  const handleCatalogFilterChange = useCallback(
    (nextFilter: AdminGalleryFilter) => {
      setCatalogFilter(nextFilter);
      syncAdminUrl("catalog", "replace", nextFilter);
    },
    [syncAdminUrl]
  );

  const handleManualRefresh = useCallback(() => {
    if (activeTab === "audit") {
      void loadAuditLogs(auditOffset);
    } else if (activeTab === "members") {
      setMembersRefreshKey((prev) => prev + 1);
    } else if (activeTab === "catalog") {
      setCatalogRefreshKey((prev) => prev + 1);
    } else {
      void loadOverview();
    }
  }, [activeTab, auditOffset, loadAuditLogs, loadOverview]);

  const handleInitialPasswordSubmit = async (
    e: FormEvent<HTMLFormElement>
  ) => {
    e.preventDefault();
    if (pwSubmitting) return;
    setPwError(null);

    if (!currentPassword) {
      setPwError("请输入当前初始密码");
      return;
    }
    const pwCheck = validatePassword(newPassword);
    if (!pwCheck.ok) {
      setPwError(pwCheck.error);
      return;
    }

    setPwSubmitting(true);
    try {
      const res = await changeMePassword(currentPassword, pwCheck.password);
      if (!res.ok) {
        if (res.unauthorized) {
          void refreshSession();
        }
        setPwError(res.error);
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setPwDialogOpen(false);
      await refreshSession();
      toast.success("密码已更新，其他设备上的登录已自动失效");
    } finally {
      setPwSubmitting(false);
    }
  };

  const isRefreshing = overviewLoading || auditLoading;
  const operatorInitial = (activeUser.username.trim()[0] ?? "A").toUpperCase();

  return (
    <Tabs.Root
      value={activeTab}
      onValueChange={handleTabChange}
      data-sidebar-collapsed={sidebarCollapsed ? "true" : "false"}
      className={`min-h-screen bg-background lg:grid ${
        sidebarCollapsed
          ? "lg:grid-cols-[64px_minmax(0,1fr)]"
          : "lg:grid-cols-[220px_minmax(0,1fr)]"
      }`}
    >
      <aside
        aria-label="管理后台侧栏"
        className="hidden flex-col justify-between border-r border-border bg-surface/40 lg:sticky lg:top-0 lg:flex lg:h-screen"
      >
        <div>
          <div
            className={`flex h-[52px] items-center border-b border-border ${
              sidebarCollapsed ? "justify-center px-2" : "justify-between px-4"
            }`}
          >
            {!sidebarCollapsed && (
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-sm font-semibold tracking-tight text-foreground">
                  Veil
                </span>
                <span className="rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted">
                  管理台
                </span>
              </div>
            )}

            <div className="flex items-center gap-1">
              {!sidebarCollapsed && (
                <Link
                  href={returnHref}
                  className="inline-flex h-7 items-center rounded-md px-2 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                >
                  返回前台
                </Link>
              )}
              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                aria-label={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}
                aria-expanded={!sidebarCollapsed}
                title={
                  sidebarCollapsed
                    ? "展开侧栏 (Ctrl/Cmd + B)"
                    : "收起侧栏 (Ctrl/Cmd + B)"
                }
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                ) : (
                  <PanelLeftClose
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>

          <Tabs.List
            aria-label="管理后台栏目"
            className={`flex flex-col items-stretch space-y-1 ${
              sidebarCollapsed ? "p-2" : "p-2.5"
            }`}
          >
            {ADMIN_TABS.map((tab) => {
              const Icon = TAB_ICONS[tab];
              return (
                <Tabs.Trigger
                  key={tab}
                  value={tab}
                  title={sidebarCollapsed ? TAB_LABELS[tab] : undefined}
                  className={`group flex h-9 min-w-0 items-center whitespace-nowrap rounded-md text-[13px] text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/70 hover:text-foreground focus-visible:outline-offset-[-2px] data-[state=active]:bg-surface data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:ring-1 data-[state=active]:ring-inset data-[state=active]:ring-border ${
                    sidebarCollapsed
                      ? "justify-center px-0"
                      : "justify-start gap-2.5 px-2.5"
                  }`}
                >
                  <Icon
                    className="h-4 w-4 shrink-0 text-subtle transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground group-data-[state=active]:text-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className={sidebarCollapsed ? "sr-only" : undefined}>
                    {TAB_LABELS[tab]}
                  </span>
                </Tabs.Trigger>
              );
            })}
          </Tabs.List>
        </div>

        <div
          className={`space-y-2.5 border-t border-border ${
            sidebarCollapsed ? "p-2" : "p-3"
          }`}
        >
          {!sidebarCollapsed && overview && (
            <div
              aria-label="服务状态摘要"
              className="grid grid-cols-4 gap-1 rounded-md border border-border bg-background/60 px-2 py-1.5 font-mono text-[11px] text-muted"
            >
              <span
                className="inline-flex items-center justify-center gap-1"
                title={
                  overview.services.db.ok
                    ? "DB 正常"
                    : overview.services.db.configured
                      ? "DB 异常"
                      : "DB 未配置"
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    overview.services.db.ok
                      ? "bg-foreground"
                      : overview.services.db.configured
                        ? "bg-status-danger"
                        : "bg-subtle"
                  }`}
                  aria-hidden="true"
                />
                <span>DB</span>
              </span>
              <span
                className="inline-flex items-center justify-center gap-1"
                title={
                  overview.services.redis.ok
                    ? "Redis 正常"
                    : overview.services.redis.configured
                      ? "Redis 异常"
                      : "Redis 未配置"
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    overview.services.redis.ok
                      ? "bg-foreground"
                      : overview.services.redis.configured
                        ? "bg-status-danger"
                        : "bg-subtle"
                  }`}
                  aria-hidden="true"
                />
                <span>Redis</span>
              </span>
              <span
                className="inline-flex items-center justify-center gap-1"
                title={
                  overview.services.emailEnabled ? "邮件已启用" : "邮件未启用"
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    overview.services.emailEnabled
                      ? "bg-foreground"
                      : "bg-subtle"
                  }`}
                  aria-hidden="true"
                />
                <span>邮件</span>
              </span>
              <span
                className="inline-flex items-center justify-center gap-1"
                title={
                  overview.services.registrationPaused
                    ? "注册已暂停"
                    : "注册开放中"
                }
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    overview.services.registrationPaused
                      ? "bg-status-warning"
                      : "bg-foreground"
                  }`}
                  aria-hidden="true"
                />
                <span>注册</span>
              </span>
            </div>
          )}

          {sidebarCollapsed ? (
            <div className="flex flex-col items-center gap-2">
              <Link
                href={returnHref}
                aria-label="返回前台"
                title="返回前台"
                className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
              >
                <ArrowLeft
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </Link>
              <button
                type="button"
                onClick={toggleTheme}
                aria-label="切换明暗主题"
                title="切换明暗主题"
                className="flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95"
              >
                <Sun
                  className="theme-icon-dark h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <Moon
                  className="theme-icon-light h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-background font-mono text-xs font-medium uppercase text-foreground"
                >
                  {operatorInitial}
                </span>
                <span className="truncate font-mono text-xs font-medium text-foreground">
                  {activeUser.username}
                </span>
              </div>

              <button
                type="button"
                onClick={toggleTheme}
                aria-label="切换明暗主题"
                title="切换明暗主题"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95"
              >
                <Sun
                  className="theme-icon-dark h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <Moon
                  className="theme-icon-light h-3.5 w-3.5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
            </div>
          )}
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-20 flex h-[52px] items-center justify-between gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="打开导航菜单"
              aria-expanded={mobileDrawerOpen}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover lg:hidden"
            >
              <Menu
                className="h-4 w-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>
            <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
              <span className="sr-only">管理后台 - </span>
              {TAB_LABELS[activeTab]}
            </h1>
            {activeTab === "overview" && overview && (
              <span className="hidden font-mono text-[11px] tabular-nums text-subtle sm:inline">
                最近检查：{formatUtc8DateTime(overview.checkedAt)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label="切换明暗主题"
              title="切换明暗主题"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 lg:hidden"
            >
              <Sun
                className="theme-icon-dark h-3.5 w-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <Moon
                className="theme-icon-light h-3.5 w-3.5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={isRefreshing}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 text-muted ${
                  isRefreshing ? "animate-spin" : ""
                }`}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>刷新数据</span>
            </button>
          </div>
        </header>

        {activeUser.mustChangePassword && (
          <div
            role="region"
            aria-label="修改初始管理员密码"
            className="flex flex-wrap items-center justify-between gap-3 border-b border-status-warning/30 bg-status-warning/[0.08] px-4 py-2 sm:px-6"
          >
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <AlertTriangle
                className="h-3.5 w-3.5 shrink-0 text-status-warning"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span className="font-medium text-foreground">
                请立即修改初始管理员密码
              </span>
              <span className="hidden truncate text-muted md:inline">
                当前仍在使用初始一次性密码，修改后其他设备登录将自动失效。
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                setPwError(null);
                setPwDialogOpen(true);
              }}
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-status-warning/40 bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
            >
              立即修改
            </button>
          </div>
        )}

        <Tabs.Content value="overview" className="outline-none">
          {activeTab === "overview" && (
            <AdminOverviewSection
              overview={overview}
              loading={overviewLoading}
              error={overviewError}
              onRetry={() => void loadOverview()}
              onDrillDown={handleDrillDown}
            />
          )}
        </Tabs.Content>

        <Tabs.Content value="members" className="outline-none">
          {activeTab === "members" && (
            <AdminMembersTab
              currentAdminId={activeUser.id}
              refreshSignal={membersRefreshKey}
              initialFilter={membersFilter}
              onFilterChange={handleMembersFilterChange}
            />
          )}
        </Tabs.Content>

        <Tabs.Content value="catalog" className="outline-none">
          {activeTab === "catalog" && (
            <AdminCatalogTab
              refreshSignal={catalogRefreshKey}
              initialFilter={catalogFilter}
              onFilterChange={handleCatalogFilterChange}
            />
          )}
        </Tabs.Content>

        <Tabs.Content value="audit" className="outline-none">
          {activeTab === "audit" && (
            <AdminAuditSection
              auditLogs={auditLogs}
              offset={auditOffset}
              loading={auditLoading}
              error={auditError}
              onPageChange={(nextOffset) => void loadAuditLogs(nextOffset)}
              onRetry={() => void loadAuditLogs(auditOffset)}
            />
          )}
        </Tabs.Content>
      </div>

      <AdminMobileNavDrawer
        open={mobileDrawerOpen}
        activeTab={activeTab}
        operatorUsername={activeUser.username}
        returnHref={returnHref}
        overview={overview}
        onOpenChange={setMobileDrawerOpen}
        onSelectTab={handleTabChange}
        onToggleTheme={toggleTheme}
      />

      {activeUser.mustChangePassword && (
        <AdminInitialPasswordDialog
          open={pwDialogOpen}
          currentPassword={currentPassword}
          newPassword={newPassword}
          submitting={pwSubmitting}
          error={pwError}
          onCurrentPasswordChange={setCurrentPassword}
          onNewPasswordChange={setNewPassword}
          onClose={() => setPwDialogOpen(false)}
          onSubmit={(e) => void handleInitialPasswordSubmit(e)}
        />
      )}
    </Tabs.Root>
  );
}
