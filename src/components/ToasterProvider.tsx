"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  XCircle,
} from "lucide-react";
import { Toaster } from "sonner";
import { useTheme } from "./ThemeProvider";

export default function ToasterProvider() {
  const { theme } = useTheme();

  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      richColors={false}
      duration={3500}
      visibleToasts={4}
      gap={8}
      containerAriaLabel="系统通知"
      icons={{
        success: (
          <CheckCircle2
            className="h-4 w-4 shrink-0 text-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        info: (
          <Info
            className="h-4 w-4 shrink-0 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        warning: (
          <AlertTriangle
            className="h-4 w-4 shrink-0 text-status-warning"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        error: (
          <XCircle
            className="h-4 w-4 shrink-0 text-status-danger"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        loading: (
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
      }}
      toastOptions={{
        style: {
          background: "var(--surface)",
          color: "var(--foreground)",
          border: "1px solid var(--border)",
          boxShadow: "none",
        },
        classNames: {
          toast:
            "veil-toast rounded-lg font-sans text-xs tabular-nums",
          title: "font-medium text-foreground",
          description: "text-xs text-muted",
          closeButton:
            "border border-border bg-background text-muted transition-colors hover:bg-surface-hover hover:text-foreground",
          actionButton:
            "rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground",
          cancelButton:
            "rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-muted",
        },
      }}
    />
  );
}
