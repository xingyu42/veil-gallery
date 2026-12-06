"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { imageUrl } from "@/lib/image-url";

interface Props {
  id: number;
  alt: string;
  className?: string;
  placeholderClassName?: string;
  fallback?: ReactNode;
  draggable?: boolean;
  /** When true (default), wrapper is h-full w-full for cards/aspect boxes. */
  fill?: boolean;
  /**
   * LCP / above-the-fold images: eager load + high fetch priority.
   * Default false keeps lazy loading for offscreen tiles.
   */
  priority?: boolean;
  onLoad?: (naturalWidth?: number, naturalHeight?: number) => void;
  onError?: () => void;
}

function RetryIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M21 12a9 9 0 1 1-2.6-6.2" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

/**
 * Upstream image component. Images are proxied through /api/image/[id] which
 * hits Vercel Edge + CDN — first request is MISS (Edge fetches upstream),
 * subsequent requests are HIT (pure CDN, no function execution or upstream traffic).
 *
 * Retry contract (Same-URL Retry): always request the Canonical Image URL
 * (`imageUrl(id)`, no `?r=`). A Reload Generation counter only remounts <img>
 * so a manual retry can re-issue the same URL; success must warm canonical,
 * not a cache-busted variant. Transient proxy failures use no-store so this
 * path is not blocked by short CDN negative cache (see image route + ADR 0001).
 *
 * Layout contract:
 * - fill=true: one relative h-full w-full wrapper for aspect-ratio / CSS columns.
 * - fill=false: shrink-wrap for lightbox so object-contain can center naturally.
 * - Hide the not-yet-decoded image with opacity only — never display:none,
 *   or loading="lazy" will skip the request entirely.
 * - Disk/memory cache can finish before React attaches onLoad (or skip the
 *   event). Sync-check img.complete after commit or the tile stays opacity-0
 *   while Network still shows 200 (disk cache). Lightbox works because YARL
 *   does not gate visibility on this state.
 */
export default function RemoteImage({
  id,
  alt,
  className = "",
  placeholderClassName = "aspect-[3/4] w-full animate-pulse bg-placeholder",
  fallback,
  draggable,
  fill = true,
  priority = false,
  onLoad,
  onError,
}: Props) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const settledRef = useRef(false);
  const prevIdRef = useRef(id);

  if (prevIdRef.current !== id) {
    prevIdRef.current = id;
    setReloadGeneration(0);
    setLoaded(false);
    setFailed(false);
    settledRef.current = false;
  }

  const src = imageUrl(id);

  const settle = (ok: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;
    if (ok) {
      setLoaded(true);
      const img = imgRef.current;
      onLoad?.(img?.naturalWidth, img?.naturalHeight);
    } else {
      setFailed(true);
      onError?.();
    }
  };

  // Recover when the browser serves from disk/memory cache and skips onLoad
  // (or finishes before React attaches the listener). Layout phase avoids a
  // placeholder flash on warm cache. Only promote success here — broken
  // images still go through onError (complete+naturalWidth=0 is ambiguous
  // with async decode).
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img || !img.complete) return;
    if (img.naturalWidth > 0) settle(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- settle closes over src + generation + callbacks
  }, [src, reloadGeneration]);

  const retry = () => {
    settledRef.current = false;
    setFailed(false);
    setLoaded(false);
    setReloadGeneration((n) => n + 1);
  };

  if (failed) {
    return (
      <div
        className={
          fill
            ? "pointer-events-none absolute inset-0 z-[3] flex flex-col items-center justify-center gap-3 bg-placeholder"
            : "pointer-events-none relative flex min-h-[120px] min-w-[120px] flex-col items-center justify-center gap-3 bg-placeholder"
        }
      >
        <div className="flex flex-col items-center gap-3 px-3">
          {fallback ?? (
            <span className="text-center text-xs text-subtle">
              图片加载失败
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              retry();
            }}
            className="pointer-events-auto relative z-10 inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1.5 text-xs text-muted ring-1 ring-border transition hover:bg-accent/20 hover:text-accent hover:ring-accent/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            aria-label="重新加载图片"
            title="重试"
          >
            <RetryIcon className="h-3.5 w-3.5" />
            <span>重试</span>
          </button>
        </div>
      </div>
    );
  }

  const hasOpacityTransition = className
    .split(/\s+/)
    .some(
      (token) =>
        token === "transition" ||
        token === "transition-opacity" ||
        token === "transition-all"
    );

  // Above-the-fold priority images (LCP candidates) must never start at opacity-0
  // in SSR HTML, otherwise Chrome defers LCP until client JS hydration finishes.
  const hideUntilLoaded = !loaded && !priority;

  const imgClassName = [
    fill ? "relative" : "",
    priority || hasOpacityTransition
      ? ""
      : "transition-opacity duration-150 ease-[var(--ease-out)]",
    className,
    hideUntilLoaded ? "opacity-0" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={
        fill
          ? "relative block h-full w-full"
          : "relative inline-block max-h-full max-w-full"
      }
    >
      {!loaded && (
        <div
          className={
            fill
              ? `absolute inset-0 z-0 ${placeholderClassName}`
              : `min-h-[200px] min-w-[160px] ${placeholderClassName}`
          }
          aria-hidden="true"
        />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={`${id}-${reloadGeneration}`}
        ref={imgRef}
        src={src}
        alt={alt}
        className={imgClassName}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        decoding="async"
        draggable={draggable}
        referrerPolicy="no-referrer"
        onLoad={() => settle(true)}
        onError={() => settle(false)}
      />
    </div>
  );
}
