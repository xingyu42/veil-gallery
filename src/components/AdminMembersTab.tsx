"use client";

import * as Switch from "@radix-ui/react-switch";
import {
  Loader2,
  Search,
  Users,
} from "lucide-react";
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
import {
  ADMIN_USER_FILTERS,
  type AdminUserFilter,
  type AdminUserSummary,
  type AdminUsersResponse,
} from "@/lib/account-types";
import {
  formatBatchSummary,
  formatUtc8DateTime,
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
import { useAuth } from "./AuthProvider";
import ModalDialog, { ModalDialogClose } from "./ModalDialog";

const MEMBERS_PAGE_SIZE = 24;

const FILTER_LABELS: Record<AdminUserFilter, string> = {
  all: "全部",
  disabled: "已停用",
  verified: "已绑邮箱",
};

export interface AdminMembersTabProps {
  currentAdminId?: number;
  refreshSignal?: number;
  initialFilter?: AdminUserFilter;
  onFilterChange?: (filter: AdminUserFilter) => void;
}

/**
 * Partition selected members for batch force-logout while strictly excluding the active admin self account.
 */
export function partitionBatchForceLogoutTargets(
  members: readonly AdminUserSummary[],
  selectedIds: ReadonlySet<number>,
  selfId: number | null
): {
  eligible: AdminUserSummary[];
  skippedSelf: number;
} {
  const eligible: AdminUserSummary[] = [];
  let skippedSelf = 0;

  for (const member of members) {
    if (!selectedIds.has(member.id)) continue;
    if (selfId !== null && member.id === selfId) {
      skippedSelf += 1;
      continue;
    }
    eligible.push(member);
  }

  return { eligible, skippedSelf };
}

/**
 * Partition selected members for batch ban while strictly protecting self and all admin accounts.
 */
export function partitionBatchBanTargets(
  members: readonly AdminUserSummary[],
  selectedIds: ReadonlySet<number>,
  selfId: number | null
): {
  eligible: AdminUserSummary[];
  skippedProtected: number;
  skippedAlreadyDisabled: number;
} {
  const eligible: AdminUserSummary[] = [];
  let skippedProtected = 0;
  let skippedAlreadyDisabled = 0;

  for (const member of members) {
    if (!selectedIds.has(member.id)) continue;
    if ((selfId !== null && member.id === selfId) || member.role === "admin") {
      skippedProtected += 1;
      continue;
    }
    if (member.disabledAt !== null) {
      skippedAlreadyDisabled += 1;
      continue;
    }
    eligible.push(member);
  }

  return { eligible, skippedProtected, skippedAlreadyDisabled };
}

export function AdminBatchForceLogoutDialog({
  open,
  targets,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  targets: readonly AdminUserSummary[];
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const previewNames = targets.slice(0, 5).map((item) => item.username);
  const remainingCount = Math.max(0, targets.length - previewNames.length);

  return (
    <ModalDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
      title={`批量强制下线 ${targets.length} 位成员`}
      description="确认后将撤销所选账号的所有在线会话并要求重新登录，每条实际变更都会留存操作审计日志。"
      variant="admin"
      closeDisabled={submitting}
    >
      {previewNames.length > 0 && (
        <div className="mt-3 rounded-md border border-border bg-surface px-3 py-2 text-xs text-foreground">
          <div className="flex flex-wrap items-center gap-1.5">
            {previewNames.map((name) => (
              <span
                key={name}
                className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px]"
              >
                {name}
              </span>
            ))}
            {remainingCount > 0 && (
              <span className="tabular-nums text-muted">
                等共 {targets.length} 位成员
              </span>
            )}
          </div>
        </div>
      )}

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
          disabled={submitting || targets.length === 0}
          onClick={onConfirm}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-accent px-3.5 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 disabled:opacity-60"
        >
          {submitting && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          )}
          <span>确认批量强退</span>
        </button>
      </div>
    </ModalDialog>
  );
}

