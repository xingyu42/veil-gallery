"use client";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  type AdminBatchItemOutcome,
  type AdminBatchResult,
  formatBatchSummary,
  runAdminBatch,
} from "@/lib/admin-client";

export function emitAdminBatchToast(
  actionLabel: string,
  counts: { succeeded: number; failed: number; skipped?: number }
): void {
  const summary = formatBatchSummary(actionLabel, counts);
  if (summary.tone === "success") {
    toast.success(summary.message);
  } else if (summary.tone === "warning") {
    toast.warning(summary.message);
  } else {
    toast.error(summary.message);
  }
}

export function useAdminBatchRunner(options?: {
  onBusyChange?: (busy: boolean) => void;
}) {
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState<string | null>(
    null
  );
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const onBusyChangeRef = useRef(options?.onBusyChange);
  onBusyChangeRef.current = options?.onBusyChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      if (busyRef.current) {
        busyRef.current = false;
        onBusyChangeRef.current?.(false);
      }
    };
  }, []);

  useEffect(() => {
    if (!batchBusy || typeof window === "undefined") return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [batchBusy]);

  const executeBatch = useCallback(
    async <TItem,>(params: {
      items: readonly TItem[];
      actionLabel: string;
      skippedBeforeRun?: number;
      suppressToastOnFailure?: boolean;
      worker: (item: TItem) => Promise<AdminBatchItemOutcome>;
      onComplete?: (result: AdminBatchResult<TItem>) => void | Promise<void>;
    }): Promise<AdminBatchResult<TItem> | null> => {
      if (busyRef.current || params.items.length === 0) return null;
      const controller = new AbortController();
      abortRef.current = controller;
      busyRef.current = true;
      setBatchBusy(true);
      onBusyChangeRef.current?.(true);
      setBatchProgressText(`处理中 0 / ${params.items.length}`);

      try {
        const result = await runAdminBatch(params.items, params.worker, {
          signal: controller.signal,
          onProgress: (done, total) => {
            if (mountedRef.current) {
              setBatchProgressText(`处理中 ${done} / ${total}`);
            }
          },
        });
        if (!controller.signal.aborted && mountedRef.current) {
          if (!(params.suppressToastOnFailure && result.failed > 0)) {
            emitAdminBatchToast(params.actionLabel, {
              succeeded: result.succeeded,
              failed: result.failed,
              skipped: result.skipped + (params.skippedBeforeRun ?? 0),
            });
          }
          await params.onComplete?.(result);
        }
        return result;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        busyRef.current = false;
        if (mountedRef.current) {
          onBusyChangeRef.current?.(false);
          setBatchBusy(false);
          setBatchProgressText(null);
        }
      }
    },
    []
  );

  return { batchBusy, batchProgressText, executeBatch };
}

export interface AdminBatchActionBarProps {
  selectedCount: number;
  totalCount: number;
  busy?: boolean;
  progressText?: string | null;
  onClear: () => void;
  children?: ReactNode;
}

export default function AdminBatchActionBar({
  selectedCount,
  totalCount,
  busy = false,
  progressText = null,
  onClear,
  children,
}: AdminBatchActionBarProps) {
  if (selectedCount <= 0) {
    return null;
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 flex justify-center px-4">
      <div
        role="region"
        aria-label="批量操作栏"
        data-batch-action-bar="true"
        className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2 text-xs text-foreground shadow-none"
      >
        <div className="flex items-center gap-2">
          <span className="whitespace-nowrap tabular-nums text-muted">
            已选{" "}
            <strong className="font-mono font-semibold text-foreground">
              {selectedCount}
            </strong>{" "}
            / <span className="font-mono">{totalCount}</span>
          </span>

          {progressText ? (
            <span
              role="status"
              aria-live="polite"
              className="whitespace-nowrap font-mono text-[11px] tabular-nums text-muted"
            >
              {progressText}
            </span>
          ) : (
            <span className="hidden whitespace-nowrap text-[11px] text-subtle sm:inline">
              按住 Shift 可区间连选
            </span>
          )}

          <button
            type="button"
            disabled={busy}
            onClick={onClear}
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-background px-2 text-xs font-medium text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
          >
            清空选择
          </button>
        </div>

        <span
          aria-hidden="true"
          className="hidden h-4 w-px bg-border sm:inline-block"
        />

        <div className="flex flex-wrap items-center gap-1.5">{children}</div>
      </div>
    </div>
  );
}
