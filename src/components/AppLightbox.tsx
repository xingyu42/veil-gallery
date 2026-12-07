"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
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
  Eye,
  EyeOff,
  Info,
  Minus,
  PanelBottom,
  Plus,
  RotateCw,
  X,
} from "lucide-react";
import "yet-another-react-lightbox/styles.css";

import { imageUrl } from "@/lib/image-url";
import { parseGalleryTitle } from "@/lib/gallery-title";
import {
  FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX,
  computeFilmstripOffsets,
  computeFilmstripScrollLeftForIndex,
  computeFilmstripVirtualRange,
} from "@/lib/lightbox-filmstrip";
import {
  LIGHTBOX_DOUBLE_CLICK_DELAY_MS,
  LIGHTBOX_DOUBLE_TAP_DELAY_MS,
  LIGHTBOX_DOUBLE_TAP_MAX_DIST_PX,
  LIGHTBOX_SHEET_PULL_START_PX,
  computePullDismissState,
  computeSheetPullUpOffsetPx,
  isStageTapGesture,
  parsePullOffsetPx,
  resolveImageMetadataSections,
  resolveLightboxHudState,
  shouldTriggerSheetOpenFromSwipeUp,
} from "@/lib/lightbox-layout";
import { useLightboxTouchContainment } from "@/lib/lightbox-touch-containment";
import {
  LIGHTBOX_ZOOM_PILL_HIDE_MS,
  computeSmartZoomStops,
  formatZoomPercent,
  resolveNextSmartZoom,
} from "@/lib/lightbox-zoom";
import type { GalleryImage, ImageMeta } from "@/lib/types";

const THUMB_HEIGHT_PX = 48;
const THUMB_DEFAULT_WIDTH_PX = 36;
const THUMB_GAP_PX = 8;
const STRIP_DRAG_THRESHOLD_PX = 5;
const SHEET_DISMISS_THRESHOLD_PX = 48;
const LIGHTBOX_IMMERSIVE_HINT_HIDE_MS = 2200;