export function AdminBatchBanMembersDialog({
  open,
  targets,
  skippedProtected,
  skippedAlreadyDisabled,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  targets: readonly AdminUserSummary[];
  skippedProtected: number;
  skippedAlreadyDisabled: number;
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
    if (open) {
      setReason("");
      setRollbackLikes(true);
    }
  }, [open]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting || targets.length === 0) return;
    onConfirm({ reason: reason.trim(), rollbackLikes });
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !submitting) onClose();
      }}
      title={`批量停用 ${targets.length} 位成员`}
      description="停用后将立即退出所选普通成员的所有在线设备并禁止重新登录，每条实际变更都会写入操作审计日志。"
      variant="admin"
      closeDisabled={submitting}
    >
      {(skippedProtected > 0 || skippedAlreadyDisabled > 0) && (
        <div className="mt-3 space-y-1 rounded-md border border-border bg-surface px-3 py-2 text-xs tabular-nums text-muted">
          {skippedProtected > 0 && (
            <p>已自动跳过 {skippedProtected} 位受保护的管理员账号。</p>
          )}
          {skippedAlreadyDisabled > 0 && (
            <p>已自动跳过 {skippedAlreadyDisabled} 位已停用账号。</p>
          )}
        </div>
      )}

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
            name="batchBanReason"
            type="text"
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如：批量清理异常注册或刷赞账号"
            disabled={submitting}
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:border-foreground/20 focus:border-foreground/30 disabled:opacity-60"
          />
        </div>

        <label
          htmlFor={rollbackCheckId}
          className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-surface/60 px-3 py-2.5 text-xs leading-relaxed text-foreground"
        >
          <input
            id={rollbackCheckId}
            type="checkbox"
            checked={rollbackLikes}
            disabled={submitting}
            onChange={(e) => setRollbackLikes(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-current"
          />
          <span>一并撤销所选账号的公开点赞并扣减榜单热度</span>
        </label>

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
            disabled={submitting || targets.length === 0}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger/15 px-3.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
          >
            {submitting && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin"
                aria-hidden="true"
              />
            )}
            <span>确认批量停用</span>
          </button>
        </div>
      </form>
    </ModalDialog>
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
    <ModalDialog
      open={member !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      title="停用成员账号"
      description={
        <>
          停用成员{" "}
          <span className="font-medium text-foreground">
            {member?.username ?? ""}
          </span>{" "}
          后，将立即退出其所有在线设备并禁止重新登录。
        </>
      }
      variant="admin"
      closeDisabled={submitting}
    >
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
            className="h-9 w-full rounded-md border border-border bg-background px-3 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:border-foreground/20 focus:border-foreground/30 disabled:opacity-60"
          />
        </div>

        <label
          htmlFor={rollbackCheckId}
          className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-surface/60 px-3 py-2.5 text-xs leading-relaxed text-foreground"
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
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-status-danger/30 bg-status-danger/15 px-3.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-60"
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
    </ModalDialog>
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
    <ModalDialog
      open={member !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      title="永久删除成员账号"
      description={
        <>
          此操作不可撤销。将永久删除成员{" "}
          <span className="font-medium text-foreground">
            {member?.username ?? ""}
          </span>{" "}
          的账号及全部收藏、观看历史、在线会话，并撤销该账号的公开点赞与榜单热度贡献。
        </>
      }
      variant="admin"
      closeDisabled={submitting}
    >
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
            <Loader2
              className="h-3.5 w-3.5 animate-spin"
              aria-hidden="true"
            />
          )}
          <span>确认删除</span>
        </button>
      </div>
    </ModalDialog>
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
  embedded = false,
  selectedIds,
  allSelected = false,
  someSelected = false,
  batchBusy = false,
  onToggleItem,
  onToggleAll,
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
  embedded?: boolean;
  selectedIds?: ReadonlySet<number>;
  allSelected?: boolean;
  someSelected?: boolean;
  batchBusy?: boolean;
  onToggleItem?: (memberId: number, shiftKey: boolean) => void;
  onToggleAll?: () => void;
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
        className={
          embedded
            ? "flex items-center justify-between gap-3 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger sm:px-6"
            : "flex items-center justify-between gap-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-4 py-3 text-xs text-status-danger"
        }
      >
        <span>{error}</span>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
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
        className={
          embedded
            ? "divide-y divide-border/60"
            : "divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-surface"
        }
      >
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6"
          >
            <div className="flex items-center gap-3">
              <div className="h-8 w-8 animate-pulse rounded-full bg-surface" />
              <div className="space-y-1.5">
                <div className="h-3.5 w-32 animate-pulse rounded bg-surface" />
                <div className="h-2.5 w-24 animate-pulse rounded bg-surface/70" />
              </div>
            </div>
            <div className="h-7 w-[136px] animate-pulse rounded-md bg-surface" />
          </div>
        ))}
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const content = (
    <>
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-xs text-status-danger sm:px-6"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
          >
            重试
          </button>
        </div>
      )}

      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2 text-xs text-muted">
            <Users className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span className="tabular-nums">
              共 {data.total.toLocaleString()} 位成员
            </span>
          </div>

          <div className="inline-flex h-8 divide-x divide-border overflow-hidden rounded-md border border-border bg-background">
            <button
              type="button"
              disabled={loading || offset <= 0}
              onClick={() => onPageChange(Math.max(0, offset - pageSize))}
              className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:-outline-offset-2 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={loading || !data.has_next}
              onClick={() => onPageChange(data.next_offset)}
              className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:-outline-offset-2 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      )}

      {data.items.length === 0 ? (
        <div className="px-4 py-12 text-center text-xs text-muted sm:px-6">
          没有符合条件的成员账号
        </div>
      ) : (
        <AdminStickyTableWrap surface={embedded ? "background" : "surface"}>
          <table className="w-full min-w-[960px] table-fixed border-separate border-spacing-0 text-left text-xs [&_tbody_tr:not(:last-child)_td]:border-b [&_tbody_tr:not(:last-child)_td]:border-border/60 [&_thead_th]:border-b [&_thead_th]:border-border">
            <colgroup>
              <col className="w-[44px]" />
              <col />
              <col className="w-[132px]" />
              <col className="w-[72px]" />
              <col className="w-[72px]" />
              <col className="w-[88px]" />
              <col className="w-[184px]" />
              <col className="w-[164px] sm:w-[172px]" />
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
                    aria-label="全选当前页成员"
                    disabled={
                      batchBusy ||
                      data.items.every(
                        (item) => selfId !== null && item.id === selfId
                      )
                    }
                    onChange={() => onToggleAll?.()}
                    className="h-3.5 w-3.5 align-middle accent-current disabled:opacity-40"
                  />
                </th>
                <th className="px-2.5 py-2.5 font-medium">成员</th>
                <th className="px-3 py-2.5 font-medium">状态</th>
                <th className="px-3 py-2.5 text-right font-medium">收藏</th>
                <th className="px-3 py-2.5 text-right font-medium">点赞</th>
                <th className="px-3 py-2.5 text-right font-medium">在线会话</th>
                <th className="py-2.5 pl-5 pr-3 font-medium">注册时间</th>
                <th className="admin-sticky-action-cell sticky right-0 py-2.5 pl-3 pr-4 text-left font-medium sm:pr-6">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((member) => {
                const isSelf = selfId !== null && member.id === selfId;
                const isAdminRole = member.role === "admin";
                const isPending = batchBusy || pendingUserId === member.id;
                const isDisabled = member.disabledAt !== null;
                const isSelected = !isSelf && (selectedIds?.has(member.id) ?? false);
                const avatarInitial =
                  member.username.trim().slice(0, 1).toUpperCase() || "?";

                return (
                  <tr
                    key={member.id}
                    data-selected={isSelected ? "true" : undefined}
                    className="admin-sticky-row"
                  >
                    <td className="py-2.5 pl-4 pr-1 text-center align-middle sm:pl-6">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={batchBusy || isSelf}
                        title={
                          isSelf ? "不能对自己执行批量操作" : undefined
                        }
                        aria-label={
                          isSelf
                            ? `${member.username}（当前账号不可选）`
                            : `选择成员 ${member.username}`
                        }
                        onMouseDown={preventShiftTextSelection}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isSelf) return;
                          onToggleItem?.(member.id, e.shiftKey);
                        }}
                        onChange={() => {}}
                        className="h-3.5 w-3.5 align-middle accent-current disabled:cursor-not-allowed disabled:opacity-35"
                      />
                    </td>
                    <td className="px-2.5 py-2.5 align-middle">
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          aria-hidden="true"
                          className={`flex h-8 w-8 shrink-0 select-none items-center justify-center rounded-full border font-mono text-xs font-medium ${
                            isAdminRole
                              ? "border-foreground/25 bg-foreground/10 text-foreground"
                              : "border-border bg-surface text-muted"
                          }`}
                        >
                          {avatarInitial}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium leading-tight text-foreground">
                              {member.username}
                            </span>
                            {isAdminRole ? (
                              <span className="inline-flex h-[19px] shrink-0 items-center rounded bg-foreground px-1.5 text-[11px] font-medium leading-none text-background">
                                管理员
                              </span>
                            ) : (
                              <span className="inline-flex h-[19px] shrink-0 items-center rounded border border-border bg-surface px-1.5 text-[11px] leading-none text-muted">
                                成员
                              </span>
                            )}
                            {isSelf && (
                              <span className="inline-flex h-[19px] shrink-0 items-center rounded border border-border bg-background px-1.5 text-[11px] leading-none text-subtle">
                                当前账号
                              </span>
                            )}
                          </div>

                          <div className="mt-0.5 truncate leading-none">
                            {member.hasEmail && member.emailMasked ? (
                              <span className="font-mono text-[11px] text-muted">
                                {member.emailMasked}
                              </span>
                            ) : (
                              <span className="text-[11px] text-subtle">
                                未绑定邮箱
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-3 py-2.5 align-middle">
                      <div className="flex flex-col items-start gap-1">
                        <AdminStatusPill
                          tone={isDisabled ? "danger" : "ok"}
                          label={isDisabled ? "已停用" : "正常"}
                        />
                        {isDisabled && member.disabledReason && (
                          <span
                            title={member.disabledReason}
                            className="max-w-full truncate text-[11px] leading-tight text-status-danger"
                          >
                            {member.disabledReason}
                          </span>
                        )}
                      </div>
                    </td>

                    <td
                      className={`whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs tabular-nums ${
                        member.bookmarkCount > 0
                          ? "font-medium text-foreground"
                          : "text-subtle"
                      }`}
                    >
                      {member.bookmarkCount.toLocaleString()}
                    </td>

                    <td
                      className={`whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs tabular-nums ${
                        member.likeCount > 0
                          ? "font-medium text-foreground"
                          : "text-subtle"
                      }`}
                    >
                      {member.likeCount.toLocaleString()}
                    </td>

                    <td
                      className={`whitespace-nowrap px-3 py-2.5 text-right font-mono text-xs tabular-nums ${
                        member.activeSessionCount > 0
                          ? "font-medium text-foreground"
                          : "text-subtle"
                      }`}
                    >
                      {member.activeSessionCount.toLocaleString()}
                    </td>

                    <td className="whitespace-nowrap py-2.5 pl-5 pr-3 font-mono text-xs tabular-nums text-muted">
                      {formatUtc8DateTime(member.createdAt)}
                    </td>

                    <td className="admin-sticky-action-cell sticky right-0 whitespace-nowrap py-2.5 pl-3 pr-4 align-middle sm:pr-6">
                      {isSelf ? (
                        <span className="inline-flex h-7 w-[136px] select-none items-center justify-center rounded-md border border-border/60 bg-surface/60 text-xs text-subtle">
                          当前会话
                        </span>
                      ) : isAdminRole ? (
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => onForceLogout(member)}
                          className="inline-flex h-7 w-[136px] items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
                        >
                          强退
                        </button>
                      ) : (
                        <div
                          role="group"
                          aria-label={`${member.username} 账号操作`}
                          className="grid h-7 w-[136px] grid-cols-3 divide-x divide-border overflow-hidden rounded-md border border-border bg-background"
                        >
                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => onForceLogout(member)}
                            className="inline-flex items-center justify-center text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground focus-visible:-outline-offset-2 disabled:opacity-40"
                          >
                            强退
                          </button>

                          {isDisabled ? (
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() => onUnban(member)}
                              className="inline-flex items-center justify-center text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:-outline-offset-2 disabled:opacity-40"
                            >
                              解封
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() => onOpenBan(member)}
                              className="inline-flex items-center justify-center text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-warning/15 hover:text-status-warning focus-visible:-outline-offset-2 disabled:opacity-40"
                            >
                              停用
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isPending}
                            onClick={() => onOpenDelete(member)}
                            className="inline-flex items-center justify-center text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/15 hover:text-status-danger focus-visible:-outline-offset-2 disabled:opacity-40"
                          >
                            删除
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </AdminStickyTableWrap>
      )}
    </>
  );

  if (embedded) {
    return <div>{content}</div>;
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface">
      {content}
    </div>
  );
}

