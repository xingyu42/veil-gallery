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
  /** Positioning and motion preset: centered modal (`center`), bottom drawer (`bottom`), or left drawer (`left`). */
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
 * and responsive drawers stay consistent in backdrop, enter/exit motion, focus ring, and close affordance.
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

  let placementClass: string;
  if (placement === "bottom") {
    placementClass = `max-h-[85dvh] w-full overflow-y-auto border-t border-border bg-surface px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-foreground shadow-none ${
      isAdmin ? "rounded-t-lg" : "rounded-t-2xl"
    }`;
  } else if (placement === "left") {
    placementClass =
      "flex h-dvh w-[min(18rem,85vw)] flex-col overflow-y-auto border-r border-border bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-foreground shadow-none";
  } else {
    const panelVariantClass = isAdmin
      ? "max-w-md rounded-lg p-6"
      : "max-w-sm rounded-xl p-6";
    placementClass = `max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto border border-border bg-background text-foreground shadow-xl shadow-black/30 ${panelVariantClass}`;
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="veil-dialog-overlay fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content
          data-placement={placement}
          {...(description === undefined ? { "aria-describedby": undefined } : {})}
          className={`veil-dialog-content z-50 outline-none ${placementClass} ${contentClassName}`}
        >
          {placement === "bottom" && (
            <div
              aria-hidden="true"
              className="mx-auto mb-3 h-1 w-9 rounded-full bg-foreground/15"
            />
          )}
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
                className={`-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-60 ${closeButtonRadius}`}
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
