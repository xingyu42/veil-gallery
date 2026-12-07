"use client";

import { ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";
import { scrollPageToTop } from "@/lib/dom-helpers";

const SHOW_AFTER_PX = 320;

export default function BackToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let frameId: number | null = null;

    const updateVisibility = () => {
      frameId = null;
      setVisible(window.scrollY > SHOW_AFTER_PX);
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

  return (
    <button
      type="button"
      onClick={scrollPageToTop}
      title="返回顶部"
      aria-label="返回顶部"
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      className={`group veil-liquid-glass fixed right-4 bottom-[calc(var(--mobile-nav-offset,3.125rem)+0.75rem+max(0.625rem,env(safe-area-inset-bottom)))] z-40 flex h-10 w-10 cursor-pointer select-none items-center justify-center rounded-full text-foreground/80 [-webkit-tap-highlight-color:transparent] transition-[opacity,transform,color,bottom] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none touch-manipulation hover:text-foreground active:scale-95 sm:right-7 md:bottom-7 md:h-11 md:w-11 ${
        visible
          ? "translate-y-0 opacity-100"
          : "pointer-events-none translate-y-2 opacity-0"
      }`}
    >
      <ArrowUp
        className="h-[18px] w-[18px] transition-transform duration-200 group-hover:-translate-y-0.5 motion-reduce:transition-none"
        strokeWidth={2}
        aria-hidden="true"
      />
    </button>
  );
}
