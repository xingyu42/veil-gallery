"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import Lightbox, {
  type ControllerRef,
  type ZoomRef,
} from "yet-another-react-lightbox";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Info,
  Minus,
  PanelBottom,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import "yet-another-react-lightbox/styles.css";

import RemoteImage from "./RemoteImage";
import { imageUrl } from "@/lib/api";
import { parseGalleryTitle } from "@/lib/gallery-title";
import type { GalleryImage, ImageMeta } from "@/lib/types";

const THUMB_HEIGHT_PX = 48;
const THUMB_DEFAULT_WIDTH_PX = 36;
const THUMB_GAP_PX = 8;
const STRIP_DRAG_THRESHOLD_PX = 5;

interface Props {
  images: GalleryImage[];
  index: number | null;
  total: number;
  title: string;
  canLoadMore?: boolean;
  loadingMore?: boolean;
  onClose: () => void;
  onIndexChange: (index: number) => void;
  onRequestMore?: () => void | Promise<void>;
}

function useYarlPortalHost(open: boolean): Element | null {
  const [host, setHost] = useState<Element | null>(null);

  useEffect(() => {
    if (!open) {
      setHost(null);
      return;
    }

    let cancelled = false;
    const pick = () => document.querySelector(".yarl__portal");

    const sync = () => {
      if (cancelled) return;
      setHost(pick());
    };

    sync();
    const raf = requestAnimationFrame(sync);
    const mo = new MutationObserver(sync);
    mo.observe(document.body, { childList: true });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      mo.disconnect();
    };
  }, [open]);

  return host;
}

function formatOrientation(
  orientation?: string | null,
  width?: number | null,
  height?: number | null
): string {
  const raw = orientation?.trim().toLowerCase();
  if (raw === "portrait") return "竖构图";
  if (raw === "landscape") return "横构图";
  if (raw === "square") return "方构图";
  if (width && height) {
    if (height > width) return "竖构图";
    if (width > height) return "横构图";
    return "方构图";
  }
  return "—";
}

function thumbWidthForImage(img: GalleryImage): number {
  if (img.width && img.height && img.width > 0 && img.height > 0) {
    const ratio = Math.min(1.5, Math.max(0.65, img.width / img.height));
    return Math.round(THUMB_HEIGHT_PX * ratio);
  }
  return THUMB_DEFAULT_WIDTH_PX;
}

