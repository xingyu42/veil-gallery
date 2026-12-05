"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import {
  Ban,
  CheckCircle2,
  Loader2,
  LogOut,
  Search,
  Trash2,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  ADMIN_USER_FILTERS,
  type AdminUserFilter,
  type AdminUserSummary,
  type AdminUsersResponse,
} from "@/lib/account-types";
import { useAuth } from "./AuthProvider";

const MEMBERS_PAGE_SIZE = 24;

const FILTER_LABELS: Record<AdminUserFilter, string> = {
  all: "全部",
  disabled: "已停用",
  verified: "已绑邮箱",
};

export interface AdminMembersTabProps {
  currentAdminId?: number;
  refreshSignal?: number;
}

function formatDateTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso || "—";
  // Deterministic UTC+8 string prevents SSR/client timezone hydration mismatches.
  return new Date(ms + 8 * 3_600_000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

async function requestAdminJson<T>(
  url: string,
  init: RequestInit = {}
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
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
    return { ok: false, error: ACCOUNT_UNAVAILABLE_MESSAGE };
  }
}

function MemberBadge({
  tone,
  label,
}: {
  tone: "admin" | "normal" | "disabled" | "neutral";
  label: string;
}) {
  const cls =
    tone === "admin"
      ? "bg-foreground/15 text-foreground"
      : tone === "normal"
        ? "bg-foreground/10 text-foreground"
        : tone === "disabled"
          ? "bg-status-danger/15 text-status-danger"
          : "bg-background text-muted";
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {label}
    </span>
  );
}

