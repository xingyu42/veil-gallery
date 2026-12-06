"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export const ModalDialogClose = Dialog.Close;

export type ModalDialogPlacement = "center" | "bottom" | "left";

export interface ModalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Surface style: storefront rounded card (`default`) vs sharp admin workbench (`admin`). */
  variant?: "default" | "admin";
  /** Positioning mode: centered modal (`center`), bottom sheet (`bottom`), or left drawer (`left`). */
  placement?: ModalDialogPlacement;
  /** Accessible label for the top-right close button. */
  closeLabel?: string;
  /** Disable the top-right close button while an async mutation is in flight. */
  closeDisabled?: boolean;
  /** Optional extra classes for the dialog panel. */
  contentClassName?: string;
}

/**
 * Thin shared wrapper around Radix UI Dialog so storefront and admin modals
 * stay consistent in backdrop, enter/exit motion, focus ring, and close affordance.
 */
export default function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  variant = "default",
  placement = "center",
  closeLabel = "关闭窗口",
  closeDisabled = false,
  contentClassName = "",
}: ModalDialogProps) {
  const isAdmin = variant === "admin";
  const closeButtonRadius = isAdmin ? "rounded-md" : "rounded-full";

  const placementClass =
    placement === "left"
      ? "veil-dialog-drawer-left flex h-dvh max-h-dvh w-[min(280px,85vw)] flex-col overflow-y-auto border-r border-border bg-background p-4 text-foreground shadow-none outline-none"
      : placement === "bottom"
        ? "veil-dialog-drawer-bottom max-h-[85dvh] w-full overflow-y-auto rounded-t-xl border-t border-border bg-background p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-foreground shadow-none outline-none"
        : `veil-dialog-content max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto border border-border bg-background text-foreground shadow-xl shadow-black/30 outline-none ${
            isAdmin ? "max-w-md rounded-lg p-6" : "max-w-sm rounded-xl p-6"
          }`;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="veil-dialog-overlay fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content
          data-placement={placement}
          className={`z-50 ${placementClass} ${contentClassName}`}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold tracking-tight text-foreground">
                {title}
              </Dialog.Title>
              {description !== undefined && (
                <Dialog.Description className="mt-1.5 text-xs leading-relaxed text-muted">
                  {description}
                </Dialog.Description>
              )}
            </div>

            <Dialog.Close asChild>
              <button
                type="button"
                aria-label={closeLabel}
                disabled={closeDisabled}
                className={`-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface hover:text-foreground disabled:opacity-60 ${closeButtonRadius}`}
              >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </Dialog.Close>
          </div>

          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
