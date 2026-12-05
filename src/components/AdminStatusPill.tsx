"use client";

export type AdminStatusPillTone = "ok" | "warning" | "danger" | "neutral";

const TONE_CLASSES: Record<AdminStatusPillTone, string> = {
  ok: "bg-foreground/10 text-foreground ring-1 ring-inset ring-foreground/15",
  warning:
    "bg-status-warning/15 text-status-warning ring-1 ring-inset ring-status-warning/25",
  danger:
    "bg-status-danger/15 text-status-danger ring-1 ring-inset ring-status-danger/25",
  neutral: "bg-background/80 text-muted ring-1 ring-inset ring-border",
};

const DOT_CLASSES: Record<AdminStatusPillTone, string> = {
  ok: "bg-foreground",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
  neutral: "bg-subtle",
};

export interface AdminStatusPillProps {
  tone: AdminStatusPillTone;
  label: string;
}

/**
 * Compact flat status badge shared across `/admin` overview, member risk, and catalog tabs.
 */
export default function AdminStatusPill({ tone, label }: AdminStatusPillProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES[tone]}`}
    >
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASSES[tone]}`}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}