export default function AdminMembersTab({
  currentAdminId,
  refreshSignal = 0,
  initialFilter,
  onFilterChange,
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
  const [filter, setFilter] = useState<AdminUserFilter>(initialFilter ?? "all");
  const [offset, setOffset] = useState(0);

  const [usersData, setUsersData] = useState<AdminUsersResponse | null>(null);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);

  const [pendingUserId, setPendingUserId] = useState<number | null>(null);

  const [banTarget, setBanTarget] = useState<AdminUserSummary | null>(null);
  const [banSubmitting, setBanSubmitting] = useState(false);
  const [banError, setBanError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(
    null
  );
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [batchLogoutOpen, setBatchLogoutOpen] = useState(false);
  const [batchLogoutError, setBatchLogoutError] = useState<string | null>(null);
  const [batchBanOpen, setBatchBanOpen] = useState(false);
  const [batchBanError, setBatchBanError] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState<string | null>(
    null
  );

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
    if (initialFilter === undefined) return;
    setFilter((prev) => {
      if (prev === initialFilter) return prev;
      setOffset(0);
      return initialFilter;
    });
  }, [initialFilter]);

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
        toast.error(res.error || "更新注册开关失败");
        return;
      }

      const nextPaused =
        typeof res.data.registrationPaused === "boolean"
          ? res.data.registrationPaused
          : paused;
      setRegistrationPaused(nextPaused);
      toast.success(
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
    onFilterChange?.(nextFilter);
  };

  const handleForceLogout = async (member: AdminUserSummary) => {
    if (pendingUserId !== null || batchBusy) return;
    setPendingUserId(member.id);

    try {
      const res = await requestAdminJson<{ ok?: boolean }>(
        `/api/admin/users/${member.id}/logout`,
        { method: "POST" }
      );
      if (!res.ok) {
        toast.error(res.error || "强制下线失败");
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
      toast.success(`已强制 ${member.username} 全端下线`);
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
      toast.success(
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
    if (pendingUserId !== null || batchBusy) return;
    setPendingUserId(member.id);

    try {
      const res = await requestAdminJson<{ ok?: boolean }>(
        `/api/admin/users/${member.id}/unban`,
        { method: "POST" }
      );
      if (!res.ok) {
        toast.error(res.error || "解封操作失败");
        return;
      }
      toast.success(`已解封 ${member.username}`);
      await loadUsers(appliedQuery, filter, offset);
    } finally {
      setPendingUserId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleteSubmitting) return;
    setDeleteSubmitting(true);
    setDeleteError(null);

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
      toast.success(`已永久删除成员 ${targetName}`);
      const nextOffset =
        usersData && usersData.items.length <= 1 && offset > 0
          ? Math.max(0, offset - MEMBERS_PAGE_SIZE)
          : offset;
      await loadUsers(appliedQuery, filter, nextOffset);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const memberItems = useMemo(() => usersData?.items ?? [], [usersData]);
  const orderedMemberIds = useMemo(
    () => memberItems.map((item) => item.id),
    [memberItems]
  );
  const selectableMemberIds = useMemo(
    () =>
      memberItems
        .filter((item) => selfId === null || item.id !== selfId)
        .map((item) => item.id),
    [memberItems, selfId]
  );
  const memberSelection = useShiftRangeSelection<number>({
    orderedIds: orderedMemberIds,
    selectableIds: selectableMemberIds,
    resetKey: `${filter}:${appliedQuery}:${offset}`,
  });

  const logoutPartition = useMemo(
    () =>
      partitionBatchForceLogoutTargets(
        memberItems,
        memberSelection.selectedIds,
        selfId
      ),
    [memberItems, memberSelection.selectedIds, selfId]
  );
  const banPartition = useMemo(
    () =>
      partitionBatchBanTargets(
        memberItems,
        memberSelection.selectedIds,
        selfId
      ),
    [memberItems, memberSelection.selectedIds, selfId]
  );

  const emitBatchToast = useCallback(
    (
      actionLabel: string,
      counts: { succeeded: number; failed: number; skipped?: number }
    ) => {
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

  const handleConfirmBatchForceLogout = async () => {
    const targets = logoutPartition.eligible;
    if (batchBusy || targets.length === 0) return;
    setBatchBusy(true);
    setBatchLogoutError(null);
    setBatchProgressText(`处理中 0 / ${targets.length}`);

    try {
      const result = await runAdminBatch(
        targets,
        async (member) => {
          if (selfId !== null && member.id === selfId) {
            return { ok: true, skipped: true };
          }
          const res = await requestAdminJson<{ ok?: boolean }>(
            `/api/admin/users/${member.id}/logout`,
            { method: "POST" }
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

      setBatchLogoutOpen(false);
      memberSelection.clear();
      emitBatchToast("强制下线", {
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: result.skipped + logoutPartition.skippedSelf,
      });
      await loadUsers(appliedQuery, filter, offset);
    } finally {
      setBatchBusy(false);
      setBatchProgressText(null);
    }
  };

  const handleConfirmBatchBan = async (payload: {
    reason: string;
    rollbackLikes: boolean;
  }) => {
    const targets = banPartition.eligible;
    if (batchBusy || targets.length === 0) return;
    setBatchBusy(true);
    setBatchBanError(null);
    setBatchProgressText(`处理中 0 / ${targets.length}`);

    const skippedBeforeRun =
      banPartition.skippedProtected + banPartition.skippedAlreadyDisabled;
    try {
      const result = await runAdminBatch(
        targets,
        async (member) => {
          if (
            (selfId !== null && member.id === selfId) ||
            member.role === "admin" ||
            member.disabledAt !== null
          ) {
            return { ok: true, skipped: true };
          }
          const res = await requestAdminJson<{
            ok?: boolean;
            revokedLikesCount?: number;
          }>(`/api/admin/users/${member.id}/ban`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              reason: payload.reason || undefined,
              rollbackLikes: payload.rollbackLikes,
            }),
          });
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        },
        {
          onProgress: (done, total) => {
            setBatchProgressText(`处理中 ${done} / ${total}`);
          },
        }
      );

      setBatchBanOpen(false);
      memberSelection.clear();
      emitBatchToast("停用成员", {
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: result.skipped + skippedBeforeRun,
      });
      await loadUsers(appliedQuery, filter, offset);
    } finally {
      setBatchBusy(false);
      setBatchProgressText(null);
    }
  };

  return (
    <section aria-label="成员与注册风控">
      <div className="divide-y divide-border border-b border-border">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-surface/25 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5">
              <Switch.Root
                id={regSwitchId}
                checked={registrationPaused}
                disabled={!regLoaded || regPending}
                onCheckedChange={(checked) => {
                  void handleToggleRegistration(checked);
                }}
                className="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-border bg-background transition-colors duration-150 ease-[var(--ease-out)] data-[state=checked]:border-transparent data-[state=checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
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

            <AdminStatusPill
              tone={
                !regLoaded
                  ? "neutral"
                  : registrationPaused
                    ? "danger"
                    : "ok"
              }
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

        <div className="flex flex-wrap items-center justify-between gap-3 bg-surface/40 px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="inline-flex h-8 items-center rounded-md border border-border bg-background p-0.5"
              role="group"
              aria-label="成员状态筛选"
            >
              {ADMIN_USER_FILTERS.map((key) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleFilterChange(key)}
                    className={`inline-flex h-full items-center rounded-[4px] px-2.5 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
                      active
                        ? "bg-foreground text-background"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {FILTER_LABELS[key]}
                  </button>
                );
              })}
            </div>

            <form
              onSubmit={handleSearchSubmit}
              className="flex flex-wrap items-center gap-1.5"
            >
              <div className="relative w-52 sm:w-64">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle"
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
                  className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-2.5 text-xs text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:border-foreground/20 focus:border-foreground/30"
                />
              </div>

              <button
                type="submit"
                disabled={usersLoading}
                className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-50"
              >
                搜索
              </button>
              {(searchInput || appliedQuery) && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                >
                  重置
                </button>
              )}
            </form>
          </div>

          <div className="flex items-center gap-3">
            {usersData && (
              <span className="text-xs tabular-nums text-subtle">
                共 {usersData.total.toLocaleString()} 位成员
              </span>
            )}

            <div className="inline-flex h-8 divide-x divide-border overflow-hidden rounded-md border border-border bg-background">
              <button
                type="button"
                disabled={!usersData || usersLoading || offset <= 0}
                onClick={() =>
                  setOffset(Math.max(0, offset - MEMBERS_PAGE_SIZE))
                }
                className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:-outline-offset-2 disabled:opacity-40"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={!usersData || usersLoading || !usersData.has_next}
                onClick={() => {
                  if (usersData) {
                    setOffset(usersData.next_offset);
                  }
                }}
                className="px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus-visible:-outline-offset-2 disabled:opacity-40"
              >
                下一页
              </button>
            </div>
          </div>
        </div>

        <AdminMembersList
          data={usersData}
          offset={offset}
          pageSize={MEMBERS_PAGE_SIZE}
          loading={usersLoading}
          error={usersError}
          selfId={selfId}
          pendingUserId={pendingUserId}
          embedded
          selectedIds={memberSelection.selectedIds}
          allSelected={memberSelection.allSelected}
          someSelected={memberSelection.someSelected}
          batchBusy={batchBusy}
          onToggleItem={memberSelection.toggleItem}
          onToggleAll={memberSelection.toggleAll}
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
      </div>

      <AdminBatchActionBar
        selectedCount={memberSelection.selectedCount}
        totalCount={memberSelection.totalSelectable}
        busy={batchBusy}
        progressText={batchProgressText}
        onClear={memberSelection.clear}
      >
        <button
          type="button"
          disabled={batchBusy || logoutPartition.eligible.length === 0}
          onClick={() => {
            setBatchLogoutError(null);
            setBatchLogoutOpen(true);
          }}
          className="inline-flex h-7 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover disabled:opacity-40"
        >
          批量强退
        </button>
        <button
          type="button"
          disabled={batchBusy || banPartition.eligible.length === 0}
          title={
            banPartition.eligible.length === 0
              ? "所选成员中没有可停用的普通正常账号"
              : undefined
          }
          onClick={() => {
            setBatchBanError(null);
            setBatchBanOpen(true);
          }}
          className="inline-flex h-7 items-center justify-center rounded-md border border-status-danger/30 bg-status-danger/15 px-2.5 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-40"
        >
          批量封禁
        </button>
      </AdminBatchActionBar>

      <AdminBatchForceLogoutDialog
        open={batchLogoutOpen}
        targets={logoutPartition.eligible}
        submitting={batchBusy}
        error={batchLogoutError}
        onClose={() => {
          setBatchLogoutOpen(false);
          setBatchLogoutError(null);
        }}
        onConfirm={() => void handleConfirmBatchForceLogout()}
      />

      <AdminBatchBanMembersDialog
        open={batchBanOpen}
        targets={banPartition.eligible}
        skippedProtected={banPartition.skippedProtected}
        skippedAlreadyDisabled={banPartition.skippedAlreadyDisabled}
        submitting={batchBusy}
        error={batchBanError}
        onClose={() => {
          setBatchBanOpen(false);
          setBatchBanError(null);
        }}
        onConfirm={(payload) => void handleConfirmBatchBan(payload)}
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
    </section>
  );
}
