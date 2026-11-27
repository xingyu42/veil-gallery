"use client";

import * as Select from "@radix-ui/react-select";
import { useRef, useState } from "react";

export interface SelectOption {
  value: string;
  label: string;
  count?: number;
}

interface SelectDropdownProps {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  className?: string;
  triggerClassName?: string;
}

const EMPTY_VALUE = "__select_empty__";
const REOPEN_GUARD_MS = 450;

function encodeValue(val: string): string {
  return val === "" ? EMPTY_VALUE : val;
}

function decodeValue(val: string): string {
  return val === EMPTY_VALUE ? "" : val;
}

/**
 * Theme-aware accessible dropdown built on Radix UI Select.
 * Keeps trigger labels vertically centered and guards mobile touch clicks
 * from immediately reopening the listbox right after dismissal.
 */
export default function SelectDropdown({
  value,
  options,
  onChange,
  ariaLabel,
  className = "",
  triggerClassName = "",
}: SelectDropdownProps) {
  const [open, setOpen] = useState(false);
  const lastClosedAtRef = useRef(0);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      lastClosedAtRef.current = Date.now();
      setOpen(false);
      return;
    }
    if (Date.now() - lastClosedAtRef.current < REOPEN_GUARD_MS) {
      return;
    }
    setOpen(true);
  };

  return (
    <div className={className}>
      <Select.Root
        open={open}
        onOpenChange={handleOpenChange}
        value={encodeValue(value)}
        onValueChange={(next) => onChange(decodeValue(next))}
      >
        <Select.Trigger
          aria-label={ariaLabel}
          onClick={(event) => {
            if (Date.now() - lastClosedAtRef.current < REOPEN_GUARD_MS) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          className={`group flex h-11 w-full cursor-pointer touch-manipulation items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 text-left text-sm text-foreground transition hover:border-accent/40 focus:border-accent/60 focus:outline-none data-[state=open]:border-accent/60 [&>span]:truncate ${triggerClassName}`}
        >
          <Select.Value />
          <Select.Icon asChild>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-muted transition-transform duration-200 group-data-[state=open]:rotate-180 group-data-[state=open]:text-accent"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </Select.Icon>
        </Select.Trigger>

        <Select.Portal>
          <Select.Content
            position="popper"
            sideOffset={6}
            onPointerDownOutside={() => {
              lastClosedAtRef.current = Date.now();
            }}
            className="z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-border bg-background/95 text-foreground shadow-xl shadow-black/15 backdrop-blur-md"
          >
            <Select.Viewport className="max-h-72 p-1.5">
              {options.map((option) => (
                <Select.Item
                  key={option.value || EMPTY_VALUE}
                  value={encodeValue(option.value)}
                  className="relative flex w-full cursor-pointer touch-manipulation select-none items-center justify-between gap-3 rounded-lg py-2 pl-3 pr-8 text-sm outline-none transition data-[highlighted]:bg-card data-[state=checked]:bg-accent/15 data-[state=checked]:font-medium data-[state=checked]:text-accent"
                >
                  <Select.ItemText>{option.label}</Select.ItemText>
                  {option.count !== undefined && option.count > 0 && (
                    <span className="ml-auto text-xs tabular-nums text-subtle">
                      {option.count}
                    </span>
                  )}
                  <Select.ItemIndicator className="absolute right-2.5 inline-flex items-center justify-center text-accent">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      className="h-3.5 w-3.5"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}
