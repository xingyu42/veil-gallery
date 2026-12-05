"use client";

export type AdminStatusPillTone = "ok" | "warning" | "danger" | "neutral";

const TONE_CLASSES: Record<AdminStatusPillTone, string> = {
  ok: "bg-foreground/10 text-foreground",
  warning: "bg-status-warning/15 text-status-warning",
  danger: "bg-status-danger/15 text-status-danger",
  neutral: "bg-background text-muted",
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
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES[tone]}`}
    >
      {label}
    </span>
  );
}
