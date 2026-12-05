"use client";

import * as Dialog from "@radix-ui/react-dialog";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LogOut,
  Mail,
  ShieldAlert,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import {
  validateEmail,
  validatePassword,
  validateVerificationCode,
} from "@/lib/account-types";
import {
  changeMePassword,
  deleteMeAccount,
  logoutAllMeSessions,
  requestBindEmailCode,
  unbindMeEmail,
  verifyBindEmailCode,
} from "@/lib/me-client";
import { useAuth } from "./AuthProvider";

function formatJoinDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return iso.slice(0, 10) || "—";
  }
  return new Date(parsed).toISOString().slice(0, 10);
}

function PasswordInput({
  id,
  name,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative flex items-center">
      <input
        id={id}
        name={name}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="h-10 w-full rounded-lg border border-border bg-background pl-3 pr-10 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover/50 focus:bg-background disabled:opacity-60"
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "隐藏密码" : "显示密码"}
        className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md text-subtle transition-colors hover:text-foreground"
      >
        {visible ? (
          <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Eye className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export function UnbindEmailDialog({
  open,
  onOpenChange,
  onSuccess,
  onUnauthorized,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  onUnauthorized: () => void;
}) {
  const { setAuthenticatedUser, refreshSession } = useAuth();
  const [currentPassword, setCurrentPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordInputId = useId();

  useEffect(() => {
    if (!open) {
      setCurrentPassword("");
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    if (!currentPassword) {
      setError("请输入当前密码");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await unbindMeEmail(currentPassword);
      if (!res.ok) {
        if (res.unauthorized) {
          onOpenChange(false);
          onUnauthorized();
        } else {
          setError(res.error);
        }
        return;
      }
      if (res.data?.user) {
        setAuthenticatedUser(res.data.user);
      } else {
        void refreshSession();
      }
      onOpenChange(false);
      onSuccess();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                解绑邮箱
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                解绑后若忘记密码将无法通过邮箱找回，确定解绑当前邮箱吗？
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭窗口"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
            <div>
              <label
                htmlFor={passwordInputId}
                className="mb-1.5 block text-xs font-medium text-muted"
              >
                当前密码
              </label>
              <PasswordInput
                id={passwordInputId}
                name="currentPassword"
                value={currentPassword}
                onChange={setCurrentPassword}
                placeholder="请输入当前密码确认解绑"
                autoComplete="current-password"
                disabled={submitting}
              />
            </div>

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
                disabled={submitting || !currentPassword}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 disabled:opacity-50"
              >
                {submitting && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>确认解绑</span>
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function DeleteAccountDialog({
  open,
  onOpenChange,
  onDeleted,
  onUnauthorized,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: () => void;
  onUnauthorized?: () => void;
}) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmCheckId = useId();
  const passwordInputId = useId();

  useEffect(() => {
    if (!open) {
      setAcknowledged(false);
      setCurrentPassword("");
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    if (!acknowledged) {
      setError("请先勾选确认知晓注销后的不可逆后果");
      return;
    }
    if (!currentPassword) {
      setError("请输入当前密码");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await deleteMeAccount(currentPassword);
      if (!res.ok) {
        if (res.unauthorized) {
          onOpenChange(false);
          onUnauthorized?.();
        } else {
          setError(res.error);
        }
        return;
      }
      onOpenChange(false);
      onDeleted();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                确认注销账号
              </Dialog.Title>
              <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                此操作不可撤销。注销后将永久删除你的账号、全部收藏、观看历史以及赞过的图集记录，并撤回你对图集公开点赞数与热门榜的热度贡献。
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="关闭窗口"
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
            <label
              htmlFor={confirmCheckId}
              className="flex cursor-pointer items-start gap-2 rounded-lg bg-surface px-3 py-2.5 text-xs leading-relaxed text-foreground"
            >
              <input
                id={confirmCheckId}
                type="checkbox"
                checked={acknowledged}
                disabled={submitting}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-current"
              />
              <span>我已了解以上数据将永久清除且无法恢复</span>
            </label>

            <div>
              <label
                htmlFor={passwordInputId}
                className="mb-1.5 block text-xs font-medium text-muted"
              >
                当前密码
              </label>
              <PasswordInput
                id={passwordInputId}
                name="currentPassword"
                value={currentPassword}
                onChange={setCurrentPassword}
                placeholder="请输入当前密码确认注销"
                autoComplete="current-password"
                disabled={submitting}
              />
            </div>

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
                disabled={submitting || !acknowledged || !currentPassword}
                className="inline-flex items-center gap-1.5 rounded-full bg-status-danger/15 px-4 py-2 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 disabled:opacity-50"
              >
                {submitting && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>永久注销账号</span>
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function MeSettingsPanel() {
  const {
    user,
    emailEnabled,
    setAuthenticatedUser,
    refreshSession,
  } = useAuth();

  // Optional Email state
  const [rebindOpen, setRebindOpen] = useState(false);
  const [unbindOpen, setUnbindOpen] = useState(false);
  const [emailInput, setEmailInput] = useState("");
  const [emailCurrentPassword, setEmailCurrentPassword] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [emailSubmitting, setEmailSubmitting] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);

  // Change Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordSubmitting, setPasswordSubmitting] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordNotice, setPasswordNotice] = useState<string | null>(null);

  // Logout all devices state
  const [logoutAllPending, setLogoutAllPending] = useState(false);
  const [logoutAllError, setLogoutAllError] = useState<string | null>(null);

  // Delete account dialog
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const emailFieldId = useId();
  const emailPasswordId = useId();
  const emailCodeId = useId();
  const pwCurrentId = useId();
  const pwNewId = useId();

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setTimeout(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [resendCooldown]);

  if (!user) return null;

  const isRebinding = user.hasEmail;

  const resetEmailForm = () => {
    setEmailInput("");
    setEmailCurrentPassword("");
    setEmailCode("");
    setCodeSent(false);
    setResendCooldown(0);
    setEmailError(null);
  };

  const handleRequestEmailCode = async () => {
    if (emailSubmitting) return;
    setEmailError(null);
    setEmailNotice(null);

    if (isRebinding && !emailCurrentPassword) {
      setEmailError("请输入当前密码以验证身份");
      return;
    }

    const emailCheck = validateEmail(emailInput);
    if (!emailCheck.ok) {
      setEmailError(emailCheck.error);
      return;
    }

    setEmailSubmitting(true);
    try {
      const res = await requestBindEmailCode(
        emailCheck.email,
        isRebinding ? emailCurrentPassword : undefined
      );
      if (!res.ok) {
        if (res.unauthorized) {
          void refreshSession();
        } else {
          setEmailError(res.error);
        }
        return;
      }
      setEmailInput(emailCheck.email);
      setCodeSent(true);
      setResendCooldown(60);
      setEmailNotice("验证码已发送至该邮箱，请在 10 分钟内完成验证");
    } finally {
      setEmailSubmitting(false);
    }
  };

  const handleVerifyEmailCode = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (emailSubmitting) return;
    setEmailError(null);
    setEmailNotice(null);

    const emailCheck = validateEmail(emailInput);
    if (!emailCheck.ok) {
      setEmailError(emailCheck.error);
      return;
    }
    const codeCheck = validateVerificationCode(emailCode);
    if (!codeCheck.ok) {
      setEmailError(codeCheck.error);
      return;
    }

    setEmailSubmitting(true);
    try {
      const res = await verifyBindEmailCode(emailCheck.email, codeCheck.code);
      if (!res.ok) {
        if (res.unauthorized) {
          void refreshSession();
        } else {
          setEmailError(res.error);
        }
        return;
      }
      if (res.data?.user) {
        setAuthenticatedUser(res.data.user);
      } else {
        void refreshSession();
      }
      resetEmailForm();
      setRebindOpen(false);
      setEmailNotice(isRebinding ? "已更换绑定邮箱" : "邮箱绑定成功");
    } finally {
      setEmailSubmitting(false);
    }
  };

  const handleChangePassword = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (passwordSubmitting) return;
    setPasswordError(null);
    setPasswordNotice(null);

    if (!currentPassword) {
      setPasswordError("请输入当前密码");
      return;
    }
    const passwordCheck = validatePassword(newPassword);
    if (!passwordCheck.ok) {
      setPasswordError(passwordCheck.error);
      return;
    }

    setPasswordSubmitting(true);
    try {
      const res = await changeMePassword(
        currentPassword,
        passwordCheck.password
      );
      if (!res.ok) {
        if (res.unauthorized) {
          void refreshSession();
        } else {
          setPasswordError(res.error);
        }
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setPasswordNotice("密码已更新，其他设备已自动下线");
    } finally {
      setPasswordSubmitting(false);
    }
  };

  const handleLogoutAll = async () => {
    if (logoutAllPending) return;
    setLogoutAllPending(true);
    setLogoutAllError(null);

    try {
      const res = await logoutAllMeSessions();
      if (!res.ok && !res.unauthorized) {
        setLogoutAllError(res.error);
        return;
      }
      setAuthenticatedUser(null);
    } finally {
      setLogoutAllPending(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      {/* Account Info */}
      <section className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-sm font-medium text-foreground">基本信息</h2>
        <dl className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <div>
            <dt className="text-subtle">用户名</dt>
            <dd className="mt-1 font-medium text-foreground">{user.username}</dd>
          </div>
          <div>
            <dt className="text-subtle">加入时间</dt>
            <dd className="mt-1 tabular-nums text-foreground">
              {formatJoinDate(user.createdAt)}
            </dd>
          </div>
        </dl>
      </section>

      {/* Optional Email */}
      <section className="rounded-xl border border-border bg-surface p-5">
        <div className="flex items-center gap-2">
          <Mail className="h-4 w-4 text-muted" strokeWidth={1.75} aria-hidden="true" />
          <h2 className="text-sm font-medium text-foreground">绑定邮箱</h2>
        </div>

        {!emailEnabled ? (
          <p className="mt-2.5 text-xs leading-relaxed text-muted">
            当前站点暂未开放邮箱绑定与找回密码服务
          </p>
        ) : (
          <div className="mt-3 space-y-3.5">
            {emailNotice && (
              <div className="flex items-start gap-2 rounded-lg bg-background px-3 py-2.5 text-xs text-foreground">
                <CheckCircle2
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{emailNotice}</span>
              </div>
            )}

            {user.hasEmail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-background px-3.5 py-2.5 text-xs">
                  <div>
                    <span className="text-subtle">已绑定邮箱：</span>
                    <span className="font-mono text-foreground">
                      {user.emailMasked ?? "已验证"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setRebindOpen((prev) => !prev);
                        resetEmailForm();
                        setEmailNotice(null);
                      }}
                      className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
                    >
                      {rebindOpen ? "收起" : "更换邮箱"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUnbindOpen(true);
                        setEmailError(null);
                        setEmailNotice(null);
                      }}
                      className="rounded-full bg-surface px-3 py-1.5 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                    >
                      解绑邮箱
                    </button>
                  </div>
                </div>

                {rebindOpen && (
                  <form
                    onSubmit={handleVerifyEmailCode}
                    className="space-y-3 rounded-lg bg-background p-3.5"
                    noValidate
                  >
                    <div>
                      <label
                        htmlFor={emailPasswordId}
                        className="mb-1.5 block text-xs font-medium text-muted"
                      >
                        当前密码
                      </label>
                      <PasswordInput
                        id={emailPasswordId}
                        name="emailCurrentPassword"
                        value={emailCurrentPassword}
                        onChange={setEmailCurrentPassword}
                        placeholder="更换邮箱需先验证当前密码"
                        autoComplete="current-password"
                        disabled={emailSubmitting}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={emailFieldId}
                        className="mb-1.5 block text-xs font-medium text-muted"
                      >
                        新邮箱地址
                      </label>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          id={emailFieldId}
                          name="email"
                          type="email"
                          autoComplete="email"
                          value={emailInput}
                          onChange={(e) => setEmailInput(e.target.value)}
                          placeholder="name@example.com"
                          disabled={emailSubmitting}
                          className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-subtle disabled:opacity-60"
                        />
                        <button
                          type="button"
                          onClick={() => void handleRequestEmailCode()}
                          disabled={emailSubmitting || resendCooldown > 0}
                          className="inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-surface px-4 text-xs font-medium tabular-nums text-foreground transition-colors duration-150 hover:bg-surface-hover disabled:opacity-50"
                        >
                          {resendCooldown > 0
                            ? `重新发送 (${resendCooldown}s)`
                            : "发送验证码"}
                        </button>
                      </div>
                    </div>

                    {codeSent && (
                      <div>
                        <label
                          htmlFor={emailCodeId}
                          className="mb-1.5 block text-xs font-medium text-muted"
                        >
                          6 位验证码
                        </label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input
                            id={emailCodeId}
                            name="code"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            value={emailCode}
                            onChange={(e) => setEmailCode(e.target.value)}
                            placeholder="请输入 6 位数字验证码"
                            disabled={emailSubmitting}
                            className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-sm tabular-nums text-foreground placeholder:font-sans placeholder:text-subtle disabled:opacity-60"
                          />
                          <button
                            type="submit"
                            disabled={emailSubmitting}
                            className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 hover:opacity-90 disabled:opacity-60"
                          >
                            {emailSubmitting && (
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                            )}
                            <span>确认换绑</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {emailError && (
                      <div
                        role="alert"
                        className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
                      >
                        {emailError}
                      </div>
                    )}
                  </form>
                )}

                <UnbindEmailDialog
                  open={unbindOpen}
                  onOpenChange={setUnbindOpen}
                  onSuccess={() => {
                    resetEmailForm();
                    setRebindOpen(false);
                    setEmailNotice("已解除邮箱绑定");
                  }}
                  onUnauthorized={() => {
                    void refreshSession();
                  }}
                />
              </>
            ) : (
              <>
                <p className="text-xs leading-relaxed text-muted">
                  当前未绑定邮箱。绑定后可在忘记密码时接收 6 位验证码重设密码。
                </p>
                <form
                  onSubmit={handleVerifyEmailCode}
                  className="space-y-3"
                  noValidate
                >
                  <div>
                    <label
                      htmlFor={emailFieldId}
                      className="mb-1.5 block text-xs font-medium text-muted"
                    >
                      邮箱地址
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        id={emailFieldId}
                        name="email"
                        type="email"
                        autoComplete="email"
                        value={emailInput}
                        onChange={(e) => setEmailInput(e.target.value)}
                        placeholder="name@example.com"
                        disabled={emailSubmitting}
                        className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-subtle disabled:opacity-60"
                      />
                      <button
                        type="button"
                        onClick={() => void handleRequestEmailCode()}
                        disabled={emailSubmitting || resendCooldown > 0}
                        className="inline-flex h-10 shrink-0 items-center justify-center rounded-full bg-background px-4 text-xs font-medium tabular-nums text-foreground transition-colors duration-150 hover:bg-surface-hover disabled:opacity-50"
                      >
                        {resendCooldown > 0
                          ? `重新发送 (${resendCooldown}s)`
                          : "发送验证码"}
                      </button>
                    </div>
                  </div>

                  {codeSent && (
                    <div>
                      <label
                        htmlFor={emailCodeId}
                        className="mb-1.5 block text-xs font-medium text-muted"
                      >
                        6 位验证码
                      </label>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <input
                          id={emailCodeId}
                          name="code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={emailCode}
                          onChange={(e) => setEmailCode(e.target.value)}
                          placeholder="请输入 6 位数字验证码"
                          disabled={emailSubmitting}
                          className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 font-mono text-sm tabular-nums text-foreground placeholder:font-sans placeholder:text-subtle disabled:opacity-60"
                        />
                        <button
                          type="submit"
                          disabled={emailSubmitting}
                          className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 hover:opacity-90 disabled:opacity-60"
                        >
                          {emailSubmitting && (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              aria-hidden="true"
                            />
                          )}
                          <span>确认绑定</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {emailError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
                    >
                      {emailError}
                    </div>
                  )}
                </form>
              </>
            )}
          </div>
        )}
      </section>

      {/* Change Password */}
      <section className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-sm font-medium text-foreground">修改密码</h2>
        <p className="mt-1 text-xs text-muted">
          修改密码后，其他设备上的登录状态将自动失效
        </p>

        <form
          onSubmit={handleChangePassword}
          className="mt-4 space-y-3"
          noValidate
        >
          <div>
            <label
              htmlFor={pwCurrentId}
              className="mb-1.5 block text-xs font-medium text-muted"
            >
              当前密码
            </label>
            <PasswordInput
              id={pwCurrentId}
              name="currentPassword"
              value={currentPassword}
              onChange={setCurrentPassword}
              placeholder="请输入当前密码"
              autoComplete="current-password"
              disabled={passwordSubmitting}
            />
          </div>

          <div>
            <label
              htmlFor={pwNewId}
              className="mb-1.5 block text-xs font-medium text-muted"
            >
              新密码
            </label>
            <PasswordInput
              id={pwNewId}
              name="newPassword"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="8–128 位字符"
              autoComplete="new-password"
              disabled={passwordSubmitting}
            />
          </div>

          {passwordNotice && (
            <div className="flex items-start gap-2 rounded-lg bg-background px-3 py-2.5 text-xs text-foreground">
              <CheckCircle2
                className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>{passwordNotice}</span>
            </div>
          )}

          {passwordError && (
            <div
              role="alert"
              className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
            >
              {passwordError}
            </div>
          )}

          <button
            type="submit"
            disabled={passwordSubmitting}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-95 disabled:opacity-60"
          >
            {passwordSubmitting && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            )}
            <span>更新密码</span>
          </button>
        </form>
      </section>

      {/* Session Security */}
      <section className="rounded-xl border border-border bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium text-foreground">登录设备安全</h2>
            <p className="mt-1 text-xs text-muted">
              使当前账号在所有设备上的登录立即下线，需重新登录
            </p>
          </div>
          <button
            type="button"
            disabled={logoutAllPending}
            onClick={() => void handleLogoutAll()}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-background px-4 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 disabled:opacity-60"
          >
            {logoutAllPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <LogOut className="h-3.5 w-3.5 text-muted" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>全部设备下线</span>
          </button>
        </div>
        {logoutAllError && (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
          >
            {logoutAllError}
          </div>
        )}
      </section>

      {/* Danger Zone */}
      <section className="rounded-xl border border-status-danger/25 bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5">
              <ShieldAlert
                className="h-4 w-4 text-status-danger"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <h2 className="text-sm font-medium text-foreground">危险操作</h2>
            </div>
            <p className="mt-1 text-xs text-muted">
              永久注销账号并清除所有个人收藏、喜欢记录与观看历史
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDeleteDialogOpen(true)}
            className="inline-flex h-9 shrink-0 items-center rounded-full bg-status-danger/15 px-4 text-xs font-medium text-status-danger transition-colors duration-150 ease-[var(--ease-out)] hover:bg-status-danger/25 active:scale-95"
          >
            注销账号
          </button>
        </div>

        <DeleteAccountDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          onDeleted={() => setAuthenticatedUser(null)}
          onUnauthorized={() => {
            void refreshSession();
          }}
        />
      </section>
    </div>
  );
}

export default MeSettingsPanel;
