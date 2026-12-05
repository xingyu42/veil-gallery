"use client";

import * as Tabs from "@radix-ui/react-tabs";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileText,
  Loader2,
  Mail,
  RefreshCw,
  Server,
  Shield,
  UserCheck,
} from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ADMIN_TABS,
  type AdminAuditLogsResponse,
  type AdminOverviewResponse,
  type AdminTab,
  type AuthUser,
  normalizeAdminTab,
  validatePassword,
} from "@/lib/account-types";
import { formatUtc8DateTime, requestAdminJson } from "@/lib/admin-client";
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
import { useAuth } from "./AuthProvider";
import PasswordInput from "./PasswordInput";

export interface AdminConsoleProps {
  initialUser: AuthUser;
  initialTab?: AdminTab;
  membersSlot?: ReactNode;
  catalogSlot?: ReactNode;
}

const AUDIT_PAGE_SIZE = 24;

const TAB_LABELS: Record<AdminTab, string> = {
  overview: "概览",
  members: "成员与风控",
  catalog: "内容与榜单",
  audit: "操作日志",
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

export function AdminOverviewSection({
  overview,
  loading,
  error,
  onRetry,
}: {
  overview: AdminOverviewResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <>
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-status-danger/30 bg-status-danger/10 px-4 py-3 text-xs text-status-danger"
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

      {loading && !overview ? (
        <div
          role="status"
          aria-label="正在加载后台概览"
          className="space-y-4"
        >
          <div className="h-[76px] animate-pulse rounded-xl border border-border bg-surface" />
          <div className="h-[112px] animate-pulse rounded-xl border border-border bg-surface" />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="h-[320px] animate-pulse rounded-xl border border-border bg-surface lg:col-span-8" />
            <div className="h-[320px] animate-pulse rounded-xl border border-border bg-surface lg:col-span-4" />
          </div>
        </div>
      ) : overview ? (
        <>
          {/* Tier 1: Compact Service Telemetry Strip */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-muted">
                服务健康与运行状态
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-subtle">
                最近检查：{formatUtc8DateTime(overview.checkedAt)}
              </span>
            </div>

            <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              <div className="flex flex-col justify-between gap-2 px-4 py-3.5 sm:border-b sm:border-border lg:border-b-0">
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

              <div className="flex flex-col justify-between gap-2 px-4 py-3.5 sm:border-b sm:border-l sm:border-border lg:border-b-0 lg:border-l-0">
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

              <div className="flex flex-col justify-between gap-2 px-4 py-3.5">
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

              <div className="flex flex-col justify-between gap-2 px-4 py-3.5 sm:border-l sm:border-border lg:border-l-0">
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

          {/* Tier 2: 4-Pillar Hero KPI Strip */}
          <section
            aria-label="核心站点指标"
            className="grid grid-cols-2 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface lg:grid-cols-4 lg:divide-x lg:divide-y-0"
          >
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">成员总数</span>
                {overview.metrics.usersToday > 0 && (
                  <span className="rounded-full bg-foreground/10 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-foreground">
                    今日 +{overview.metrics.usersToday.toLocaleString()}
                  </span>
                )}
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                {overview.metrics.usersTotal.toLocaleString()}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-subtle">
                <span>
                  已验邮箱{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.usersVerifiedEmail.toLocaleString()}
                  </strong>
                </span>
                <span>
                  已停用{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.usersDisabled.toLocaleString()}
                  </strong>
                </span>
              </div>
            </div>

            <div className="border-l border-border p-5 lg:border-l-0">
              <div className="text-xs text-muted">可展示图集</div>
              <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                {overview.metrics.galleriesDisplayable.toLocaleString()}
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-subtle">
                <span>
                  已富化{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.galleriesEnriched.toLocaleString()}
                  </strong>
                </span>
                <span>
                  已屏蔽{" "}
                  <strong className="font-medium text-muted">
                    {overview.metrics.galleriesHidden.toLocaleString()}
                  </strong>
                </span>
              </div>
            </div>

            <div className="p-5">
              <div className="text-xs text-muted">收藏总数</div>
              <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                {overview.metrics.bookmarksTotal.toLocaleString()}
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

            <div className="border-l border-border p-5 lg:border-l-0">
              <div className="text-xs text-muted">有效会话</div>
              <div className="mt-2 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
                {overview.metrics.activeSessions.toLocaleString()}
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

          {/* Tier 3: Charts Bento Row A (Activity Trend + Catalog Coverage) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="lg:col-span-8">
              <AdminActivityTrendChart
                series={overview.charts?.activitySeries ?? []}
              />
            </div>
            <div className="lg:col-span-4">
              <AdminCatalogCoverageCard
                metrics={overview.metrics}
                breakdown={overview.charts?.catalogBreakdown}
              />
            </div>
          </div>

          {/* Tier 4: Charts Bento Row B (Top Categories + Member & Interaction Health) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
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

          {/* Tier 5: Humanized sync_state Panel */}
          <section className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <h2 className="text-sm font-medium text-foreground">
                目录同步状态
              </h2>
              <span className="font-mono text-[11px] text-subtle">
                sync_state
              </span>
            </div>

            {overview.syncStates.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-muted">
                暂无同步游标记录
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border bg-background/40 text-[11px] text-muted">
                      <th className="px-4 py-2.5 font-medium">状态键</th>
                      <th className="px-4 py-2.5 font-medium">更新时间</th>
                      <th className="px-4 py-2.5 font-medium">状态摘要</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {overview.syncStates.map((item) => {
                      const label = SYNC_STATE_LABELS[item.key];
                      const entries = Object.entries(item.summary);
                      return (
                        <tr
                          key={item.key}
                          className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/50"
                        >
                          <td className="whitespace-nowrap px-4 py-2.5 align-middle">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-foreground">
                                {item.key}
                              </span>
                              {label && (
                                <span className="rounded bg-background/70 px-1.5 py-0.5 text-[10px] text-subtle">
                                  {label}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 align-middle font-mono text-[11px] tabular-nums text-muted">
                            {formatUtc8DateTime(item.updatedAt)}
                          </td>
                          <td className="px-4 py-2.5 align-middle">
                            {entries.length === 0 ? (
                              <span className="text-subtle">—</span>
                            ) : (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {entries.map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/50 px-2 py-0.5 font-mono text-[11px] tabular-nums text-muted"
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
        </>
      ) : null}
    </>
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
    <section className="overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <FileText
            className="h-4 w-4 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <h2 className="text-sm font-medium text-foreground">操作审计日志</h2>
          {auditLogs && (
            <span className="text-xs tabular-nums text-subtle">
              共 {auditLogs.total.toLocaleString()} 条（最多保留最近 1,000 条）
            </span>
          )}
        </div>

        {auditLogs && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || offset <= 0}
              onClick={() => onPageChange(Math.max(0, offset - AUDIT_PAGE_SIZE))}
              className="rounded-full border border-border bg-background/60 px-3 py-1 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-45"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={loading || !auditLogs.has_next}
              onClick={() => onPageChange(auditLogs.next_offset)}
              className="rounded-full border border-border bg-background/60 px-3 py-1 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-45"
            >
              下一页
            </button>
          </div>
        )}
      </div>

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

      {loading && !auditLogs ? (
        <div
          role="status"
          aria-label="正在加载操作日志"
          className="space-y-2 p-4"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-10 animate-pulse rounded-lg bg-background/60"
            />
          ))}
        </div>
      ) : auditLogs && auditLogs.items.length === 0 ? (
        <div className="px-4 py-14 text-center text-xs text-muted">
          暂无后台操作日志
        </div>
      ) : auditLogs ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-background/40 text-[11px] text-muted">
                <th className="px-4 py-2.5 font-medium">时间</th>
                <th className="px-4 py-2.5 font-medium">操作人</th>
                <th className="px-4 py-2.5 font-medium">动作</th>
                <th className="px-4 py-2.5 font-medium">目标</th>
                <th className="px-4 py-2.5 font-medium">摘要</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {auditLogs.items.map((log) => (
                <tr
                  key={log.id}
                  className="transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/50"
                >
                  <td className="whitespace-nowrap px-4 py-2.5 align-middle font-mono text-[11px] tabular-nums text-muted">
                    {formatUtc8DateTime(log.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 align-middle font-medium text-foreground">
                    {log.actorUsername}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 align-middle">
                    <span className="inline-flex rounded-md border border-border/70 bg-background/50 px-2 py-0.5 font-mono text-[11px] text-muted">
                      {log.action}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 align-middle font-mono text-[11px] text-muted">
                    {log.targetId
                      ? `${log.targetType}#${log.targetId}`
                      : log.targetType}
                  </td>
                  <td className="px-4 py-2.5 align-middle text-foreground">{log.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

export default function AdminConsole({
  initialUser,
  initialTab = "overview",
  membersSlot,
  catalogSlot,
}: AdminConsoleProps) {
  const { user: authUser, refreshSession } = useAuth();
  const activeUser = authUser ?? initialUser;

  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);

  // Initial password change banner form state
  const currentPwId = useId();
  const newPwId = useId();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwSubmitting, setPwSubmitting] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwNotice, setPwNotice] = useState<string | null>(null);

  // Overview state (manual refresh only; zero polling)
  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewAbortRef = useRef<AbortController | null>(null);

  // Audit logs state
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogsResponse | null>(
    null
  );
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const auditAbortRef = useRef<AbortController | null>(null);
  const [catalogRefreshKey, setCatalogRefreshKey] = useState(0);
  const [membersRefreshKey, setMembersRefreshKey] = useState(0);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      if (window.location.pathname !== "/admin") return;
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      setActiveTab(normalizeAdminTab(tabParam));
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

  const handleTabChange = useCallback((value: string) => {
    const nextTab = normalizeAdminTab(value);
    if (typeof window !== "undefined" && window.location.pathname === "/admin") {
      const target =
        nextTab === "overview" ? "/admin" : `/admin?tab=${nextTab}`;
      if (window.location.pathname + window.location.search !== target) {
        window.history.pushState(null, "", target);
      }
    }
    setActiveTab(nextTab);
  }, []);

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
    setPwNotice(null);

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
      await refreshSession();
      setPwNotice("密码已更新，其他设备上的登录已自动失效");
    } finally {
      setPwSubmitting(false);
    }
  };

  const isRefreshing = overviewLoading || auditLoading;

  return (
    <div className="space-y-6">
      {/* Masthead */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-foreground">
            <Shield className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-semibold tracking-tight text-foreground">
                管理后台
              </h1>
              <span className="rounded-md border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-muted">
                {activeUser.username}
              </span>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={isRefreshing}
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:opacity-60"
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
      </header>

      {/* Password update confirmation notice */}
      {pwNotice && !activeUser.mustChangePassword && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-border bg-surface px-4 py-3 text-xs text-foreground"
        >
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{pwNotice}</span>
        </div>
      )}

      {/* Mandatory initial password change alert */}
      {activeUser.mustChangePassword && (
        <section
          role="region"
          aria-label="修改初始管理员密码"
          className="rounded-xl border border-status-warning/40 bg-surface p-5"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-medium text-foreground">
                请立即修改初始管理员密码
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                当前仍在使用初始一次性密码，请立即更新为高强度个人密码；修改完成后其他设备上的登录将自动失效。
              </p>

              <form
                onSubmit={handleInitialPasswordSubmit}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:max-w-3xl"
                noValidate
              >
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
                    onChange={setCurrentPassword}
                    placeholder="请输入当前密码"
                    autoComplete="current-password"
                    disabled={pwSubmitting}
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
                    onChange={setNewPassword}
                    placeholder="8–128 位新密码"
                    autoComplete="new-password"
                    disabled={pwSubmitting}
                  />
                </div>

                {pwError && (
                  <div
                    role="alert"
                    className="sm:col-span-2 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
                  >
                    {pwError}
                  </div>
                )}

                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    disabled={pwSubmitting}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95 disabled:opacity-60"
                  >
                    {pwSubmitting && (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    )}
                    <span>立即更新密码</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        </section>
      )}

      {/* 4-Tab Workbench */}
      <Tabs.Root value={activeTab} onValueChange={handleTabChange}>
        <div className="mb-6 border-b border-border">
          <Tabs.List
            aria-label="管理后台栏目"
            className="flex min-w-0 items-center gap-6 overflow-x-auto whitespace-nowrap text-[13px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {ADMIN_TABS.map((tab) => (
              <Tabs.Trigger
                key={tab}
                value={tab}
                className="relative pb-2.5 pt-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[2px] data-[state=active]:after:bg-foreground"
              >
                {TAB_LABELS[tab]}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </div>

        {/* Tab 1: Overview */}
        <Tabs.Content value="overview" className="space-y-5 outline-none">
          {activeTab === "overview" && (
            <AdminOverviewSection
              overview={overview}
              loading={overviewLoading}
              error={overviewError}
              onRetry={() => void loadOverview()}
            />
          )}
        </Tabs.Content>

        {/* Tab 2: Members & Risk Control */}
        <Tabs.Content value="members" className="outline-none">
          {activeTab === "members" &&
            (membersSlot ?? (
              <AdminMembersTab
                currentAdminId={activeUser.id}
                refreshSignal={membersRefreshKey}
              />
            ))}
        </Tabs.Content>

        {/* Tab 3: Catalog & Popular */}
        <Tabs.Content value="catalog" className="outline-none">
          {activeTab === "catalog" &&
            (catalogSlot ?? (
              <AdminCatalogTab refreshSignal={catalogRefreshKey} />
            ))}
        </Tabs.Content>

        {/* Tab 4: Audit Logs */}
        <Tabs.Content value="audit" className="space-y-4 outline-none">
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
      </Tabs.Root>
    </div>
  );
}
