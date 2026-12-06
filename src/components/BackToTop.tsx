"use client";

import { ArrowUp } from "lucide-react";
import { useEffect, useState } from "react";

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

  const scrollToTop = () => {
    const prefersReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    window.scrollTo({
      top: 0,
      behavior: prefersReduced ? "auto" : "smooth",
    });
  };

  return (
    <button
      type="button"
      onClick={scrollToTop}
      title="返回顶部"
      aria-label="返回顶部"
      aria-hidden={!visible}
      tabIndex={visible ? 0 : -1}
      className={`group fixed right-5 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full border border-border bg-header text-muted backdrop-blur-xl transition-[opacity,transform,color,border-color] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none touch-manipulation hover:border-accent/60 hover:text-accent active:scale-95 sm:right-7 md:bottom-7 ${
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