interface Props {
  images: GalleryImage[];
  index: number | null;
  total: number;
  title: string;
  galleryId?: number;
  seriesNumber?: string | null;
  canLoadMore?: boolean;
  loadingMore?: boolean;
  loadMoreError?: string | null;
  onClose: () => void;
  onIndexChange: (index: number) => void;
  onRequestMore?: () => void | Promise<unknown>;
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
  galleryId,
  seriesNumber,
  canLoadMore = false,
  loadingMore = false,
  loadMoreError = null,
  onClose,
  onIndexChange,
  onRequestMore,
}: Props) {
  const [stripOpen, setStripOpen] = useState(true);
  const [metaOpen, setMetaOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [zoomPillVisible, setZoomPillVisible] = useState(false);
  const [immersiveHintVisible, setImmersiveHintVisible] = useState(false);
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
  const [metaRetryGen, setMetaRetryGen] = useState(0);
  const [stripCanScroll, setStripCanScroll] = useState(false);
  const [isStripDragging, setIsStripDragging] = useState(false);
  const [sheetDragY, setSheetDragY] = useState(0);
  const [sheetPullUpPx, setSheetPullUpPx] = useState(0);
  const [stripViewport, setStripViewport] = useState<{
    scrollLeft: number;
    clientWidth: number;
  }>({
    scrollLeft: 0,
    clientWidth: FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX,
  });
  const stripViewportRef = useRef(stripViewport);
  stripViewportRef.current = stripViewport;

  const controllerRef = useRef<ControllerRef | null>(null);
  const zoomRef = useRef<ZoomRef | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const zoomPillTimerRef = useRef<number | null>(null);
  const immersiveHintTimerRef = useRef<number | null>(null);
  const prevZoomLevelRef = useRef(1);
  const pendingAdvanceAfterLoadRef = useRef(false);
  const prevImagesLenRef = useRef(images.length);
  const sheetDragRef = useRef<{
    pointerId: number | null;
    startY: number;
  }>({
    pointerId: null,
    startY: 0,
  });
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
  const isExitingRef = useRef(false);
  const metaToggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const metaAsideRef = useRef<HTMLElement | null>(null);
  const prevMetaOpenRef = useRef(false);

  const open = index !== null;
  const currentIndex = index ?? 0;
  const current = open ? (images[currentIndex] ?? null) : null;
  const displayTotal = Math.max(total, images.length);
  const activePos = currentIndex + 1;
  const portalHost = useYarlPortalHost(open);

  const parsedTitle = useMemo(
    () => parseGalleryTitle(title, seriesNumber),
    [title, seriesNumber]
  );
  const brandIssueLabel = useMemo(
    () => [parsedTitle.brand, parsedTitle.issue].filter(Boolean).join(" "),
    [parsedTitle.brand, parsedTitle.issue]
  );

  const thumbWidths = useMemo(
    () => images.map((img) => thumbWidthForImage(img)),
    [images]
  );

  const thumbOffsets = useMemo(
    () => computeFilmstripOffsets(thumbWidths, THUMB_GAP_PX),
    [thumbWidths]
  );

  const virtualRange = useMemo(
    () =>
      computeFilmstripVirtualRange({
        starts: thumbOffsets.starts,
        widths: thumbWidths,
        totalWidth: thumbOffsets.totalWidth,
        scrollLeft: stripViewport.scrollLeft,
        viewportWidth: stripViewport.clientWidth,
      }),
    [thumbOffsets, thumbWidths, stripViewport]
  );

  useLightboxTouchContainment(portalHost, open);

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

  const clearZoomPillTimer = useCallback(() => {
    if (zoomPillTimerRef.current !== null) {
      window.clearTimeout(zoomPillTimerRef.current);
      zoomPillTimerRef.current = null;
    }
  }, []);

  const clearImmersiveHintTimer = useCallback(() => {
    if (immersiveHintTimerRef.current !== null) {
      window.clearTimeout(immersiveHintTimerRef.current);
      immersiveHintTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearZoomPillTimer, [clearZoomPillTimer]);
  useEffect(() => clearImmersiveHintTimer, [clearImmersiveHintTimer]);

  useEffect(() => {
    clearImmersiveHintTimer();
    if (!open || chromeVisible) {
      setImmersiveHintVisible(false);
      return;
    }
    setImmersiveHintVisible(true);
    immersiveHintTimerRef.current = window.setTimeout(() => {
      immersiveHintTimerRef.current = null;
      setImmersiveHintVisible(false);
    }, LIGHTBOX_IMMERSIVE_HINT_HIDE_MS);
    return clearImmersiveHintTimer;
  }, [open, chromeVisible, clearImmersiveHintTimer]);

  useEffect(() => {
    isExitingRef.current = false;
    if (!open) {
      setMetaOpen(false);
      setChromeVisible(true);
      setMeta(null);
      setMetaLoading(false);
      setMetaError(null);
      setZoomLevel(1);
      prevZoomLevelRef.current = 1;
      clearZoomPillTimer();
      setZoomPillVisible(false);
      setSheetDragY(0);
      setSheetPullUpPx(0);
      sheetDragRef.current.pointerId = null;
      pendingAdvanceAfterLoadRef.current = false;
      prevMetaOpenRef.current = false;
    }
  }, [open, clearZoomPillTimer]);

  useEffect(() => {
    if (!open || !portalHost) return;
    const portalEl = portalHost as HTMLElement;
    let containerObserver: MutationObserver | null = null;
    let hostObserver: MutationObserver | null = null;
    const reducedMotionMql =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const applyPullState = (containerEl: HTMLElement) => {
      if (isExitingRef.current) return;
      const rawOffset = containerEl.style.getPropertyValue("--yarl__pull_offset");
      const offsetPx = parsePullOffsetPx(rawOffset);
      const reducedMotion = Boolean(reducedMotionMql?.matches);
      const pullState = computePullDismissState(offsetPx, { reducedMotion });

      if (pullState.active) {
        portalEl.setAttribute("data-pulling", "true");
      } else {
        portalEl.removeAttribute("data-pulling");
      }
      portalEl.style.setProperty("--veil-pull-scale", String(pullState.photoScale));
      portalEl.style.setProperty(
        "--veil-pull-backdrop-opacity",
        String(pullState.backdropOpacity)
      );
      portalEl.style.setProperty(
        "--veil-pull-hud-opacity",
        String(pullState.hudOpacity)
      );
    };

    const bindContainer = (): boolean => {
      const containerEl = portalHost.querySelector(
        ".yarl__container"
      ) as HTMLElement | null;
      if (!containerEl) return false;
      applyPullState(containerEl);
      containerObserver = new MutationObserver(() => applyPullState(containerEl));
      containerObserver.observe(containerEl, {
        attributes: true,
        attributeFilter: ["style"],
      });
      return true;
    };

    if (!bindContainer()) {
      hostObserver = new MutationObserver(() => {
        if (bindContainer()) {
          hostObserver?.disconnect();
          hostObserver = null;
        }
      });
      hostObserver.observe(portalEl, { childList: true, subtree: true });
    }

    return () => {
      containerObserver?.disconnect();
      hostObserver?.disconnect();
      if (!isExitingRef.current) {
        portalEl.removeAttribute("data-pulling");
        portalEl.style.removeProperty("--veil-pull-scale");
        portalEl.style.removeProperty("--veil-pull-backdrop-opacity");
        portalEl.style.removeProperty("--veil-pull-hud-opacity");
      }
    };
  }, [open, portalHost]);

  useEffect(() => {
    if (!metaOpen || isDesktop) {
      setSheetDragY(0);
      sheetDragRef.current.pointerId = null;
    }
    if (metaOpen || isDesktop) {
      setSheetPullUpPx(0);
    }
  }, [metaOpen, isDesktop]);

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
    setMetaError(null);
    setZoomLevel(1);
    prevZoomLevelRef.current = 1;
    clearZoomPillTimer();
    setZoomPillVisible(false);
    setSheetPullUpPx(0);
  }, [current?.id, clearZoomPillTimer]);

  const syncVisibleThumbnails = useCallback(() => {
    if (!open || !stripOpen || images.length === 0) return;
    const el = stripRef.current;
    let viewLeft = stripViewportRef.current.scrollLeft;
    let viewWidth = stripViewportRef.current.clientWidth;
    if (el) {
      const canScroll = el.scrollWidth > el.clientWidth + 1;
      setStripCanScroll((prev) => (prev === canScroll ? prev : canScroll));
      viewLeft = el.scrollLeft;
      viewWidth = el.clientWidth > 0 ? el.clientWidth : FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX;
      stripViewportRef.current = { scrollLeft: viewLeft, clientWidth: viewWidth };
      setStripViewport((prev) =>
        Math.abs(prev.scrollLeft - viewLeft) < 0.5 &&
        Math.abs(prev.clientWidth - viewWidth) < 0.5
          ? prev
          : { scrollLeft: viewLeft, clientWidth: viewWidth }
      );
    }
    const viewRight = viewLeft + viewWidth;
    const activeRange = computeFilmstripVirtualRange({
      starts: thumbOffsets.starts,
      widths: thumbWidths,
      totalWidth: thumbOffsets.totalWidth,
      scrollLeft: viewLeft,
      viewportWidth: viewWidth,
    });

    setLoadedThumbIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      const scanStart = Math.max(
        0,
        Math.min(activeRange.startIndex, currentIndex - 6)
      );
      const scanEnd = Math.min(
        images.length - 1,
        Math.max(activeRange.endIndex, currentIndex + 6)
      );
      for (let idx = scanStart; idx <= scanEnd; idx += 1) {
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
  }, [
    open,
    stripOpen,
    images,
    thumbOffsets,
    thumbWidths,
    currentIndex,
  ]);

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
    if (!open || !stripOpen || !portalHost) return;
    cancelStripMomentum();
    const el = stripRef.current;
    const viewportWidth =
      el && el.clientWidth > 0
        ? el.clientWidth
        : FILMSTRIP_DEFAULT_VIEWPORT_WIDTH_PX;
    const nextScrollLeft = computeFilmstripScrollLeftForIndex({
      starts: thumbOffsets.starts,
      widths: thumbWidths,
      totalWidth: thumbOffsets.totalWidth,
      index: currentIndex,
      viewportWidth,
    });
    if (el) {
      el.scrollLeft = nextScrollLeft;
    }
    setStripViewport((prev) =>
      Math.abs(prev.scrollLeft - nextScrollLeft) < 0.5 &&
      Math.abs(prev.clientWidth - viewportWidth) < 0.5
        ? prev
        : { scrollLeft: nextScrollLeft, clientWidth: viewportWidth }
    );
    const raf = requestAnimationFrame(() => {
      syncVisibleThumbnailsRef.current();
    });
    return () => cancelAnimationFrame(raf);
  }, [
    open,
    stripOpen,
    portalHost,
    currentIndex,
    thumbOffsets,
    thumbWidths,
    cancelStripMomentum,
  ]);

  useEffect(() => {
    if (!current || !metaOpen) {
      setMetaLoading(false);
      return;
    }
    let cancelled = false;
    const imageId = current.id;
    setMetaLoading(true);
    setMetaError(null);

    const timer = window.setTimeout(() => {
      fetch(`/api/image/${imageId}/meta`, {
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
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [current, metaOpen, metaRetryGen]);

  useEffect(() => {
    if (
      open &&
      pendingAdvanceAfterLoadRef.current &&
      images.length > prevImagesLenRef.current &&
      currentIndex < images.length - 1
    ) {
      pendingAdvanceAfterLoadRef.current = false;
      onIndexChange(currentIndex + 1);
    }
    prevImagesLenRef.current = images.length;
  }, [open, images.length, currentIndex, onIndexChange]);

  useEffect(() => {
    if (
      !open ||
      currentIndex < images.length - 1 ||
      (Boolean(loadMoreError) && !loadingMore)
    ) {
      pendingAdvanceAfterLoadRef.current = false;
    }
  }, [open, currentIndex, images.length, loadMoreError, loadingMore]);

  const advanceNext = useCallback(() => {
    if (currentIndex < images.length - 1) {
      controllerRef.current?.next();
    } else if (canLoadMore && !loadingMore && onRequestMore) {
      pendingAdvanceAfterLoadRef.current = true;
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

  const hudState = resolveLightboxHudState({
    isDesktop,
    metaOpen,
    stripOpen,
    zoomLevel,
    chromeVisible,
  });
  const {
    isZoomed,
    chromeHidden,
    dockInsetPx,
    sheetOccludesStrip,
    stripInert,
    topHudHidden,
    navHidden,
    stagePadding,
  } = hudState;

  const stageStateRef = useRef({
    isDesktop,
    isZoomed,
    metaOpen,
    current,
    zoomLevel,
  });
  stageStateRef.current = {
    isDesktop,
    isZoomed,
    metaOpen,
    current,
    zoomLevel,
  };

  useEffect(() => {
    if (!open || !portalHost) return;
    const portalEl = portalHost as HTMLElement;
    let hostObserver: MutationObserver | null = null;
    let boundContainer: HTMLElement | null = null;
    const reducedMotionMql =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let singleTapTimer: number | null = null;
    let lastTap: { time: number; x: number; y: number } | null = null;
    let multiTouch = false;
    const activePointerIds = new Set<number>();
    let activePointer: {
      pointerId: number;
      pointerType: string;
      startX: number;
      startY: number;
      startTime: number;
      pullingSheet: boolean;
    } | null = null;

    const clearSingleTapTimer = () => {
      if (singleTapTimer !== null) {
        window.clearTimeout(singleTapTimer);
        singleTapTimer = null;
      }
    };

    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!target || typeof target !== "object") return false;
      const el = target as { closest?: (selector: string) => unknown };
      if (typeof el.closest !== "function") return false;
      return Boolean(el.closest('button, a, input, [role="button"]'));
    };

    const isZoomablePhotoTarget = (target: EventTarget | null): boolean => {
      if (!target || typeof target !== "object") return false;
      const el = target as {
        tagName?: string;
        closest?: (selector: string) => unknown;
      };
      if (el.tagName === "IMG") return true;
      if (typeof el.closest === "function") {
        return Boolean(el.closest(".yarl__slide_wrapper"));
      }
      return false;
    };

    const triggerSmartDoubleClickZoom = (
      containerEl: HTMLElement,
      clientX: number,
      clientY: number
    ) => {
      const zr = zoomRef.current;
      if (!zr || zr.disabled) return;
      const state = stageStateRef.current;
      const containerRect =
        typeof containerEl.getBoundingClientRect === "function"
          ? containerEl.getBoundingClientRect()
          : { left: 0, top: 0, width: 0, height: 0 };
      let viewportWidth = containerRect.width;
      let viewportHeight = containerRect.height;

      const currentSlideEl = containerEl.querySelector?.(
        ".yarl__slide_current"
      ) as HTMLElement | null;
      if (
        currentSlideEl &&
        typeof currentSlideEl.getBoundingClientRect === "function"
      ) {
        const slideRect = currentSlideEl.getBoundingClientRect();
        const cs =
          typeof window !== "undefined" &&
          typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(currentSlideEl)
            : null;
        const padX = cs
          ? (Number.parseFloat(cs.paddingLeft) || 0) +
            (Number.parseFloat(cs.paddingRight) || 0)
          : 0;
        const padY = cs
          ? (Number.parseFloat(cs.paddingTop) || 0) +
            (Number.parseFloat(cs.paddingBottom) || 0)
          : 0;
        const innerW = slideRect.width - padX;
        const innerH = slideRect.height - padY;
        if (innerW > 0 && innerH > 0) {
          viewportWidth = innerW;
          viewportHeight = innerH;
        }
      }

      const slideImg = containerEl.querySelector?.(
        ".yarl__slide_current img"
      ) as HTMLImageElement | null;
      const naturalWidth =
        slideImg && slideImg.naturalWidth > 0
          ? slideImg.naturalWidth
          : state.current?.width ?? null;
      const naturalHeight =
        slideImg && slideImg.naturalHeight > 0
          ? slideImg.naturalHeight
          : state.current?.height ?? null;

      const stops = computeSmartZoomStops({
        naturalWidth,
        naturalHeight,
        viewportWidth,
        viewportHeight,
        maxZoom: zr.maxZoom,
      });
      const currentZoom = zr.zoom || state.zoomLevel;
      const targetZoom = resolveNextSmartZoom(currentZoom, stops);
      if (Math.abs(targetZoom - currentZoom) <= 0.01) return;

      const dx =
        targetZoom <= 1.01
          ? 0
          : clientX - containerRect.left - containerRect.width / 2;
      const dy =
        targetZoom <= 1.01
          ? 0
          : clientY - containerRect.top - containerRect.height / 2;
      zr.changeZoom(targetZoom, false, dx, dy);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (isInteractiveTarget(event.target)) return;

      clearSingleTapTimer();

      activePointerIds.add(event.pointerId);
      if (activePointerIds.size > 1) {
        multiTouch = true;
        activePointer = null;
        lastTap = null;
        setSheetPullUpPx(0);
        return;
      }

      activePointer = {
        pointerId: event.pointerId,
        pointerType: event.pointerType || "mouse",
        startX: event.clientX,
        startY: event.clientY,
        startTime: event.timeStamp || Date.now(),
        pullingSheet: false,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (multiTouch || !activePointer || activePointer.pointerId !== event.pointerId) {
        return;
      }
      const state = stageStateRef.current;
      if (state.isDesktop || state.isZoomed || state.metaOpen) return;

      const dx = event.clientX - activePointer.startX;
      const dy = event.clientY - activePointer.startY;
      const reducedMotion = Boolean(reducedMotionMql?.matches);

      if (dy < -LIGHTBOX_SHEET_PULL_START_PX && -dy > Math.abs(dx) * 1.2) {
        activePointer.pullingSheet = true;
        clearSingleTapTimer();
        lastTap = null;
        setSheetPullUpPx(
          computeSheetPullUpOffsetPx({ deltaX: dx, deltaY: dy, reducedMotion })
        );
      } else if (activePointer.pullingSheet) {
        setSheetPullUpPx(
          computeSheetPullUpOffsetPx({ deltaX: dx, deltaY: dy, reducedMotion })
        );
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      activePointerIds.delete(event.pointerId);
      if (multiTouch) {
        if (activePointerIds.size === 0) multiTouch = false;
        activePointer = null;
        return;
      }
      if (!activePointer || activePointer.pointerId !== event.pointerId) return;

      const gesture = activePointer;
      activePointer = null;
      const dx = event.clientX - gesture.startX;
      const dy = event.clientY - gesture.startY;
      const now = event.timeStamp || Date.now();
      const durationMs = Math.max(1, now - gesture.startTime);
      const state = stageStateRef.current;

      setSheetPullUpPx(0);

      if (
        !state.isDesktop &&
        !state.isZoomed &&
        !state.metaOpen &&
        shouldTriggerSheetOpenFromSwipeUp({ deltaX: dx, deltaY: dy, durationMs })
      ) {
        clearSingleTapTimer();
        lastTap = null;
        setChromeVisible(true);
        setMetaOpen(true);
        return;
      }

      if (gesture.pullingSheet) return;

      if (!isStageTapGesture({ dx, dy, pointerCount: 1 })) {
        lastTap = null;
        return;
      }

      const delayMs =
        gesture.pointerType === "touch"
          ? LIGHTBOX_DOUBLE_TAP_DELAY_MS
          : LIGHTBOX_DOUBLE_CLICK_DELAY_MS;
      const isDoubleTap =
        lastTap !== null &&
        gesture.startTime - lastTap.time <= delayMs &&
        Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <=
          LIGHTBOX_DOUBLE_TAP_MAX_DIST_PX;

      if (isDoubleTap && isZoomablePhotoTarget(event.target) && boundContainer) {
        clearSingleTapTimer();
        lastTap = null;
        triggerSmartDoubleClickZoom(boundContainer, event.clientX, event.clientY);
        return;
      }

      lastTap = { time: now, x: event.clientX, y: event.clientY };

      if (!state.isDesktop && !state.isZoomed && !state.metaOpen) {
        clearSingleTapTimer();
        singleTapTimer = window.setTimeout(() => {
          singleTapTimer = null;
          lastTap = null;
          const latest = stageStateRef.current;
          if (!latest.isDesktop && !latest.isZoomed && !latest.metaOpen) {
            setChromeVisible((v) => !v);
          }
        }, LIGHTBOX_DOUBLE_TAP_DELAY_MS);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      activePointerIds.delete(event.pointerId);
      if (activePointerIds.size === 0) multiTouch = false;
      if (activePointer?.pointerId === event.pointerId) {
        activePointer = null;
        setSheetPullUpPx(0);
      }
    };

    const bindContainer = (): boolean => {
      const containerEl = portalHost.querySelector(
        ".yarl__container"
      ) as HTMLElement | null;
      if (!containerEl) return false;
      boundContainer = containerEl;
      containerEl.addEventListener("pointerdown", onPointerDown);
      containerEl.addEventListener("pointermove", onPointerMove);
      containerEl.addEventListener("pointerup", onPointerUp);
      containerEl.addEventListener("pointercancel", onPointerCancel);
      return true;
    };

    if (!bindContainer()) {
      hostObserver = new MutationObserver(() => {
        if (bindContainer()) {
          hostObserver?.disconnect();
          hostObserver = null;
        }
      });
      hostObserver.observe(portalEl, { childList: true, subtree: true });
    }

    return () => {
      clearSingleTapTimer();
      hostObserver?.disconnect();
      if (boundContainer) {
        boundContainer.removeEventListener("pointerdown", onPointerDown);
        boundContainer.removeEventListener("pointermove", onPointerMove);
        boundContainer.removeEventListener("pointerup", onPointerUp);
        boundContainer.removeEventListener("pointercancel", onPointerCancel);
      }
    };
  }, [open, portalHost]);

  useEffect(() => {
    if (!open || (!isZoomed && !chromeHidden)) return;
    const activeEl = document.activeElement;
    if (!(activeEl instanceof HTMLElement)) return;
    const inHiddenNavOrStrip =
      (navHidden || stripInert) &&
      Boolean(activeEl.closest("[data-lightbox-nav], [data-lightbox-strip]"));
    const inHiddenTop =
      topHudHidden &&
      Boolean(
        activeEl.closest(
          "[data-lightbox-top-title], [data-lightbox-top-toolbar]"
        )
      );
    const inHiddenAside =
      chromeHidden && Boolean(metaAsideRef.current?.contains(activeEl));
    if (inHiddenNavOrStrip || inHiddenTop || inHiddenAside) {
      controllerRef.current?.focus();
    }
  }, [open, isZoomed, chromeHidden, navHidden, stripInert, topHudHidden]);

  useEffect(() => {
    const wasOpen = prevMetaOpenRef.current;
    prevMetaOpenRef.current = metaOpen;
    if (!open || !wasOpen || metaOpen) return;
    const activeEl = document.activeElement;
    const focusInAside =
      activeEl instanceof HTMLElement &&
      Boolean(metaAsideRef.current?.contains(activeEl));
    if (focusInAside || activeEl === document.body) {
      if (!topHudHidden && metaToggleButtonRef.current) {
        metaToggleButtonRef.current.focus({ preventScroll: true });
      } else {
        controllerRef.current?.focus();
      }
    }
  }, [open, metaOpen, topHudHidden]);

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
          if (!isZoomed && !insideContainer) {
            event.preventDefault();
            controllerRef.current?.prev();
          }
          break;
        case "a":
        case "A":
          event.preventDefault();
          controllerRef.current?.prev();
          break;
        case "ArrowRight":
          // Handle batch edge even inside container where YARL finite mode disables ArrowRight.
          if (
            !isZoomed &&
            (!insideContainer || currentIndex >= images.length - 1)
          ) {
            event.preventDefault();
            advanceNext();
          }
          break;
        case "d":
        case "D":
          event.preventDefault();
          advanceNext();
          break;
        case "Escape":
          if (metaOpen) {
            event.preventDefault();
            event.stopPropagation();
            setMetaOpen(false);
          } else if (!chromeVisible) {
            event.preventDefault();
            event.stopPropagation();
            setChromeVisible(true);
          } else if (!insideContainer) {
            event.preventDefault();
            requestClose();
          }
          break;
        case "h":
        case "H":
          event.preventDefault();
          setChromeVisible((prev) => {
            const next = !prev;
            if (!next) {
              setMetaOpen(false);
            }
            return next;
          });
          break;
        case "i":
        case "I":
          event.preventDefault();
          if (!chromeVisible) {
            setChromeVisible(true);
            setMetaOpen(true);
          } else {
            setMetaOpen((v) => !v);
          }
          break;
        case "t":
        case "T":
          event.preventDefault();
          if (!chromeVisible) {
            setChromeVisible(true);
            setStripOpen(true);
          } else {
            setStripOpen((v) => !v);
          }
          break;
        case "+":
        case "=":
          event.preventDefault();
          event.stopPropagation();
          zoomRef.current?.zoomIn();
          break;
        case "-":
          event.preventDefault();
          event.stopPropagation();
          zoomRef.current?.zoomOut();
          break;
        case "0":
          event.preventDefault();
          event.stopPropagation();
          zoomRef.current?.changeZoom(1);
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [
    open,
    metaOpen,
    chromeVisible,
    isZoomed,
    currentIndex,
    images.length,
    advanceNext,
    requestClose,
  ]);

  const handleZoomChange = useCallback(
    ({ zoom }: { zoom: number }) => {
      const prevZoom = prevZoomLevelRef.current;
      prevZoomLevelRef.current = zoom;
      setZoomLevel(zoom);
      if (!isDesktop) return;
      const meaningfulChange =
        Math.abs(zoom - prevZoom) > 0.005 &&
        (zoom > 1.01 || prevZoom > 1.01);
      if (!meaningfulChange) return;
      setZoomPillVisible(true);
      clearZoomPillTimer();
      zoomPillTimerRef.current = window.setTimeout(() => {
        zoomPillTimerRef.current = null;
        setZoomPillVisible(false);
      }, LIGHTBOX_ZOOM_PILL_HIDE_MS);
    },
    [isDesktop, clearZoomPillTimer]
  );

  const handleView = useCallback(
    ({ index: newIndex }: { index: number }) => {
      onIndexChange(newIndex);
      setZoomLevel(1);
      prevZoomLevelRef.current = 1;
      clearZoomPillTimer();
      setZoomPillVisible(false);
      if (
        canLoadMore &&
        !loadingMore &&
        onRequestMore &&
        newIndex >= images.length - 4
      ) {
        void onRequestMore();
      }
    },
    [
      canLoadMore,
      images.length,
      loadingMore,
      onIndexChange,
      onRequestMore,
      clearZoomPillTimer,
    ]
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
      } catch {}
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
        } catch {}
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
      const clamped = Math.max(0, Math.min(images.length - 1, targetIdx));
      if (clamped !== currentIndex) {
        onIndexChange(clamped);
      }
      if (event.detail > 0) {
        controllerRef.current?.focus();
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

  const handleSheetPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (isDesktop || !metaOpen) return;
      if ((event.target as HTMLElement | null)?.closest("button")) return;
      sheetDragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {}
    },
    [isDesktop, metaOpen]
  );

  const handleSheetPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (sheetDragRef.current.pointerId !== event.pointerId) return;
      const dy = Math.max(0, event.clientY - sheetDragRef.current.startY);
      setSheetDragY(dy);
    },
    []
  );

  const handleSheetPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (sheetDragRef.current.pointerId !== event.pointerId) return;
      const dy = Math.max(0, event.clientY - sheetDragRef.current.startY);
      sheetDragRef.current.pointerId = null;
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {}
      setSheetDragY(0);
      if (dy >= SHEET_DISMISS_THRESHOLD_PX) {
        setMetaOpen(false);
      }
    },
    []
  );

  const handleSheetPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (sheetDragRef.current.pointerId !== event.pointerId) return;
      sheetDragRef.current.pointerId = null;
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {}
      setSheetDragY(0);
    },
    []
  );

  const metadataSections = useMemo(
    () =>
      resolveImageMetadataSections({
        current,
        meta,
        metaLoading,
        metaError,
        galleryId,
        seriesNumber,
        title,
      }),
    [current, meta, metaLoading, metaError, galleryId, seriesNumber, title]
  );
  const {
    isStaleMeta,
    hideStaleMeta,
    sizeLabel,
    orientationLabel,
    releaseDateLabel,
    models: metaModels,
    galleryParsed: metaGalleryParsed,
    galleryCategory: metaGalleryCategory,
    cleanedTags,
    hasBasicsSection,
    hasGallerySection,
    hasTagsSection,
    showEmptyFallback,
  } = metadataSections;

  const canGoPrev = currentIndex > 0;
  const canGoNext = currentIndex < images.length - 1;
  const atBatchEdge =
    currentIndex === images.length - 1 && images.length > 0 && canLoadMore;
  const showBatchEdgeBanner =
    !chromeHidden &&
    !sheetOccludesStrip &&
    !isZoomed &&
    atBatchEdge &&
    (Boolean(loadMoreError && !loadingMore) ||
      (loadingMore && (!stripOpen || !isDesktop)) ||
      (!loadingMore && !loadMoreError && !isDesktop && !stripOpen));

  const hud =
    open && portalHost
      ? createPortal(
          <>
            <div
              data-lightbox-top-title="true"
              data-lightbox-pull-hud="true"
              inert={topHudHidden}
              aria-hidden={topHudHidden || undefined}
              style={
                isDesktop
                  ? {
                      maxWidth: `min(28rem, calc(100vw - ${dockInsetPx + 332}px))`,
                    }
                  : undefined
              }
              className={`absolute left-3 top-3 z-[10002] flex max-w-[calc(100vw-200px)] items-center gap-2 rounded-full border border-border bg-surface/85 px-3.5 py-1.5 backdrop-blur-md transition-[opacity,transform,max-width] duration-150 ease-[var(--ease-out)] motion-reduce:transition-opacity md:left-4 md:top-4 ${
                topHudHidden
                  ? "pointer-events-none -translate-y-2 opacity-0 motion-reduce:translate-y-0"
                  : "pointer-events-auto translate-y-0 opacity-100"
              }`}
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
              data-lightbox-top-toolbar="true"
              data-lightbox-pull-hud="true"
              inert={topHudHidden}
              aria-hidden={topHudHidden || undefined}
              style={
                isDesktop
                  ? { right: `${dockInsetPx + 16}px` }
                  : undefined
              }
              className={`absolute right-3 top-3 z-[10003] flex items-center gap-0.5 rounded-full border border-border bg-surface/85 p-1 backdrop-blur-md transition-[right,opacity,transform] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity md:top-4 md:gap-1 ${
                topHudHidden
                  ? "pointer-events-none -translate-y-2 opacity-0 motion-reduce:translate-y-0"
                  : "pointer-events-auto translate-y-0 opacity-100"
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="hidden items-center md:inline-flex">
                <button
                  type="button"
                  onClick={(e) => {
                    zoomRef.current?.zoomOut();
                    if (e.detail > 0) controllerRef.current?.focus();
                  }}
                  disabled={zoomLevel <= 1.01}
                  aria-label="缩小"
                  title="缩小 (-)"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <Minus className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    zoomRef.current?.changeZoom(1);
                    if (e.detail > 0) controllerRef.current?.focus();
                  }}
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
                  onClick={(e) => {
                    zoomRef.current?.zoomIn();
                    if (e.detail > 0) controllerRef.current?.focus();
                  }}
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
                onClick={(e) => {
                  setMetaOpen(false);
                  setChromeVisible(false);
                  if (e.detail > 0) controllerRef.current?.focus();
                }}
                aria-label="隐藏界面进入纯净看图"
                title="纯净看图 (H)"
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 md:h-8 md:w-8"
              >
                <EyeOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  if (sheetOccludesStrip) {
                    setMetaOpen(false);
                    setStripOpen(true);
                  } else {
                    setStripOpen((v) => !v);
                  }
                  if (e.detail > 0) controllerRef.current?.focus();
                }}
                aria-pressed={stripOpen && !sheetOccludesStrip}
                aria-label={stripOpen ? "收起缩略图栏" : "展开缩略图栏"}
                title="缩略图栏 (T)"
                className={`flex h-9 w-9 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 md:h-8 md:w-8 ${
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
                  className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 md:h-8 md:w-8"
                >
                  <ExternalLink className="h-4 w-4" strokeWidth={1.75} />
                </a>
              )}

              <button
                ref={metaToggleButtonRef}
                type="button"
                onClick={() => setMetaOpen((v) => !v)}
                aria-pressed={metaOpen}
                aria-label={metaOpen ? "收起图片信息" : "展开图片信息"}
                title="图片信息 (I)"
                className={`flex h-9 w-9 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 md:h-8 md:w-8 ${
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
                className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 md:h-8 md:w-8"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>

            {chromeHidden && isDesktop && (
              <button
                type="button"
                data-lightbox-immersive-restore="true"
                onClick={(e) => {
                  e.stopPropagation();
                  setChromeVisible(true);
                  controllerRef.current?.focus();
                }}
                onPointerDown={(e) => e.stopPropagation()}
                aria-label="恢复界面"
                title="恢复界面 (H / Esc)"
                className="absolute right-4 top-4 z-[10003] flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-border bg-surface text-muted opacity-0 transition-[opacity,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
              >
                <Eye className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}

            <div
              data-lightbox-immersive-hint="true"
              data-visible={immersiveHintVisible ? "true" : "false"}
              role="status"
              aria-live="polite"
              aria-hidden={!immersiveHintVisible || undefined}
              className={`pointer-events-none absolute bottom-[calc(1rem+env(safe-area-inset-bottom))] left-1/2 z-[10003] -translate-x-1/2 whitespace-nowrap rounded-full border border-border bg-surface px-3.5 py-1.5 text-xs text-muted transition-[opacity,transform] duration-150 ease-[var(--ease-out)] motion-reduce:transition-opacity md:bottom-5 ${
                immersiveHintVisible
                  ? "translate-y-0 opacity-100"
                  : "translate-y-1 opacity-0 motion-reduce:translate-y-0"
              }`}
            >
              {isDesktop ? "按 H 或 Esc 恢复界面" : "轻点画面恢复界面"}
            </div>

            {showBatchEdgeBanner && (
              <div
                data-lightbox-pull-hud="true"
                style={
                  isDesktop
                    ? {
                        left: `calc((100% - ${dockInsetPx}px) / 2)`,
                        maxWidth: `calc(100vw - ${dockInsetPx + 24}px)`,
                      }
                    : undefined
                }
                className={`pointer-events-auto absolute left-1/2 z-[10002] flex max-w-[calc(100vw-24px-env(safe-area-inset-left)-env(safe-area-inset-right))] -translate-x-1/2 items-center gap-2.5 rounded-full border border-border bg-surface/90 px-3.5 py-1.5 text-xs backdrop-blur-md transition-[left,max-width,opacity] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity ${
                  stripOpen
                    ? "bottom-[calc(88px+env(safe-area-inset-bottom))] md:bottom-24"
                    : "bottom-[calc(1rem+env(safe-area-inset-bottom))] md:bottom-5"
                }`}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
              >
                {loadMoreError && !loadingMore ? (
                  <>
                    <span className="truncate text-muted">{loadMoreError}</span>
                    <button
                      type="button"
                      onClick={() => {
                        pendingAdvanceAfterLoadRef.current = true;
                        void onRequestMore?.();
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-background/80 px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
                    >
                      <RotateCw className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      <span>重试</span>
                    </button>
                  </>
                ) : loadingMore ? (
                  <>
                    <div
                      className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-foreground/25 border-t-foreground"
                      aria-hidden="true"
                    />
                    <span className="text-muted">正在加载后续图片…</span>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      pendingAdvanceAfterLoadRef.current = true;
                      void onRequestMore?.();
                    }}
                    className="inline-flex items-center gap-1.5 font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:text-muted active:scale-95"
                  >
                    <span>加载后续图片</span>
                    <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            {isDesktop && (
              <div
                data-lightbox-zoom-pill="true"
                data-visible={zoomPillVisible ? "true" : "false"}
                data-lightbox-pull-hud="true"
                role="status"
                aria-live="polite"
                aria-hidden={!zoomPillVisible || undefined}
                className={`pointer-events-none absolute left-4 z-[10002] hidden items-center rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium tabular-nums text-foreground transition-[opacity,transform,bottom] duration-150 ease-[var(--ease-out)] motion-reduce:transition-opacity md:inline-flex ${
                  !isZoomed && stripOpen && !chromeHidden ? "bottom-24" : "bottom-4"
                } ${
                  zoomPillVisible
                    ? "translate-y-0 opacity-100"
                    : "translate-y-1 opacity-0 motion-reduce:translate-y-0"
                }`}
              >
                {formatZoomPercent(zoomLevel)}
              </div>
            )}

            {stripOpen && (
              <div
                data-lightbox-strip="true"
                data-lightbox-pull-hud="true"
                inert={stripInert}
                aria-hidden={stripInert || undefined}
                style={
                  isDesktop
                    ? {
                        left: `calc((100% - ${dockInsetPx}px) / 2)`,
                        maxWidth: `min(860px, calc(100vw - ${dockInsetPx + 32}px))`,
                      }
                    : undefined
                }
                className={`absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-1/2 z-[10002] w-fit max-w-[calc(100vw-24px-env(safe-area-inset-left)-env(safe-area-inset-right))] -translate-x-1/2 rounded-2xl border border-border bg-surface/85 px-1.5 py-1.5 backdrop-blur-md transition-[opacity,transform,left,max-width] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity md:bottom-4 ${
                  isZoomed || chromeHidden
                    ? "pointer-events-none translate-y-2 opacity-0 motion-reduce:translate-y-0"
                    : sheetOccludesStrip
                      ? "pointer-events-none translate-y-0 opacity-100"
                      : "pointer-events-auto translate-y-0 opacity-100"
                }`}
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
                  className={`group/strip relative max-w-full select-none overflow-x-auto overscroll-x-contain px-1.5 py-1.5 touch-pan-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
                    isStripDragging
                      ? "cursor-grabbing [&_button]:cursor-grabbing"
                      : stripCanScroll
                        ? "cursor-grab"
                        : ""
                  }`}
                >
                  <div className="flex w-fit items-center gap-2">
                    <div
                      data-lightbox-filmstrip-track="true"
                      style={{
                        width: `${thumbOffsets.totalWidth}px`,
                        paddingLeft: `${virtualRange.leftSpacerPx}px`,
                        paddingRight: `${virtualRange.rightSpacerPx}px`,
                      }}
                      className="flex shrink-0 items-center gap-2"
                    >
                      {virtualRange.endIndex >= virtualRange.startIndex &&
                        images
                          .slice(
                            virtualRange.startIndex,
                            virtualRange.endIndex + 1
                          )
                          .map((img, sliceOffset) => {
                            const idx = virtualRange.startIndex + sliceOffset;
                            return (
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
                            );
                          })}
                    </div>

                    {canLoadMore && images.length < displayTotal && (
                      <button
                        type="button"
                        onClick={() => {
                          void onRequestMore?.();
                        }}
                        disabled={loadingMore}
                        aria-label={
                          loadMoreError ? "重试加载后续图片" : "加载后续图片"
                        }
                        className="flex h-12 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-background/60 px-2.5 text-[11px] font-medium tabular-nums text-muted transition-[background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground disabled:opacity-50"
                      >
                        {loadingMore ? (
                          "加载中…"
                        ) : loadMoreError ? (
                          <>
                            <RotateCw
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span>重试</span>
                          </>
                        ) : (
                          `+${displayTotal - images.length}P`
                        )}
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
                className="pointer-events-auto absolute inset-0 z-[10002] bg-black/45 transition-opacity duration-150 ease-[var(--ease-out)]"
              />
            )}

            <aside
              ref={metaAsideRef}
              data-docked={isDesktop ? "true" : undefined}
              data-lightbox-pull-hud="true"
              aria-label="图片信息"
              aria-hidden={chromeHidden || !metaOpen}
              inert={chromeHidden || !metaOpen}
              onClick={(e) => e.stopPropagation()}
              style={
                !isDesktop && metaOpen && sheetDragY > 0
                  ? {
                      transform: `translateY(${sheetDragY}px)`,
                      transition: "none",
                    }
                  : !isDesktop && !metaOpen && sheetPullUpPx > 0
                    ? {
                        transform: `translateY(calc(100% - ${sheetPullUpPx}px))`,
                        opacity: Math.min(1, sheetPullUpPx / 96),
                        transition: "none",
                      }
                    : undefined
              }
              className={
                isDesktop
                  ? `absolute bottom-0 right-0 top-0 z-[10003] flex w-80 flex-col overflow-hidden border-l border-border bg-surface transition-[transform,opacity] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity ${
                      metaOpen && !chromeHidden
                        ? "translate-x-0 opacity-100"
                        : "pointer-events-none translate-x-full opacity-0 motion-reduce:translate-x-0"
                    }`
                  : `absolute bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-[calc(0.75rem+env(safe-area-inset-left))] right-[calc(0.75rem+env(safe-area-inset-right))] z-[10003] flex max-h-[54vh] flex-col overflow-hidden rounded-2xl border border-border bg-surface transition-[opacity,transform] duration-200 ease-[var(--ease-out)] motion-reduce:transition-opacity ${
                      metaOpen && !chromeHidden
                        ? "translate-y-0 opacity-100"
                        : "pointer-events-none translate-y-4 opacity-0 motion-reduce:translate-y-0"
                    }`
              }
            >
              <div
                onPointerDown={handleSheetPointerDown}
                onPointerMove={handleSheetPointerMove}
                onPointerUp={handleSheetPointerEnd}
                onPointerCancel={handleSheetPointerCancel}
                className={!isDesktop ? "touch-none select-none" : undefined}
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
                          disabled={(!canGoNext && !canLoadMore) || loadingMore}
                          onClick={advanceNext}
                          aria-label={canGoNext ? "下一张" : "加载后续图片"}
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
                      className="flex h-9 w-9 items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground active:scale-95 md:h-8 md:w-8"
                    >
                      <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-xs">
                {hasBasicsSection && (
                  <dl
                    data-meta-section="basics"
                    className="divide-y divide-border"
                  >
                    {sizeLabel && (
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-[11px] text-muted">尺寸</dt>
                        <dd className="font-medium tabular-nums text-foreground">
                          {sizeLabel}
                        </dd>
                      </div>
                    )}
                    {orientationLabel && (
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-[11px] text-muted">画幅</dt>
                        <dd className="font-medium text-foreground">
                          {orientationLabel}
                        </dd>
                      </div>
                    )}
                    {releaseDateLabel && (
                      <div className="flex items-center justify-between py-2">
                        <dt className="text-[11px] text-muted">发布</dt>
                        <dd
                          className={`font-medium tabular-nums text-foreground ${
                            isStaleMeta ? "opacity-60 transition-opacity duration-150" : ""
                          }`}
                        >
                          {releaseDateLabel}
                        </dd>
                      </div>
                    )}
                    {metaModels.length > 0 && (
                      <div className="flex items-start justify-between gap-3 py-2">
                        <dt className="shrink-0 pt-0.5 text-[11px] text-muted">
                          模特
                        </dt>
                        <dd
                          className={`flex flex-wrap justify-end gap-1.5 ${
                            isStaleMeta ? "opacity-60 transition-opacity duration-150" : ""
                          }`}
                        >
                          {metaModels.map((model) => (
                            <Link
                              key={model}
                              href={`/search?q=${encodeURIComponent(model)}`}
                              className="rounded-md border border-border bg-background/70 px-2 py-0.5 text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover"
                            >
                              {model}
                            </Link>
                          ))}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}

                {metaLoading && !meta && (
                  <p className="text-muted">加载标签与所属图集…</p>
                )}

                {!metaLoading && metaError && (!meta || isStaleMeta) && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background/60 px-3 py-2.5">
                    <p className="text-muted">标签信息加载失败</p>
                    <button
                      type="button"
                      onClick={() => setMetaRetryGen((n) => n + 1)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
                    >
                      <RotateCw className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                      <span>重试</span>
                    </button>
                  </div>
                )}

                {meta && !hideStaleMeta && hasGallerySection && meta.gallery && metaGalleryParsed && (
                  <div
                    data-meta-section="gallery"
                    className={`${hasBasicsSection ? "border-t border-border pt-3" : ""} ${
                      isStaleMeta ? "opacity-60 transition-opacity duration-150" : ""
                    }`}
                  >
                    <p className="text-[11px] text-muted">所属图集</p>
                    <div className="mt-1.5 space-y-2">
                      {metaGalleryParsed.primaryTitle.trim().length > 0 &&
                        (galleryId !== undefined && meta.gallery.id === galleryId ? (
                          <p className="font-medium text-foreground">
                            {metaGalleryParsed.primaryTitle}
                          </p>
                        ) : (
                          <Link
                            href={`/gallery/${meta.gallery.id}`}
                            className="block font-medium text-foreground underline-offset-4 transition-colors duration-150 hover:text-muted hover:underline"
                          >
                            {metaGalleryParsed.primaryTitle}
                          </Link>
                        ))}
                      {metaGalleryCategory && (
                        <div>
                          <Link
                            href={`/?category=${encodeURIComponent(metaGalleryCategory)}`}
                            className="inline-block rounded-md border border-border bg-background/70 px-2.5 py-1 text-muted transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover hover:text-foreground"
                          >
                            {metaGalleryCategory}
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {meta && !hideStaleMeta && hasTagsSection && (
                  <div
                    data-meta-section="tags"
                    className={`${
                      hasBasicsSection || hasGallerySection
                        ? "border-t border-border pt-3"
                        : ""
                    } ${isStaleMeta ? "opacity-60 transition-opacity duration-150" : ""}`}
                  >
                    <p className="text-[11px] text-muted">标签</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {cleanedTags.map((tag) => (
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

                {showEmptyFallback && (
                  <p className="text-muted">暂无图片信息</p>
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
        labels={{
          Previous: "上一张",
          Next: "下一张",
          Close: "关闭",
          Slide: "图片",
          Carousel: "画廊",
          Lightbox: "图片查看器",
          "Photo gallery": parsedTitle.primaryTitle,
          "{index} of {total}": `第 {index} 张，共 ${displayTotal} 张`,
        }}
        on={{
          view: handleView,
          zoom: handleZoomChange,
          exiting: () => {
            isExitingRef.current = true;
            if (Math.abs(window.scrollY - savedScrollYRef.current) > 1) {
              window.scrollTo(0, savedScrollYRef.current);
            }
          },
        }}
        portal={{
          container: {
            className: "theme-dark veil-lightbox-portal",
            style: {
              backgroundColor: "transparent",
              "--veil-dock-inset": `${dockInsetPx}px`,
            } as CSSProperties,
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
          closeOnBackdropClick: isDesktop,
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
          doubleClickDelay: 0,
          doubleTapDelay: 0,
        }}
        styles={{
          container: {
            backgroundColor: "transparent",
            right: `${dockInsetPx}px`,
          },
          slide: {
            paddingTop: stagePadding.paddingTop,
            paddingBottom: stagePadding.paddingBottom,
            paddingLeft: stagePadding.paddingLeft,
            paddingRight: stagePadding.paddingRight,
          },
        }}
        toolbar={{ buttons: [] }}
        render={{
          buttonClose: () => null,
          buttonZoom: () => null,
          slideContainer: ({ slide, children }) => {
            const slideId = (slide as { id?: number }).id;
            const retryGen = slideId ? retriedSlideGen[slideId] ?? 0 : 0;
            return <Fragment key={retryGen}>{children}</Fragment>;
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
                data-lightbox-nav="true"
                data-lightbox-pull-hud="true"
                disabled={navHidden}
                tabIndex={navHidden ? -1 : undefined}
                aria-hidden={navHidden || undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  controllerRef.current?.prev();
                }}
                aria-label="上一张"
                title="上一张 (← / A)"
                className={`absolute left-4 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-surface/85 text-foreground backdrop-blur-md transition-[background-color,transform,opacity] duration-150 ease-[var(--ease-out)] motion-reduce:transition-opacity hover:bg-surface-hover active:scale-95 disabled:pointer-events-none md:flex ${
                  navHidden ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
              >
                <ChevronLeft className="h-5 w-5" strokeWidth={1.75} />
              </button>
            ) : null,
          buttonNext: () =>
            canGoNext || canLoadMore ? (
              <button
                type="button"
                data-lightbox-nav="true"
                data-lightbox-pull-hud="true"
                disabled={navHidden || (!canGoNext && loadingMore)}
                tabIndex={navHidden ? -1 : undefined}
                aria-hidden={navHidden || undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  advanceNext();
                }}
                aria-label={
                  !canGoNext && loadingMore
                    ? "正在加载后续图片"
                    : canGoNext
                      ? "下一张"
                      : "加载更多图片"
                }
                title={
                  !canGoNext && loadingMore
                    ? "正在加载后续图片…"
                    : canGoNext
                      ? "下一张 (→ / D)"
                      : "加载后续图片"
                }
                className={`absolute right-4 top-1/2 z-10 hidden h-11 w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-surface/85 text-foreground backdrop-blur-md transition-[background-color,transform,opacity] duration-150 ease-[var(--ease-out)] motion-reduce:transition-opacity hover:bg-surface-hover active:scale-95 disabled:pointer-events-none md:flex ${
                  navHidden ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
              >
                {!canGoNext && loadingMore ? (
                  <span
                    className="h-4 w-4 animate-spin rounded-full border-2 border-foreground/25 border-t-foreground"
                    aria-hidden="true"
                  />
                ) : (
                  <ChevronRight className="h-5 w-5" strokeWidth={1.75} />
                )}
              </button>
            ) : null,
        }}
      />

      {hud}
    </>
  );
}