function FilmstripThumb({
  imageId,
  index,
  active,
  shouldLoad,
  widthPx,
  onSelect,
}: {
  imageId: number;
  index: number;
  active: boolean;
  shouldLoad: boolean;
  widthPx: number;
  onSelect: (idx: number, event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [reloadGen, setReloadGen] = useState(0);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useLayoutEffect(() => {
    if (!shouldLoad) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setStatus("loaded");
    }
  }, [shouldLoad, imageId, reloadGen]);

  const handleRetry = () => {
    setStatus("loading");
    setReloadGen((n) => n + 1);
  };

  return (
    <button
      type="button"
      data-thumb-index={index}
      onClick={(e) => {
        if (status === "error") {
          handleRetry();
        }
        onSelect(index, e);
      }}
      aria-label={status === "error" ? `重试第 ${index + 1} 张缩略图` : `第 ${index + 1} 张`}
      aria-current={active ? "true" : undefined}
      style={{ width: `${widthPx}px` }}
      className={`group relative h-12 shrink-0 select-none overflow-hidden rounded-lg bg-placeholder transition-transform duration-150 ease-[var(--ease-out)] active:scale-95 group-data-[dragging=true]/strip:active:scale-100 ${
        active ? "ring-2 ring-foreground" : ""
      }`}
    >
      {!shouldLoad ? (
        <span className="flex h-full w-full items-center justify-center text-[11px] tabular-nums text-muted transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground">
          {index + 1}
        </span>
      ) : status === "error" ? (
        <span className="flex h-full w-full items-center justify-center text-muted transition-colors duration-150 ease-[var(--ease-out)] group-hover:text-foreground">
          <RotateCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
        </span>
      ) : (
        <>
          {status === "loading" && (
            <span className="absolute inset-0 animate-pulse bg-placeholder" />
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            key={`${imageId}-${reloadGen}`}
            ref={imgRef}
            src={imageUrl(imageId)}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            draggable={false}
            onLoad={() => setStatus("loaded")}
            onError={() => setStatus("error")}
            className={`h-full w-full select-none object-cover transition-opacity duration-150 ease-[var(--ease-out)] ${
              status !== "loaded"
                ? "opacity-0"
                : active
                  ? "opacity-100"
                  : "opacity-60 group-hover:opacity-95"
            }`}
          />
        </>
      )}
    </button>
  );
}

export default function AppLightbox({
  images,
  index,
  total,
  title,
  canLoadMore = false,
  loadingMore = false,
  onClose,
  onIndexChange,
  onRequestMore,
}: Props) {
  const [stripOpen, setStripOpen] = useState(true);
  const [metaOpen, setMetaOpen] = useState(false);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [loadedThumbIds, setLoadedThumbIds] = useState<Set<number>>(
    () => new Set()
  );
  const [retriedSlideGen, setRetriedSlideGen] = useState<Record<number, number>>(
    {}
  );
  const [isDesktop, setIsDesktop] = useState(true);
  const [meta, setMeta] = useState<ImageMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [stripCanScroll, setStripCanScroll] = useState(false);
  const [isStripDragging, setIsStripDragging] = useState(false);

  const controllerRef = useRef<ControllerRef | null>(null);
  const zoomRef = useRef<ZoomRef | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const stripDragRef = useRef<{
    pointerId: number | null;
    startX: number;
    startScrollLeft: number;
    dragging: boolean;
    suppressClick: boolean;
    lastX: number;
    lastTime: number;
    velocityX: number;
    momentumRaf: number | null;
    cleanupWindowListeners: (() => void) | null;
  }>({
    pointerId: null,
    startX: 0,
    startScrollLeft: 0,
    dragging: false,
    suppressClick: false,
    lastX: 0,
    lastTime: 0,
    velocityX: 0,
    momentumRaf: null,
    cleanupWindowListeners: null,
  });
  const gallerySeedRef = useRef<number | undefined>(images[0]?.id);
  const savedScrollYRef = useRef(0);
  const triggerElementRef = useRef<HTMLElement | null>(null);

  const open = index !== null;
  const currentIndex = index ?? 0;
  const current = open ? (images[currentIndex] ?? null) : null;
  const displayTotal = Math.max(total, images.length);
  const activePos = currentIndex + 1;
  const portalHost = useYarlPortalHost(open);

  const parsedTitle = useMemo(() => parseGalleryTitle(title), [title]);
  const brandIssueLabel = useMemo(
    () => [parsedTitle.brand, parsedTitle.issue].filter(Boolean).join(" "),
    [parsedTitle.brand, parsedTitle.issue]
  );

  const thumbWidths = useMemo(
    () => images.map((img) => thumbWidthForImage(img)),
    [images]
  );

  const thumbOffsets = useMemo(() => {
    const starts: number[] = [];
    let cursor = 0;
    for (const w of thumbWidths) {
      starts.push(cursor);
      cursor += w + THUMB_GAP_PX;
    }
    return { starts };
  }, [thumbWidths]);

  const slides = useMemo(
    () =>
      images.map((img) => ({
        id: img.id,
        src: imageUrl(img.id),
        width: img.width ?? undefined,
        height: img.height ?? undefined,
        alt: `${title} #${img.sort_order}`,
      })),
    [images, title]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 768px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const firstId = images[0]?.id;
    if (gallerySeedRef.current !== firstId) {
      gallerySeedRef.current = firstId;
      setLoadedThumbIds(new Set());
      setRetriedSlideGen({});
    }
  }, [images]);

  const cancelStripMomentum = useCallback(() => {
    const rafId = stripDragRef.current.momentumRaf;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      stripDragRef.current.momentumRaf = null;
    }
  }, []);

  const resetStripDrag = useCallback(() => {
    cancelStripMomentum();
    const drag = stripDragRef.current;
    drag.cleanupWindowListeners?.();
    drag.cleanupWindowListeners = null;
    drag.pointerId = null;
    drag.dragging = false;
    setIsStripDragging(false);
  }, [cancelStripMomentum]);

  useEffect(() => {
    if (!open || !stripOpen) {
      stripDragRef.current.suppressClick = false;
      resetStripDrag();
    }
  }, [open, stripOpen, resetStripDrag]);

  useEffect(() => resetStripDrag, [resetStripDrag]);

  useEffect(() => {
    if (!open) {
      setMetaOpen(false);
      setMeta(null);
      setMetaError(null);
      setZoomLevel(1);
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;

    savedScrollYRef.current = window.scrollY;
    const activeEl = document.activeElement;
    if (activeEl instanceof HTMLElement && !activeEl.closest(".yarl__portal")) {
      triggerElementRef.current = activeEl;
    }

    const html = document.documentElement;
    const prevOverflow = html.style.overflow;
    html.style.overflow = "hidden";

    return () => {
      html.style.overflow = prevOverflow;
      if (Math.abs(window.scrollY - savedScrollYRef.current) > 1) {
        window.scrollTo(0, savedScrollYRef.current);
      }
      const trigger = triggerElementRef.current;
      triggerElementRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    setMeta(null);
    setMetaError(null);
    setZoomLevel(1);
  }, [current?.id]);

  // Load thumbnails covering the floating strip viewport and active slide buffer
  // so 88P galleries stay crisp without firing full-gallery image bursts on open.
  const syncVisibleThumbnails = useCallback(() => {
    if (!open || !stripOpen || images.length === 0) return;
    const el = stripRef.current;
    if (el) {
      const canScroll = el.scrollWidth > el.clientWidth + 1;
      setStripCanScroll((prev) => (prev === canScroll ? prev : canScroll));
    }
    const viewLeft = el ? el.scrollLeft : 0;
    const viewRight = el ? viewLeft + el.clientWidth : 860;

    setLoadedThumbIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (let idx = 0; idx < images.length; idx += 1) {
        const start = thumbOffsets.starts[idx] ?? 0;
        const end = start + (thumbWidths[idx] ?? THUMB_DEFAULT_WIDTH_PX);
        const inViewport = end >= viewLeft - 120 && start <= viewRight + 160;
        const nearActive = Math.abs(idx - currentIndex) <= 6;
        if (inViewport || nearActive) {
          const id = images[idx]!.id;
          if (!next.has(id)) {
            next.add(id);
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [open, stripOpen, images, thumbOffsets, thumbWidths, currentIndex]);

  useEffect(() => {
    if (!open || !stripOpen || !portalHost) return;
    syncVisibleThumbnails();
    const el = stripRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => syncVisibleThumbnails());
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, stripOpen, portalHost, syncVisibleThumbnails]);

  const syncVisibleThumbnailsRef = useRef(syncVisibleThumbnails);
  useLayoutEffect(() => {
    syncVisibleThumbnailsRef.current = syncVisibleThumbnails;
  }, [syncVisibleThumbnails]);

  useEffect(() => {
    if (!open || !stripOpen || !portalHost || !stripRef.current) return;
    cancelStripMomentum();
    const el = stripRef.current;
    const targetBtn = el.querySelector<HTMLElement>(
      `[data-thumb-index="${currentIndex}"]`
    );
    if (targetBtn) {
      const targetCenter = targetBtn.offsetLeft + targetBtn.offsetWidth / 2;
      el.scrollLeft = Math.max(0, targetCenter - el.clientWidth / 2);
    }
    const raf = requestAnimationFrame(() => {
      syncVisibleThumbnailsRef.current();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, stripOpen, portalHost, currentIndex, cancelStripMomentum]);

  useEffect(() => {
    if (!current || !metaOpen) return;
    let cancelled = false;
    setMetaLoading(true);
    setMetaError(null);

    fetch(`/api/image/${current.id}/meta`, {
      signal: AbortSignal.timeout(12_000),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        if (!cancelled) setMeta(body as ImageMeta);
      })
      .catch((e) => {
        if (!cancelled) {
          setMetaError(e instanceof Error ? e.message : "元数据加载失败");
        }
      })
      .finally(() => {
        if (!cancelled) setMetaLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [current, metaOpen]);

  const advanceNext = useCallback(() => {
    if (currentIndex < images.length - 1) {
      controllerRef.current?.next();
    } else if (canLoadMore && !loadingMore && onRequestMore) {
      void onRequestMore();
    }
  }, [currentIndex, images.length, canLoadMore, loadingMore, onRequestMore]);

  const requestClose = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.close();
    } else {
      onClose();
    }
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      const insideContainer = Boolean(target?.closest(".yarl__container"));

      switch (event.key) {
        case "ArrowLeft":
        case "a":
        case "A":
          if (event.key !== "ArrowLeft" || !insideContainer) {
            event.preventDefault();
            controllerRef.current?.prev();
          }
          break;
        case "ArrowRight":
        case "d":
        case "D":
          // Handle batch edge even inside container where YARL finite mode disables ArrowRight.
          if (
            event.key !== "ArrowRight" ||
            !insideContainer ||
            currentIndex >= images.length - 1
          ) {
            event.preventDefault();
            advanceNext();
          }
          break;
        case "Escape":
          if (metaOpen) {
            event.preventDefault();
            event.stopPropagation();
            setMetaOpen(false);
          } else if (!insideContainer) {
            event.preventDefault();
            requestClose();
          }
          break;
        case "i":
        case "I":
          event.preventDefault();
          setMetaOpen((v) => !v);
          break;
        case "t":
        case "T":
          event.preventDefault();
          setStripOpen((v) => !v);
          break;
        case "+":
        case "=":
          event.preventDefault();
          zoomRef.current?.zoomIn();
          break;
        case "-":
          event.preventDefault();
          zoomRef.current?.zoomOut();
          break;
        case "0":
          event.preventDefault();
          zoomRef.current?.changeZoom(1);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [open, metaOpen, currentIndex, images.length, advanceNext, requestClose]);

  const handleView = useCallback(
    ({ index: newIndex }: { index: number }) => {
      onIndexChange(newIndex);
      setZoomLevel(1);
      if (
        canLoadMore &&
        !loadingMore &&
        onRequestMore &&
        newIndex >= images.length - 4
      ) {
        void onRequestMore();
      }
    },
    [canLoadMore, images.length, loadingMore, onIndexChange, onRequestMore]
  );

  const handleStripScroll = useCallback(() => {
    syncVisibleThumbnails();
    const el = stripRef.current;
    if (!el) return;
    if (
      canLoadMore &&
      !loadingMore &&
      onRequestMore &&
      el.scrollLeft + el.clientWidth >= el.scrollWidth - 160
    ) {
      void onRequestMore();
    }
  }, [syncVisibleThumbnails, canLoadMore, loadingMore, onRequestMore]);

  const handleStripWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      event.stopPropagation();
      cancelStripMomentum();
      const el = stripRef.current;
      if (!el) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        el.scrollLeft += event.deltaY;
      }
    },
    [cancelStripMomentum]
  );

  const finishStripPointer = useCallback((pointerId: number) => {
    const drag = stripDragRef.current;
    if (drag.pointerId !== pointerId) return;

    const wasDragging = drag.dragging;
    const now = performance.now();
    const releaseVelocity = now - drag.lastTime <= 64 ? drag.velocityX : 0;

    drag.cleanupWindowListeners?.();
    drag.cleanupWindowListeners = null;
    drag.pointerId = null;
    drag.dragging = false;
    setIsStripDragging(false);

    const el = stripRef.current;
    if (wasDragging && el) {
      try {
        if (el.hasPointerCapture(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if pointer capture already ended.
      }
    }

    if (!wasDragging) return;

    window.setTimeout(() => {
      stripDragRef.current.suppressClick = false;
    }, 0);

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (reducedMotion || !el || Math.abs(releaseVelocity) <= 0.15) return;

    let velocity = releaseVelocity;
    let lastFrame = performance.now();

    const step = (frameTime: number) => {
      const stripEl = stripRef.current;
      if (!stripEl) {
        stripDragRef.current.momentumRaf = null;
        return;
      }
      const dt = Math.min(32, Math.max(1, frameTime - lastFrame));
      lastFrame = frameTime;

      const maxScroll = stripEl.scrollWidth - stripEl.clientWidth;
      const prevScroll = stripEl.scrollLeft;
      const nextScroll = Math.max(
        0,
        Math.min(maxScroll, prevScroll - velocity * dt)
      );
      stripEl.scrollLeft = nextScroll;
      velocity *= Math.pow(0.92, dt / 16.67);

      const hitEdge =
        (nextScroll <= 0 && velocity > 0) ||
        (nextScroll >= maxScroll && velocity < 0);
      if (Math.abs(velocity) < 0.04 || hitEdge) {
        stripDragRef.current.momentumRaf = null;
        return;
      }
      stripDragRef.current.momentumRaf = requestAnimationFrame(step);
    };

    stripDragRef.current.momentumRaf = requestAnimationFrame(step);
  }, []);

  const handleStripPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.stopPropagation();
      if (event.pointerType !== "mouse" || event.button !== 0) return;

      cancelStripMomentum();
      const el = stripRef.current;
      const drag = stripDragRef.current;
      if (
        !el ||
        drag.pointerId !== null ||
        el.scrollWidth <= el.clientWidth + 1
      ) {
        return;
      }

      const pointerId = event.pointerId;
      drag.pointerId = pointerId;
      drag.startX = event.clientX;
      drag.startScrollLeft = el.scrollLeft;
      drag.dragging = false;
      drag.suppressClick = false;
      drag.lastX = event.clientX;
      drag.lastTime = performance.now();
      drag.velocityX = 0;

      const onWindowEnd = (upEvent: PointerEvent) => {
        if (upEvent.pointerId === pointerId) {
          finishStripPointer(pointerId);
        }
      };
      window.addEventListener("pointerup", onWindowEnd, true);
      window.addEventListener("pointercancel", onWindowEnd, true);
      drag.cleanupWindowListeners = () => {
        window.removeEventListener("pointerup", onWindowEnd, true);
        window.removeEventListener("pointercancel", onWindowEnd, true);
      };
    },
    [cancelStripMomentum, finishStripPointer]
  );

  const handleStripPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = stripDragRef.current;
      if (drag.pointerId !== event.pointerId) return;
      if ((event.buttons & 1) === 0) {
        finishStripPointer(event.pointerId);
        return;
      }
      const el = stripRef.current;
      if (!el) return;

      const dx = event.clientX - drag.startX;
      if (!drag.dragging) {
        if (Math.abs(dx) < STRIP_DRAG_THRESHOLD_PX) return;
        drag.dragging = true;
        drag.suppressClick = true;
        setIsStripDragging(true);
        try {
          el.setPointerCapture(event.pointerId);
        } catch {
          // Ignore if pointer cannot be captured.
        }
      }

      event.preventDefault();
      const now = performance.now();
      const dt = Math.max(1, now - drag.lastTime);
      const instantVelocity = (event.clientX - drag.lastX) / dt;
      drag.velocityX = drag.velocityX * 0.4 + instantVelocity * 0.6;
      drag.lastX = event.clientX;
      drag.lastTime = now;

      el.scrollLeft = drag.startScrollLeft - dx;
    },
    [finishStripPointer]
  );

  const handleStripPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      finishStripPointer(event.pointerId);
    },
    [finishStripPointer]
  );

  const handleStripClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!stripDragRef.current.suppressClick) return;
      stripDragRef.current.suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
    []
  );

  const handleJumpTo = useCallback(
    (targetIdx: number, event: ReactMouseEvent<HTMLButtonElement>) => {
      if (event.detail > 0) {
        event.currentTarget.blur();
      }
      const clamped = Math.max(0, Math.min(images.length - 1, targetIdx));
      if (clamped !== currentIndex) {
        onIndexChange(clamped);
      }
    },
    [currentIndex, images.length, onIndexChange]
  );

  const triggerSlideRetry = useCallback((slideId: number) => {
    setRetriedSlideGen((prev) => ({
      ...prev,
      [slideId]: (prev[slideId] ?? 0) + 1,
    }));
  }, []);

  const resolvedWidth = meta?.width ?? current?.width ?? null;
  const resolvedHeight = meta?.height ?? current?.height ?? null;
  const sizeLabel =
    resolvedWidth && resolvedHeight
      ? `${resolvedWidth} × ${resolvedHeight}`
      : "—";
  const orientationLabel = formatOrientation(
    meta?.orientation,
    resolvedWidth,
    resolvedHeight
  );

  const isZoomed = zoomLevel > 1.05;
  const canGoPrev = currentIndex > 0;
  const canGoNext = currentIndex < images.length - 1;
  const sheetOccludesStrip = !isDesktop && metaOpen;

  const hud =
    open && portalHost
      ? createPortal(
          <>
            <div
              className="pointer-events-auto absolute left-3 top-3 z-[10002] flex max-w-[calc(100vw-200px)] items-center gap-2 rounded-full border border-border bg-surface/85 px-3.5 py-1.5 backdrop-blur-md sm:left-4 sm:top-4 sm:max-w-md"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="min-w-0 truncate text-xs font-medium text-foreground">
                {parsedTitle.primaryTitle}
              </span>
              {brandIssueLabel && (
                <span className="hidden shrink-0 text-[11px] text-subtle md:inline">
                  {brandIssueLabel}
                </span>
              )}
              <span className="shrink-0 text-xs tabular-nums text-muted">
                {activePos} / {displayTotal}
              </span>
            </div>

            <div
              className="pointer-events-auto absolute right-3 top-3 z-[10002] flex items-center gap-0.5 rounded-full border border-border bg-surface/85 p-1 backdrop-blur-md sm:right-4 sm:top-4 sm:gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="hidden items-center sm:inline-flex">
                <button
                  type="button"
                  onClick={() => zoomRef.current?.zoomOut()}
                  disabled={zoomLevel <= 1.01}
                  aria-label="缩小"
                  title="缩小 (-)"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={() => zoomRef.current?.changeZoom(1)}
                  aria-label="重置缩放"
                  title="点击重置缩放 (0)"
                  className={`min-w-[44px] rounded-full px-1.5 py-1 text-[11px] font-medium tabular-nums transition-[background-color,color] duration-150 ease-[var(--ease-out)] ${
                    isZoomed
                      ? "bg-surface-hover text-foreground"
                      : "text-muted hover:text-foreground"
                  }`}
                >
                  {Math.round(zoomLevel * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => zoomRef.current?.zoomIn()}
                  aria-label="放大"
                  title="放大 (+)"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <span
                  className="mx-1 h-4 w-px bg-border"
                  aria-hidden="true"
                />
              </div>

              <button
                type="button"
                onClick={() => setStripOpen((v) => !v)}
                aria-pressed={stripOpen && !sheetOccludesStrip}
                aria-label={stripOpen ? "收起缩略图栏" : "展开缩略图栏"}
                title="缩略图栏 (T)"
                className={`flex h-9 w-9 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 sm:h-8 sm:w-8 ${
                  stripOpen && !sheetOccludesStrip
                    ? "bg-surface-hover text-foreground"
                    : "text-muted hover:bg-surface-hover hover:text-foreground"
                }`}
              >
                <PanelBottom className="h-4 w-4" strokeWidth={1.75} />
              </button>

              {current && (
                <a
                  href={imageUrl(current.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="查看原图"
                  title="新标签页打开原图"
                  className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 sm:h-8 sm:w-8"
                >
                  <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                </a>
              )}

              <button
                type="button"
                onClick={() => setMetaOpen((v) => !v)}
                aria-pressed={metaOpen}
                aria-label={metaOpen ? "收起图片信息" : "展开图片信息"}
                title="图片信息 (I)"
                className={`flex h-9 w-9 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 sm:h-8 sm:w-8 ${
                  metaOpen
                    ? "bg-surface-hover text-foreground"
                    : "text-muted hover:bg-surface-hover hover:text-foreground"
                }`}
              >
                <Info className="h-4 w-4" strokeWidth={1.75} />
              </button>

              <button
                type="button"
                onClick={requestClose}
                aria-label="关闭灯箱"
                title="关闭 (Esc)"
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 sm:h-8 sm:w-8"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>

            {stripOpen && (
              <div
                className="pointer-events-auto absolute bottom-3 left-1/2 z-[10002] w-fit max-w-[calc(100vw-24px)] -translate-x-1/2 rounded-2xl border border-border bg-surface/85 px-1.5 py-1.5 backdrop-blur-md sm:bottom-4 sm:max-w-[min(88vw,860px)]"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div
                  ref={stripRef}
                  role="region"
                  aria-label="缩略图导航"
                  data-dragging={isStripDragging ? "true" : undefined}
                  onScroll={handleStripScroll}
                  onWheel={handleStripWheel}
                  onPointerDown={handleStripPointerDown}
                  onPointerMove={handleStripPointerMove}
                  onPointerUp={handleStripPointerUp}
                  onPointerCancel={handleStripPointerUp}
                  onClickCapture={handleStripClickCapture}
                  className={`group/strip relative max-w-full select-none overflow-x-auto px-1 py-0.5 touch-pan-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
                    isStripDragging
                      ? "cursor-grabbing [&_button]:cursor-grabbing"
                      : stripCanScroll
                        ? "cursor-grab"
                        : ""
                  }`}
                >
                  <div className="flex w-fit items-center gap-2">
                    {images.map((img, idx) => (
                      <FilmstripThumb
                        key={img.id}
                        imageId={img.id}
                        index={idx}
                        active={idx === currentIndex}
                        shouldLoad={
                          loadedThumbIds.has(img.id) ||
                          Math.abs(idx - currentIndex) <= 6
                        }
                        widthPx={thumbWidths[idx] ?? THUMB_DEFAULT_WIDTH_PX}
                        onSelect={handleJumpTo}
                      />
                    ))}

                    {images.length < displayTotal && (
                      <button
                        type="button"
                        onClick={() => {
                          void onRequestMore?.();
                        }}
                        disabled={loadingMore}
                        className="flex h-12 shrink-0 items-center justify-center rounded-lg bg-background/60 px-2.5 text-[11px] font-medium tabular-nums text-muted transition-[background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-50"
                      >
                        {loadingMore
                          ? "加载中…"
                          : `+${displayTotal - images.length}P`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {sheetOccludesStrip && (
              <div
                role="presentation"
                onClick={(e) => {
                  e.stopPropagation();
                  setMetaOpen(false);
                }}
                className="absolute inset-0 z-[10002] bg-transparent"
              />
            )}

            <aside
              aria-label="图片信息"
              aria-hidden={!metaOpen}
              inert={!metaOpen}
              onClick={(e) => e.stopPropagation()}
              className={
                isDesktop
                  ? `absolute right-4 top-16 z-[10003] flex max-h-[calc(100vh-168px)] w-80 origin-top-right flex-col overflow-hidden rounded-2xl border border-border bg-surface/92 backdrop-blur-xl transition-[opacity,transform] duration-150 ease-[var(--ease-out)] ${
                      metaOpen
                        ? "scale-100 opacity-100"
                        : "pointer-events-none scale-95 opacity-0"
                    }`
                  : `absolute inset-x-3 bottom-3 z-[10003] flex max-h-[54vh] flex-col overflow-hidden rounded-2xl border border-border bg-surface/95 backdrop-blur-xl transition-[opacity,transform] duration-200 ease-[var(--ease-out)] ${
                      metaOpen
                        ? "translate-y-0 opacity-100"
                        : "pointer-events-none translate-y-4 opacity-0"
                    }`
              }
            >
              {!isDesktop && (
                <div className="flex justify-center pt-2" aria-hidden="true">
                  <span className="h-1 w-9 rounded-full bg-border" />
                </div>
              )}

              <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-4">
                <h2 className="text-xs font-medium text-foreground">图片信息</h2>
                <div className="flex items-center gap-1">
                  {!isDesktop && (
                    <>
                      <button
                        type="button"
                        disabled={!canGoPrev}
                        onClick={() => controllerRef.current?.prev()}
                        aria-label="上一张"
                        className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 disabled:opacity-35"
                      >
                        <ChevronLeft className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                      <button
                        type="button"
                        disabled={!canGoNext && !canLoadMore}
                        onClick={advanceNext}
                        aria-label="下一张"
                        className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 disabled:opacity-35"
                      >
                        <ChevronRight className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setMetaOpen(false)}
                    aria-label="关闭图片信息"
                    title="收起 (I)"
                    className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 sm:h-7 sm:w-7"
                  >
                    <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-xs">
                <dl className="divide-y divide-border border-b border-border">
                  <div className="flex items-center justify-between py-2">
                    <dt className="text-[11px] text-muted">尺寸</dt>
                    <dd className="font-medium tabular-nums text-foreground">
                      {sizeLabel}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <dt className="text-[11px] text-muted">画幅</dt>
                    <dd className="font-medium text-foreground">
                      {orientationLabel}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2">
                    <dt className="text-[11px] text-muted">图片 ID</dt>
                    <dd className="font-mono font-medium tabular-nums text-foreground">
                      {current?.id ?? "—"}
                    </dd>
                  </div>
                </dl>

                {metaLoading && !meta && (
                  <p className="text-muted">加载标签与所属图集…</p>
                )}

                {!metaLoading && metaError && !meta && (
                  <p className="text-muted">暂无扩展标签信息</p>
                )}

                {meta?.gallery && (
                  <div>
                    <p className="text-[11px] text-muted">所属图集</p>
                    <div className="mt-1.5 space-y-2">
                      {/* Keep Link inside YARL portal; avoid closing before Next navigation runs */}
                      <Link
                        href={`/gallery/${meta.gallery.id}`}
                        className="block font-medium text-foreground underline-offset-4 transition-colors duration-150 hover:text-muted hover:underline"
                      >
                        {parseGalleryTitle(meta.gallery.title).primaryTitle}
                      </Link>
                      {meta.gallery.category && (
                        <div>
                          <Link
                            href={`/?category=${encodeURIComponent(meta.gallery.category)}`}
                            className="inline-block rounded-md border border-border bg-background/70 px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                          >
                            {meta.gallery.category}
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {meta?.tags && meta.tags.length > 0 && (
                  <div className="border-t border-border pt-3">
                    <p className="text-[11px] text-muted">标签</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {meta.tags.map((tag) => (
                        <Link
                          key={tag}
                          href={`/search?tag=${encodeURIComponent(tag)}`}
                          className="rounded-md border border-border bg-background/70 px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                        >
                          #{tag}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </>,
          portalHost
        )
      : null;

  return (
    <>
      <Lightbox
        open={open}
        close={onClose}
        index={currentIndex}
        slides={slides}
        plugins={[Zoom]}
        noScroll={{ disabled: true }}
        on={{
          view: handleView,
          zoom: ({ zoom }) => setZoomLevel(zoom),
          exiting: () => {
            if (Math.abs(window.scrollY - savedScrollYRef.current) > 1) {
              window.scrollTo(0, savedScrollYRef.current);
            }
          },
        }}
        portal={{
          container: {
            className: "theme-dark",
            style: { backgroundColor: "transparent" },
            onFocus: (event) => {
              if (
                !triggerElementRef.current &&
                event.relatedTarget instanceof HTMLElement &&
                !event.relatedTarget.closest(".yarl__portal")
              ) {
                triggerElementRef.current = event.relatedTarget;
              }
            },
          },
        }}
        carousel={{
          finite: true,
          preload: 2,
          padding: "0px",
        }}
        controller={{
          ref: controllerRef,
          closeOnBackdropClick: true,
          closeOnPullDown: true,
        }}
        animation={{
          fade: 160,
          swipe: 200,
          navigation: 0,
          zoom: 160,
        }}
        zoom={{
          ref: zoomRef,
          scrollToZoom: true,
          maxZoomPixelRatio: 4,
          zoomInMultiplier: 1.6,
          wheelZoomDistanceFactor: 180,
          pinchZoomV4: true,
          doubleClickMaxStops: 2,
        }}
        styles={{
          container: {
            backgroundColor:
              "color-mix(in srgb, var(--background) 85%, transparent)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
          },
          slide: {
            paddingTop: isDesktop ? "64px" : "60px",
            paddingBottom: stripOpen ? (isDesktop ? "92px" : "88px") : "20px",
            paddingLeft: isDesktop ? "76px" : "8px",
            paddingRight: isDesktop ? "76px" : "8px",
          },
        }}
        toolbar={{ buttons: [] }}
        render={{
          buttonClose: () => null,
          buttonZoom: () => null,
          slide: ({ slide }) => {
            const slideWithId = slide as {
              id?: number;
              alt?: string;
            };
            const slideId = slideWithId.id;
            const retryGen = slideId ? retriedSlideGen[slideId] ?? 0 : 0;
            if (!slideId || retryGen === 0) {
              return undefined;
            }
            return (
              <RemoteImage
                key={`${slideId}-${retryGen}`}
                id={slideId}
                alt={slideWithId.alt ?? ""}
                fill={false}
                priority
                className="max-h-full max-w-full select-none object-contain"
              />
            );
          },
          iconLoading: () => (
            <div
              className="h-6 w-6 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground"
              aria-label="图片加载中"
            />
          ),
          iconError: () => (
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-surface/90 px-5 py-4 text-center backdrop-blur-md"
            >
              <p className="text-xs text-muted">图片加载失败</p>
              {current && (
                <button
                  type="button"
                  onClick={() => triggerSlideRetry(current.id)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-background/80 px-3.5 py-1.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
                >
                  <RotateCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>重试</span>
                </button>
              )}
            </div>
          ),
          buttonPrev: () =>
            canGoPrev ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  controllerRef.current?.prev();
                }}
                aria-label="上一张"
                title="上一张 (← / A)"
                className={`absolute left-4 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-surface/85 text-foreground backdrop-blur-md transition-[background-color,transform,opacity] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 sm:flex ${
                  isZoomed ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
              >
                <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
              </button>
            ) : null,
          buttonNext: () =>
            canGoNext || canLoadMore ? (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  advanceNext();
                }}
                aria-label={canGoNext ? "下一张" : "加载更多图片"}
                title={canGoNext ? "下一张 (→ / D)" : "加载后续图片"}
                className={`absolute right-4 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-surface/85 text-foreground backdrop-blur-md transition-[background-color,transform,opacity] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95 sm:flex ${
                  isZoomed ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
              >
                <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
              </button>
            ) : null,
        }}
      />

      {hud}
    </>
  );
}
