"use client";

import * as Tabs from "@radix-ui/react-tabs";
import {
  Activity,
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
  Users,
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
import { changeMePassword } from "@/lib/me-client";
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

function formatDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso || "—";
  // Deterministic UTC+8 string prevents SSR/client timezone hydration mismatches.
  return new Date(ms + 8 * 3_600_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

async function fetchAdminJson<T>(
  url: string,
  signal?: AbortSignal
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    const body = (await res.json().catch(() => null)) as
      | (T & { error?: string })
      | null;
    if (!res.ok) {
      return {
        ok: false,
        error:
          typeof body?.error === "string" && body.error
            ? body.error
            : `请求失败 (${res.status})`,
      };
    }
    return { ok: true, data: (body ?? {}) as T };
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { ok: false, error: "" };
    }
    return { ok: false, error: "网络请求失败，请稍后重试" };
  }
}

function StatusPill({
  tone,
  label,
}: {
  tone: "ok" | "warning" | "danger" | "neutral";
  label: string;
}) {
  const cls =
    tone === "ok"
      ? "bg-foreground/10 text-foreground"
      : tone === "warning"
        ? "bg-status-warning/15 text-status-warning"
        : tone === "danger"
          ? "bg-status-danger/15 text-status-danger"
          : "bg-background text-muted";
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {label}
    </span>
  );
}

function MetricCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: number;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1.5 text-xl font-semibold tracking-tight tabular-nums text-foreground">
        {value.toLocaleString()}
      </div>
      {hint && <div className="mt-1 text-[11px] text-subtle">{hint}</div>}
    </div>
  );
}

function PlaceholderPanel({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-surface px-6 py-16 text-center">
      {icon}
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-muted">
        {description}
      </p>
    </div>
  );
}

