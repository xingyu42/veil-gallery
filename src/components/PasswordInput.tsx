"use client";

import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";

export interface PasswordInputProps {
  id: string;
  name: string;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  autoComplete: string;
  disabled?: boolean;
  tone?: "surface" | "background";
}

/**
 * Shared password input with an accessible visibility toggle button,
 * used across AuthModal and MeSettingsPanel.
 */
export function PasswordInput({
  id,
  name,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
  tone = "background",
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false);

  const toneClass =
    tone === "surface"
      ? "bg-surface hover:bg-surface-hover focus:bg-surface-hover"
      : "bg-background hover:bg-surface-hover/50 focus:bg-background";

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
        className={`h-10 w-full rounded-lg border border-border pl-3 pr-10 text-sm text-foreground placeholder:text-subtle transition-colors duration-150 ease-[var(--ease-out)] disabled:opacity-60 ${toneClass}`}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "隐藏密码" : "显示密码"}
        className="absolute right-1 flex h-8 w-8 items-center justify-center rounded-md text-subtle transition-colors hover:text-foreground disabled:opacity-50"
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

export default PasswordInput;
