"use client";

import Link from "next/link";
import type { MouseEvent } from "react";
import { ChevronLeft } from "lucide-react";
import { markPopNavigationExpected } from "@/lib/feed-scroll-cache";
import {
  canNavigateBackInSite,
  consumeInAppBackNavigation,
} from "@/lib/in-app-navigation";

interface Props {
  fallbackHref?: string;
}

export default function GalleryBackButton({ fallbackHref = "/" }: Props) {
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    if (
      typeof window !== "undefined" &&
      canNavigateBackInSite() &&
      typeof window.history?.back === "function"
    ) {
      event.preventDefault();
      const targetFrom = consumeInAppBackNavigation();
      markPopNavigationExpected(targetFrom);
      window.history.back();
    }
  };

  return (
    <Link
      href={fallbackHref}
      onClick={handleClick}
      className="-ml-1.5 inline-flex min-h-[44px] items-center gap-1 rounded-md px-2 py-2 text-xs text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:text-foreground md:min-h-0 md:px-1.5 md:py-1.5"
    >
      <ChevronLeft
        className="h-3.5 w-3.5"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <span>返回</span>
    </Link>
  );
}