function formatSyncSummary(summary: Record<string, unknown>): string {
  const entries = Object.entries(summary);
  if (entries.length === 0) return "—";
  return entries
    .map(([key, val]) => {
      if (val && typeof val === "object") {
        return `${key}: ${JSON.stringify(val)}`;
      }
      return `${key}: ${String(val)}`;
    })
    .join(" · ");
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
            className="rounded-full bg-surface px-3 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !overview ? (
        <div
          role="status"
          aria-label="正在加载后台概览"
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-xl bg-surface"
            />
          ))}
        </div>
      ) : overview ? (
        <>
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-foreground">
                服务健康与运行状态
              </h2>
              <span className="text-xs tabular-nums text-subtle">
                最近检查：{formatDateTime(overview.checkedAt)}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Database
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Neon Postgres</span>
                  </div>
                  <StatusPill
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
                <div className="mt-2.5 text-sm font-medium tabular-nums text-foreground">
                  {overview.services.db.latencyMs !== null
                    ? `${overview.services.db.latencyMs} ms`
                    : "—"}
                </div>
                {overview.services.db.error && (
                  <p className="mt-1 truncate text-[11px] text-status-danger">
                    {overview.services.db.error}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Server
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Upstash Redis</span>
                  </div>
                  <StatusPill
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
                <div className="mt-2.5 text-sm font-medium tabular-nums text-foreground">
                  {overview.services.redis.latencyMs !== null
                    ? `${overview.services.redis.latencyMs} ms`
                    : "—"}
                </div>
                {overview.services.redis.error && (
                  <p className="mt-1 truncate text-[11px] text-status-danger">
                    {overview.services.redis.error}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <Mail
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Resend 邮件</span>
                  </div>
                  <StatusPill
                    tone={overview.services.emailEnabled ? "ok" : "neutral"}
                    label={
                      overview.services.emailEnabled ? "已启用" : "未启用"
                    }
                  />
                </div>
                <div className="mt-2.5 text-xs text-muted">
                  {overview.services.emailEnabled
                    ? "支持邮箱绑定与找回密码"
                    : "未配置发信环境变量"}
                </div>
              </div>

              <div className="rounded-xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-muted">
                    <UserCheck
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>开放注册</span>
                  </div>
                  <StatusPill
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
                <div className="mt-2.5 text-xs text-muted">
                  {overview.services.registrationPaused
                    ? "当前禁止新成员注册"
                    : "允许新成员自由注册"}
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-medium text-foreground">
              成员、互动与目录指标
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              <MetricCard
                label="成员总数"
                value={overview.metrics.usersTotal}
              />
              <MetricCard
                label="今日新增 (UTC+8)"
                value={overview.metrics.usersToday}
              />
              <MetricCard
                label="已停用成员"
                value={overview.metrics.usersDisabled}
              />
              <MetricCard
                label="已验证邮箱"
                value={overview.metrics.usersVerifiedEmail}
              />
              <MetricCard
                label="有效会话"
                value={overview.metrics.activeSessions}
              />
              <MetricCard
                label="收藏总数"
                value={overview.metrics.bookmarksTotal}
              />
              <MetricCard
                label="点赞总数"
                value={overview.metrics.likesTotal}
              />
              <MetricCard
                label="观看历史记录"
                value={overview.metrics.viewHistoryTotal}
              />
              <MetricCard
                label="可展示图集"
                value={overview.metrics.galleriesDisplayable}
              />
              <MetricCard
                label="已富化图集"
                value={overview.metrics.galleriesEnriched}
              />
              <MetricCard
                label="已屏蔽图集"
                value={overview.metrics.galleriesHidden}
              />
              <MetricCard label="全量标签" value={overview.metrics.tagsTotal} />
            </div>
          </section>

          <section className="space-y-3">
            <h2 className="text-sm font-medium text-foreground">
              目录同步状态（sync_state）
            </h2>
            {overview.syncStates.length === 0 ? (
              <div className="rounded-xl border border-border bg-surface px-4 py-8 text-center text-xs text-muted">
                暂无同步游标记录
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border bg-surface">
                <table className="w-full min-w-[640px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted">
                      <th className="px-4 py-2.5 font-medium">状态键</th>
                      <th className="px-4 py-2.5 font-medium">更新时间</th>
                      <th className="px-4 py-2.5 font-medium">摘要</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.syncStates.map((item) => (
                      <tr
                        key={item.key}
                        className="border-b border-border/60 last:border-b-0"
                      >
                        <td className="px-4 py-2.5 font-mono text-foreground">
                          {item.key}
                        </td>
                        <td className="px-4 py-2.5 tabular-nums text-muted">
                          {formatDateTime(item.updatedAt)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] tabular-nums text-muted">
                          {formatSyncSummary(item.summary)}
                        </td>
                      </tr>
                    ))}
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
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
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
              className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={loading || !auditLogs.has_next}
              onClick={() => onPageChange(auditLogs.next_offset)}
              className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
            >
              下一页
            </button>
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-status-danger/30 bg-status-danger/10 px-4 py-3 text-xs text-status-danger"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-full bg-surface px-3 py-1 text-xs font-medium text-foreground hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {loading && !auditLogs ? (
        <div
          role="status"
          aria-label="正在加载操作日志"
          className="space-y-2"
        >
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-12 animate-pulse rounded-xl bg-surface" />
          ))}
        </div>
      ) : auditLogs && auditLogs.items.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface px-4 py-14 text-center text-xs text-muted">
          暂无后台操作日志
        </div>
      ) : auditLogs ? (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full min-w-[720px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted">
                <th className="px-4 py-2.5 font-medium">时间</th>
                <th className="px-4 py-2.5 font-medium">操作人</th>
                <th className="px-4 py-2.5 font-medium">动作</th>
                <th className="px-4 py-2.5 font-medium">目标</th>
                <th className="px-4 py-2.5 font-medium">摘要</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.items.map((log) => (
                <tr
                  key={log.id}
                  className="border-b border-border/60 last:border-b-0"
                >
                  <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-muted">
                    {formatDateTime(log.createdAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium text-foreground">
                    {log.actorUsername}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-muted">
                    {log.action}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-muted">
                    {log.targetId
                      ? `${log.targetType}#${log.targetId}`
                      : log.targetType}
                  </td>
                  <td className="px-4 py-2.5 text-foreground">{log.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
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

    const res = await fetchAdminJson<AdminOverviewResponse>(
      "/api/admin/overview",
      controller.signal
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

    const res = await fetchAdminJson<AdminAuditLogsResponse>(
      `/api/admin/audit-logs?limit=${AUDIT_PAGE_SIZE}&offset=${offset}`,
      controller.signal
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
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Shield
            className="h-5 w-5 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <h1 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            管理后台
          </h1>
          <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-muted">
            {activeUser.username}
          </span>
        </div>

        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={isRefreshing}
          className="inline-flex h-9 items-center gap-1.5 rounded-full bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:opacity-60"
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
        <div className="mb-4 border-b border-border/70 pb-1">
          <Tabs.List
            aria-label="管理后台栏目"
            className="flex min-w-0 items-center gap-5 overflow-x-auto whitespace-nowrap text-[13px] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {ADMIN_TABS.map((tab) => (
              <Tabs.Trigger
                key={tab}
                value={tab}
                className="relative py-2 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:bottom-0 data-[state=active]:after:h-[1.5px] data-[state=active]:after:bg-foreground"
              >
                {TAB_LABELS[tab]}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </div>

        {/* Tab 1: Overview */}
        <Tabs.Content value="overview" className="space-y-6 outline-none">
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
              <PlaceholderPanel
                icon={
                  <Users
                    className="mb-3 h-5 w-5 text-subtle"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                }
                title="成员与风控面板即将接入"
                description="此处将提供开放注册开关、成员状态筛选、强制全端下线、封禁并回滚点赞以及账号清理功能。"
              />
            ))}
        </Tabs.Content>

        {/* Tab 3: Catalog & Popular */}
        <Tabs.Content value="catalog" className="outline-none">
          {activeTab === "catalog" &&
            (catalogSlot ?? (
              <PlaceholderPanel
                icon={
                  <Activity
                    className="mb-3 h-5 w-5 text-subtle"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                }
                title="内容与榜单管理即将接入"
                description="此处将提供图集索引搜索、元数据刷新、站内屏蔽与恢复展示，以及热门榜单巡检与赞数校准功能。"
              />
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
