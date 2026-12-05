"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Eye, EyeOff, Info, Loader2, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import {
  ACCOUNT_UNAVAILABLE_MESSAGE,
  type AuthUser,
  UNBOUND_EMAIL_WARNING,
  validatePassword,
  validateUsername,
} from "@/lib/account-types";
import { useAuth } from "./AuthProvider";

export default function AuthModal() {
  const {
    authModalOpen,
    authModalTab,
    pendingAction,
    closeAuthModal,
    setAuthModalTab,
    completeAuthSuccess,
  } = useAuth();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const usernameInputId = useId();
  const passwordInputId = useId();

  useEffect(() => {
    if (!authModalOpen) {
      setError(null);
      setSubmitting(false);
      setPassword("");
      setShowPassword(false);
    }
  }, [authModalOpen]);

  const handleTabSwitch = (nextTab: "login" | "register") => {
    setAuthModalTab(nextTab);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (authModalTab === "register") {
      const usernameCheck = validateUsername(username);
      if (!usernameCheck.ok) {
        setError(usernameCheck.error);
        return;
      }
      const passwordCheck = validatePassword(password);
      if (!passwordCheck.ok) {
        setError(passwordCheck.error);
        return;
      }
    } else {
      if (!username.trim() || password.length === 0) {
        setError("请输入用户名和密码");
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint =
        authModalTab === "register" ? "/api/auth/register" : "/api/auth/login";
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username,
          password,
        }),
      });

      let data: { user?: AuthUser; error?: string } | null = null;
      try {
        data = (await res.json()) as { user?: AuthUser; error?: string };
      } catch {
        data = null;
      }

      if (!res.ok || !data?.user) {
        setError(data?.error || ACCOUNT_UNAVAILABLE_MESSAGE);
        return;
      }

      setUsername("");
      setPassword("");
      await completeAuthSuccess(data.user);
    } catch {
      setError(ACCOUNT_UNAVAILABLE_MESSAGE);
    } finally {
      setSubmitting(false);
    }
  };

  const isRegister = authModalTab === "register";

  return (
    <Dialog.Root
      open={authModalOpen}
      onOpenChange={(open) => {
        if (!open) closeAuthModal();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-background p-6 text-foreground outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                {isRegister ? "注册账号" : "登录 Veil"}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-xs text-muted">
                {pendingAction
                  ? `登录后将自动为你${pendingAction.type === "like" ? "点赞" : "收藏"}该图集`
                  : isRegister
                    ? "创建个人账号，同步收藏、喜欢与观看历史"
                    : "使用用户名与密码登录你的账号"}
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

          <div
            role="tablist"
            aria-label="账号操作"
            className="mt-4 grid grid-cols-2 gap-1 rounded-full bg-surface p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={!isRegister}
              onClick={() => handleTabSwitch("login")}
              className={`rounded-full py-1.5 text-xs transition-colors duration-150 ease-[var(--ease-out)] ${
                !isRegister
                  ? "bg-background font-medium text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isRegister}
              onClick={() => handleTabSwitch("register")}
              className={`rounded-full py-1.5 text-xs transition-colors duration-150 ease-[var(--ease-out)] ${
                isRegister
                  ? "bg-background font-medium text-foreground"
                  : "text-muted hover:text-foreground"
              }`}
            >
              注册
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
            <div>
              <label
                htmlFor={usernameInputId}
                className="mb-1.5 block text-xs font-medium text-muted"
              >
                用户名
              </label>
              <input
                id={usernameInputId}
                name="username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="3–24 位字母、数字、下划线或连字符"
                disabled={submitting}
                className="h-10 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover disabled:opacity-60"
              />
            </div>

            <div>
              <label
                htmlFor={passwordInputId}
                className="mb-1.5 block text-xs font-medium text-muted"
              >
                密码
              </label>
              <div className="relative flex items-center">
                <input
                  id={passwordInputId}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={isRegister ? "new-password" : "current-password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="8–128 位字符"
                  disabled={submitting}
                  className="h-10 w-full rounded-lg border border-border bg-surface pl-3 pr-10 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover focus:bg-surface-hover disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  className="absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md text-subtle transition-colors hover:text-foreground"
                >
                  {showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {isRegister && (
              <div className="flex items-start gap-2 rounded-lg bg-surface px-3 py-2.5 text-xs leading-relaxed text-muted">
                <Info
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{UNBOUND_EMAIL_WARNING}</span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-xs text-status-danger"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-full bg-accent px-4 text-xs font-medium text-accent-foreground transition-opacity duration-150 ease-[var(--ease-out)] hover:opacity-90 active:scale-[0.99] disabled:opacity-60"
            >
              {submitting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>{isRegister ? "注册并登录" : "登录"}</span>
            </button>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