export function BanMemberDialog({
  member,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  member: AdminUserSummary | null;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (payload: { reason: string; rollbackLikes: boolean }) => void;
}) {
  const [reason, setReason] = useState("");
  const [rollbackLikes, setRollbackLikes] = useState(true);
  const reasonId = useId();
  const rollbackCheckId = useId();

  useEffect(() => {
    if (member) {
      setReason("");
      setRollbackLikes(true);
    }
  }, [member]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || !member) return;
    onConfirm({ reason: reason.trim(), rollbackLikes });
  };

  return (
    <Dialog.Root
      open={member !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                停用成员账号
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                停用成员{" "}
                <span className="font-medium text-foreground">
                  {member?.username ?? ""}
                </span>{" "}
                后，将立即退出其所有在线设备并禁止重新登录。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭窗口"
                disabled={submitting}
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground disabled:opacity-60"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
            <div>
              <label
                htmlFor={reasonId}
                className="mb-1.5 block text-xs font-medium text-muted"
              >
                停用原因（可选）
              </label>
              <input
                id={reasonId}
                name="reason"
                type="text"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="例如：异常批量注册或刷赞"
                disabled={submitting}
                className="h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover disabled:opacity-60"
              />
            </div>

            <label
              htmlFor={rollbackCheckId}
              className="flex cursor-pointer items-start gap-2 rounded-lg bg-surface px-3 py-2.5 text-xs leading-relaxed text-foreground"
            >
              <input
                id={rollbackCheckId}
                type="checkbox"
                checked={rollbackLikes}
                disabled={submitting}
                onChange={(e) => setRollbackLikes(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-current"
              />
              <span>一并撤销该账号的公开点赞并扣减榜单热度</span>
            </label>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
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
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 rounded-full bg-status-danger/15 px-4 py-2 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
              >
                {submitting && (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                )}
                <span>确认停用</span>
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function DeleteMemberDialog({
  member,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  member: AdminUserSummary | null;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog.Root
      open={member !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                永久删除成员账号
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                此操作不可撤销。将永久删除成员{" "}
                <span className="font-medium text-foreground">
                  {member?.username ?? ""}
                </span>{" "}
                的账号及全部收藏、观看历史、在线会话，并撤销该账号的公开点赞与榜单热度贡献。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭窗口"
                disabled={submitting}
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground disabled:opacity-60"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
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
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              )}
              <span>确认删除</span>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function AdminMembersList({
  data,
  offset,
  pageSize,
  loading,
  error,
  selfId,
  pendingUserId,
  onRetry,
  onPageChange,
  onForceLogout,
  onOpenBan,
  onUnban,
  onOpenDelete,
}: {
  data: AdminUsersResponse | null;
  offset: number;
  pageSize: number;
  loading: boolean;
  error: string | null;
  selfId: number | null;
  pendingUserId: number | null;
  onRetry: () => void;
  onPageChange: (nextOffset: number) => void;
  onForceLogout: (member: AdminUserSummary) => void;
  onOpenBan: (member: AdminUserSummary) => void;
  onUnban: (member: AdminUserSummary) => void;
  onOpenDelete: (member: AdminUserSummary) => void;
}) {
  if (error && !data) {
    return (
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
    );
  }

  if (loading && !data) {
    return (
      <div
        role="status"
        aria-label="正在加载成员列表"
        className="space-y-2.5"
      >
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="h-20 animate-pulse rounded-xl bg-surface" />
        ))}
      </div>
    );
  }

  if (!data) {
    return null;
  }

  return (
    <div className="space-y-3">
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

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-muted">
          <Users className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span className="tabular-nums">
            共 {data.total.toLocaleString()} 位成员
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading || offset <= 0}
            onClick={() => onPageChange(Math.max(0, offset - pageSize))}
            className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            上一页
          </button>
          <button
            type="button"
            disabled={loading || !data.has_next}
            onClick={() => onPageChange(data.next_offset)}
            className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            下一页
          </button>
        </div>
      </div>

      {data.items.length === 0 ? (
        <div className="rounded-xl border border-border bg-surface px-4 py-14 text-center text-xs text-muted">
          没有符合条件的成员账号
        </div>
      ) : (
        <div className="divide-y divide-border/60 rounded-xl border border-border bg-surface">
          {data.items.map((member) => {
            const isSelf = selfId !== null && member.id === selfId;
            const isProtected = isSelf || member.role === "admin";
            const isPending = pendingUserId === member.id;
            const isDisabled = member.disabledAt !== null;

            return (
              <div
                key={member.id}
                className="flex flex-col gap-3 px-4 py-3.5 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {member.username}
                    </span>
                    <MemberBadge
                      tone={member.role === "admin" ? "admin" : "neutral"}
                      label={member.role === "admin" ? "管理员" : "成员"}
                    />
                    <MemberBadge
                      tone={isDisabled ? "disabled" : "normal"}
                      label={isDisabled ? "已停用" : "正常"}
                    />
                    {isSelf && <MemberBadge tone="neutral" label="当前账号" />}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                    <span className="font-mono text-[11px]">
                      {member.hasEmail && member.emailMasked
                        ? member.emailMasked
                        : "未绑定邮箱"}
                    </span>
                    <span className="tabular-nums text-subtle">
                      注册 {formatDateTime(member.createdAt)}
                    </span>
                    {isDisabled && member.disabledReason && (
                      <span className="text-status-danger">
                        停用原因：{member.disabledReason}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 lg:justify-end">
                  <div className="flex items-center gap-3 text-xs tabular-nums text-muted">
                    <span>
                      收藏{" "}
                      <strong className="font-medium text-foreground">
                        {member.bookmarkCount.toLocaleString()}
                      </strong>
                    </span>
                    <span>
                      点赞{" "}
                      <strong className="font-medium text-foreground">
                        {member.likeCount.toLocaleString()}
                      </strong>
                    </span>
                    <span>
                      在线会话{" "}
                      <strong className="font-medium text-foreground">
                        {member.activeSessionCount.toLocaleString()}
                      </strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isSelf || isPending}
                      onClick={() => onForceLogout(member)}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-background px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
                    >
                      <LogOut
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>强退</span>
                    </button>

                    {isDisabled ? (
                      <button
                        type="button"
                        disabled={isProtected || isPending}
                        onClick={() => onUnban(member)}
                        className="inline-flex h-8 items-center gap-1 rounded-full bg-background px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
                      >
                        <UserCheck
                          className="h-3 w-3"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>解封</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isProtected || isPending}
                        onClick={() => onOpenBan(member)}
                        className="inline-flex h-8 items-center gap-1 rounded-full bg-background px-3 text-xs font-medium text-status-warning transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
                      >
                        <Ban
                          className="h-3 w-3"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>停用</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={isProtected || isPending}
                      onClick={() => onOpenDelete(member)}
                      className="inline-flex h-8 items-center gap-1 rounded-full bg-status-danger/10 px-3 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/20 disabled:opacity-40"
                    >
                      <Trash2
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>删除</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function AdminMembersTab({
  currentAdminId,
  refreshSignal = 0,
}: AdminMembersTabProps) {
  const { user: authUser } = useAuth();
  const selfId = currentAdminId ?? authUser?.id ?? null;

  const regSwitchId = useId();
  const searchInputId = useId();

  const [registrationPaused, setRegistrationPaused] = useState(false);
  const [regLoaded, setRegLoaded] = useState(false);
  const [regPending, setRegPending] = useState(false);

  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [filter, setFilter] = useState<AdminUserFilter>("all");
  const [offset, setOffset] = useState(0);

  const [usersData, setUsersData] = useState<AdminUsersResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [pendingUserId, setPendingUserId] = useState<number | null>(null);

  const [banTarget, setBanTarget] = useState<AdminUserSummary | null>(null);
  const [banSubmitting, setBanSubmitting] = useState(false);
  const [banError, setBanError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(
    null
  );
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const usersAbortRef = useRef<AbortController | null>(null);
  const regAbortRef = useRef<AbortController | null>(null);

  const loadRegistrationSetting = useCallback(async () => {
    regAbortRef.current?.abort();
    const controller = new AbortController();
    regAbortRef.current = controller;

    const res = await requestAdminJson<{ registrationPaused?: boolean }>(
      "/api/admin/settings/registration",
      { method: "GET", signal: controller.signal }
    );
    if (controller.signal.aborted) return;

    if (res.ok) {
      setRegistrationPaused(Boolean(res.data.registrationPaused));
    }
    setRegLoaded(true);
  }, []);

  const loadUsers = useCallback(
    async (nextQuery: string, nextFilter: AdminUserFilter, nextOffset: number) => {
      usersAbortRef.current?.abort();
      const controller = new AbortController();
      usersAbortRef.current = controller;

      setUsersLoading(true);
      setUsersError(null);

      const params = new URLSearchParams({
        filter: nextFilter,
        limit: String(MEMBERS_PAGE_SIZE),
        offset: String(nextOffset),
      });
      if (nextQuery) {
        params.set("q", nextQuery);
      }

      const res = await requestAdminJson<AdminUsersResponse>(
        `/api/admin/users?${params.toString()}`,
        { method: "GET", signal: controller.signal }
      );
      if (controller.signal.aborted) return;

      setUsersLoading(false);
      if (!res.ok) {
        if (res.error) setUsersError(res.error);
        return;
      }
      setUsersData(res.data);
      setOffset(nextOffset);
    },
    []
  );

  useEffect(() => {
    void loadRegistrationSetting();
  }, [loadRegistrationSetting, refreshSignal]);

  useEffect(() => {
    void loadUsers(appliedQuery, filter, offset);
  }, [appliedQuery, filter, loadUsers, offset, refreshSignal]);

  useEffect(() => {
    return () => {
      regAbortRef.current?.abort();
      usersAbortRef.current?.abort();
    };
  }, []);

  const handleToggleRegistration = async (paused: boolean) => {
    if (regPending) return;
    const previous = registrationPaused;
    setRegistrationPaused(paused);
    setRegPending(true);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await requestAdminJson<{
        ok?: boolean;
        registrationPaused?: boolean;
      }>("/api/admin/settings/registration", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused }),
      });

      if (!res.ok) {
        setRegistrationPaused(previous);
        setActionError(res.error);
        return;
      }

      const nextPaused =
        typeof res.data.registrationPaused === "boolean"
          ? res.data.registrationPaused
          : paused;
      setRegistrationPaused(nextPaused);
      setActionNotice(
        nextPaused ? "已暂停新用户注册" : "已恢复开放新用户注册"
      );
    } finally {
      setRegPending(false);
    }
  };

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setOffset(0);
    setAppliedQuery(searchInput.trim());
  };

  const handleClearSearch = () => {
    setSearchInput("");
    setOffset(0);
    setAppliedQuery("");
  };

  const handleFilterChange = (nextFilter: AdminUserFilter) => {
    setFilter(nextFilter);
    setOffset(0);
  };

  const handleForceLogout = async (member: AdminUserSummary) => {
    if (pendingUserId !== null) return;
    setPendingUserId(member.id);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await requestAdminJson<{ ok?: boolean }>(
        `/api/admin/users/${member.id}/logout`,
        { method: "POST" }
      );
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      setUsersData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((item) =>
                item.id === member.id
                  ? { ...item, activeSessionCount: 0 }
                  : item
              ),
            }
          : prev
      );
      setActionNotice(`已强制 ${member.username} 全端下线`);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleConfirmBan = async (payload: {
    reason: string;
    rollbackLikes: boolean;
  }) => {
    if (!banTarget || banSubmitting) return;
    setBanSubmitting(true);
    setBanError(null);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await requestAdminJson<{
        ok?: boolean;
        revokedLikesCount?: number;
      }>(`/api/admin/users/${banTarget.id}/ban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: payload.reason || undefined,
          rollbackLikes: payload.rollbackLikes,
        }),
      });
      if (!res.ok) {
        setBanError(res.error);
        return;
      }

      const targetName = banTarget.username;
      const revokedCount = Number(res.data.revokedLikesCount ?? 0);
      setBanTarget(null);
      setActionNotice(
        payload.rollbackLikes && revokedCount > 0
          ? `已停用 ${targetName} 并撤销 ${revokedCount} 条公开点赞`
          : `已停用 ${targetName}`
      );
      await loadUsers(appliedQuery, filter, offset);
    } finally {
      setBanSubmitting(false);
    }
  };

  const handleUnban = async (member: AdminUserSummary) => {
    if (pendingUserId !== null) return;
    setPendingUserId(member.id);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await requestAdminJson<{ ok?: boolean }>(
        `/api/admin/users/${member.id}/unban`,
        { method: "POST" }
      );
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      setActionNotice(`已解封 ${member.username}`);
      await loadUsers(appliedQuery, filter, offset);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteSubmitting) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    setActionError(null);
    setActionNotice(null);

    try {
      const res = await requestAdminJson<{ ok?: boolean }>(
        `/api/admin/users/${deleteTarget.id}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        setDeleteError(res.error);
        return;
      }

      const targetName = deleteTarget.username;
      setDeleteTarget(null);
      setActionNotice(`已永久删除成员 ${targetName}`);
      const nextOffset =
        usersData && usersData.items.length <= 1 && offset > 0
          ? Math.max(0, offset - MEMBERS_PAGE_SIZE)
          : offset;
      await loadUsers(appliedQuery, filter, nextOffset);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Open-registration switch bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2.5">
            <Switch.Root
              id={regSwitchId}
              checked={registrationPaused}
              disabled={!regLoaded || regPending}
              onCheckedChange={(checked) => {
                void handleToggleRegistration(checked);
              }}
              className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-border bg-background transition-colors duration-150 ease-[var(--ease-out)] data-[state=checked]:border-transparent data-[state=checked]:bg-accent disabled:opacity-60"
            >
              <Switch.Thumb className="pointer-events-none block h-4 w-4 translate-x-0.5 rounded-full bg-foreground transition-transform duration-150 ease-[var(--ease-out)] data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-accent-foreground" />
            </Switch.Root>
            <label
              htmlFor={regSwitchId}
              className="cursor-pointer select-none text-xs font-medium text-foreground"
            >
              暂停新用户注册
            </label>
          </div>

          <MemberBadge
            tone={registrationPaused ? "disabled" : "normal"}
            label={
              !regLoaded
                ? "读取中"
                : registrationPaused
                  ? "已暂停"
                  : "开放中"
            }
          />
        </div>

        <p className="text-xs text-muted">
          {registrationPaused
            ? "当前已暂停新用户注册，仅允许已有成员登录"
            : "当前允许游客注册新成员账号"}
        </p>
      </div>

      {/* Inline status / error banners */}
      {actionNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-2.5 text-xs text-foreground"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2
              className="h-3.5 w-3.5 shrink-0 text-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>{actionNotice}</span>
          </div>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setActionNotice(null)}
            className="rounded-full p-1 text-muted hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger"
        >
          <span>{actionError}</span>
          <button
            type="button"
            aria-label="关闭错误提示"
            onClick={() => setActionError(null)}
            className="rounded-full p-1 hover:opacity-80"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Search + filter toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="成员状态筛选">
          {ADMIN_USER_FILTERS.map((key) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => handleFilterChange(key)}
                className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                  active
                    ? "bg-accent text-accent-foreground"
                    : "bg-surface text-muted hover:bg-surface-hover hover:text-foreground"
                }`}
              >
                {FILTER_LABELS[key]}
              </button>
            );
          })}
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="flex w-full items-center gap-2 sm:w-auto sm:min-w-[300px]"
        >
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <input
              id={searchInputId}
              type="search"
              aria-label="搜索成员"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索用户名或邮箱…"
              className="h-9 w-full rounded-full border border-border bg-surface pl-9 pr-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover"
            />
          </div>
          <button
            type="submit"
            className="h-9 shrink-0 rounded-full bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            搜索
          </button>
          {(searchInput || appliedQuery) && (
            <button
              type="button"
              onClick={handleClearSearch}
              className="h-9 shrink-0 rounded-full bg-surface px-3 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
            >
              重置
            </button>
          )}
        </form>
      </div>

      {/* Member list + paging */}
      <AdminMembersList
        data={usersData}
        offset={offset}
        pageSize={MEMBERS_PAGE_SIZE}
        loading={usersLoading}
        error={usersError}
        selfId={selfId}
        pendingUserId={pendingUserId}
        onRetry={() => void loadUsers(appliedQuery, filter, offset)}
        onPageChange={(nextOffset) => setOffset(nextOffset)}
        onForceLogout={(member) => void handleForceLogout(member)}
        onOpenBan={(member) => {
          setBanError(null);
          setBanTarget(member);
        }}
        onUnban={(member) => void handleUnban(member)}
        onOpenDelete={(member) => {
          setDeleteError(null);
          setDeleteTarget(member);
        }}
      />

      <BanMemberDialog
        member={banTarget}
        submitting={banSubmitting}
        error={banError}
        onClose={() => {
          setBanTarget(null);
          setBanError(null);
        }}
        onConfirm={(payload) => void handleConfirmBan(payload)}
      />

      <DeleteMemberDialog
        member={deleteTarget}
        submitting={deleteSubmitting}
        error={deleteError}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
