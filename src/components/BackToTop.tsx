"use client";

import * as Tooltip from "@radix-ui/react-tooltip";
import { ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";

const SHOW_AFTER_PX = 320;

export default function BackToTop() {
  const [visible, setVisible] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);

  useEffect(() => {
    let frameId: number | null = null;

    const updateVisibility = () => {
      frameId = null;
      const nextVisible = window.scrollY > SHOW_AFTER_PX;
      setVisible(nextVisible);
      if (!nextVisible) {
        setTooltipOpen(false);
      }
    };

    const handleScroll = () => {
      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(updateVisibility);
    };

    updateVisibility();
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, []);

  const scrollToTop = () => {
    setTooltipOpen(false);
    const prefersReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    window.scrollTo({
      top: 0,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  };

  return (
    <Tooltip.Provider delayDuration={250}>
      <Tooltip.Root
        open={visible && tooltipOpen}
        onOpenChange={(next) => setTooltipOpen(visible ? next : false)}
      >
        <Tooltip.Trigger asChild>
          <button
            type="button"
            onClick={scrollToTop}
            aria-label="返回顶部"
            aria-hidden={!visible}
            tabIndex={visible ? 0 : -1}
            className={`group fixed right-5 bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-border bg-header text-muted shadow-lg shadow-black/20 backdrop-blur-xl transition-all duration-200 touch-manipulation hover:border-accent/60 hover:text-accent hover:shadow-xl active:scale-95 sm:right-7 sm:bottom-7 ${
              visible
                ? "translate-y-0 opacity-100"
                : "pointer-events-none translate-y-2 opacity-0"
            }`}
          >
            <ArrowUp
              className="h-[18px] w-[18px] transition-transform duration-200 group-hover:-translate-y-0.5"
              strokeWidth={2}
              aria-hidden="true"
            />
          </button>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="left"
            sideOffset={10}
            className="z-50 select-none rounded-lg border border-border bg-background/95 px-2.5 py-1.5 text-xs text-foreground shadow-lg shadow-black/20 backdrop-blur-md"
          >
            返回顶部
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  );
}
