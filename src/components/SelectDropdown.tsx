"use client";

import * as Select from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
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
          className={`group flex h-11 w-full cursor-pointer touch-manipulation items-center justify-between gap-2 rounded-full border border-border bg-surface px-4 text-left text-xs text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover data-[state=open]:bg-surface-hover [&>span]:truncate ${triggerClassName}`}
        >
          <Select.Value />
          <Select.Icon asChild>
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.75}
              className="h-3.5 w-3.5 shrink-0 text-muted transition-transform duration-150 ease-[var(--ease-out)] group-data-[state=open]:rotate-180 group-data-[state=open]:text-foreground"
            />
          </Select.Icon>
        </Select.Trigger>

        <Select.Portal>
          <Select.Content
            position="popper"
            sideOffset={6}
            collisionPadding={12}
            onPointerDownOutside={() => {
              lastClosedAtRef.current = Date.now();
            }}
            className="veil-dropdown-content z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border border-border bg-surface text-foreground shadow-lg shadow-black/20"
          >
            <Select.Viewport className="max-h-72 p-1.5">
              {options.map((option) => (
                <Select.Item
                  key={option.value || EMPTY_VALUE}
                  value={encodeValue(option.value)}
                  className="relative flex w-full cursor-pointer touch-manipulation select-none items-center justify-between gap-3 rounded-lg py-2 pl-3 pr-8 text-xs outline-none transition-colors duration-150 ease-[var(--ease-out)] data-[highlighted]:bg-surface-hover data-[state=checked]:font-medium data-[state=checked]:text-foreground"
                >
                  <Select.ItemText>{option.label}</Select.ItemText>
                  {option.count !== undefined && option.count > 0 && (
                    <span className="ml-auto text-xs tabular-nums text-subtle">
                      {option.count}
                    </span>
                  )}
                  <Select.ItemIndicator className="absolute right-2.5 inline-flex items-center justify-center text-foreground">
                    <Check aria-hidden="true" strokeWidth={2} className="h-3.5 w-3.5" />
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
