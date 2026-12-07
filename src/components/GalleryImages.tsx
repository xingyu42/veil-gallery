"use client";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LayoutGrid, Maximize2, Rows2 } from "lucide-react";
import RemoteImage from "./RemoteImage";
import AppLightbox from "./AppLightbox";
import JustifiedLayout, { type JustifiedItem } from "./JustifiedLayout";
import { subscribeMediaQueryChange } from "@/lib/dom-helpers";
import { availableImages } from "@/lib/search-sql";
import { aspectRatio } from "@/lib/justified";
import {
  DESKTOP_READING_MODE_MEDIA_QUERY,
  type GalleryReadingMode,
  type VisibleFrameObservation,
  computeScrubberTargetIndex,
  computeStreamScrollRatio,
  hasScrolledPastFirstScreen,
  isDesktopReadingModeViewport,
  nativeImageAspectRatio,
  pickPrimaryVisibleFrameIndex,
  readGalleryReadingMode,
  resolveEffectiveGalleryReadingMode,
  writeGalleryReadingMode,
} from "@/lib/gallery-reading-mode";
import type { GalleryDetail, GalleryImage, GalleryImagePage } from "@/lib/types";
import {
  describeUpstreamError,
  getErrorMessage,
} from "@/lib/upstream-error-messages";

const PAGE_SIZE = 20;
const PRIORITY_IMAGE_COUNT = 8;
const SINGLE_PRIORITY_IMAGE_COUNT = 3;
const FRAME_OBSERVER_ROOT_MARGIN = "-40% 0px -40% 0px";
const SCRUBBER_SCROLL_IDLE_MS = 1000;
const SCRUBBER_HEADER_OFFSET_PX = 72;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

type Cell = { image: GalleryImage; index: number };

interface Props {
  gallery: GalleryDetail;
}

export default function GalleryImages({ gallery }: Props) {
  const initialImages = useMemo(
    () => availableImages(gallery.images),
    [gallery.images]
  );
  const total =
    gallery.uploaded_images ?? gallery.image_count ?? initialImages.length;

  const [images, setImages] = useState<GalleryImage[]>(initialImages);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [readingMode, setReadingMode] = useState<GalleryReadingMode>("collage");
  const [isDesktopViewport, setIsDesktopViewport] = useState(true);
  const [measuredRatios, setMeasuredRatios] = useState<Record<number, number>>(
    {}
  );
  const [visibleFrameIndex, setVisibleFrameIndex] = useState(0);
  const [scrolledPastFold, setScrolledPastFold] = useState(false);
  const [isScrolling, setIsScrolling] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubRatio, setScrubRatio] = useState(0);
  const [hasMore, setHasMore] = useState(initialImages.length < total);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const streamContainerRef = useRef<HTMLDivElement | null>(null);
  const scrubTrackRef = useRef<HTMLDivElement | null>(null);
  const scrubbingRef = useRef(false);
  const scrubSessionRef = useRef<{
    trackTop: number;
    trackHeight: number;
    startScrollY: number;
    endScrollY: number;
    grabOffsetY: number;
    lastRatio: number;
  } | null>(null);
  const scrubRafRef = useRef<number | null>(null);
  const pendingScrubYRef = useRef<number | null>(null);
  const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const frameObserverRef = useRef<IntersectionObserver | null>(null);
  const observedFrameElsRef = useRef<Set<Element>>(new Set());
  const visibleFramesRef = useRef<Map<number, VisibleFrameObservation>>(
    new Map()
  );
  const visibleFrameIndexRef = useRef(0);
  const imagesRef = useRef(images);
  const loadingRef = useRef(false);

  const hasImages = images.length > 0;

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  useEffect(() => {
    visibleFrameIndexRef.current = visibleFrameIndex;
  }, [visibleFrameIndex]);

  useIsomorphicLayoutEffect(() => {
    const stored = readGalleryReadingMode();
    if (stored !== "collage") {
      setReadingMode(stored);
    }
    setIsDesktopViewport(isDesktopReadingModeViewport());
  }, []);

  useEffect(() => {
    const syncViewport = () => {
      const next = isDesktopReadingModeViewport();
      setIsDesktopViewport((prev) => (prev === next ? prev : next));
    };
    return subscribeMediaQueryChange(DESKTOP_READING_MODE_MEDIA_QUERY, syncViewport);
  }, []);

  const effectiveReadingMode = resolveEffectiveGalleryReadingMode(
    readingMode,
    isDesktopViewport
  );

  const handleReadingModeChange = useCallback((next: GalleryReadingMode) => {
    setReadingMode(next);
    writeGalleryReadingMode(next);
  }, []);

  const handleMeasureMissingRatio = useCallback(
    (imageId: number, naturalWidth?: number, naturalHeight?: number) => {
      if (
        typeof naturalWidth !== "number" ||
        typeof naturalHeight !== "number" ||
        !(naturalWidth > 0) ||
        !(naturalHeight > 0)
      ) {
        return;
      }
      const ratio = naturalWidth / naturalHeight;
      if (!Number.isFinite(ratio) || ratio <= 0) return;
      setMeasuredRatios((prev) => {
        if (prev[imageId] === ratio) return prev;
        return { ...prev, [imageId]: ratio };
      });
    },
    []
  );

  const loadMore = useCallback(async (): Promise<number> => {
    if (loadingRef.current || !hasMore) return 0;
    loadingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      const offset = imagesRef.current.length;
      const response = await fetch(
        `/api/gallery/${gallery.id}/images?offset=${offset}&limit=${PAGE_SIZE}&total=${total}&after=${imagesRef.current.at(-1)?.sort_order ?? offset}`,
        { signal: AbortSignal.timeout(15000) }
      );
      const data = (await response.json()) as GalleryImagePage & {
        error?: string;
      };
      if (!response.ok) throw new Error(data.error || "后续图片加载失败");

      const known = new Set(imagesRef.current.map((image) => image.id));
      const fresh = (data.items || []).filter((image) => !known.has(image.id));
      if (fresh.length === 0) {
        throw new Error("暂时没有加载到新的图片，请点击重试");
      }

      setImages((current) => {
        const ids = new Set(current.map((image) => image.id));
        return [
          ...current,
          ...fresh.filter((image) => !ids.has(image.id)),
        ].sort((a, b) => a.sort_order - b.sort_order);
      });
      setHasMore(data.has_more && offset + fresh.length < total);
      return fresh.length;
    } catch (caught) {
      const message = describeUpstreamError(
        getErrorMessage(caught, "后续图片加载失败"),
        "当前访问较繁忙，请稍后再试"
      );
      setError(message);
      return 0;
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }, [gallery.id, hasMore, total]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore || error) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !scrubbingRef.current) void loadMore();
      },
      { rootMargin: "1200px 0px" }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
    // images.length is load-bearing, not incidental. IntersectionObserver only
    // fires on threshold crossings, so any page that adds less height than the
    // load-ahead range leaves the sentinel intersecting and silently ends the
    // chain — routine on a tall desktop, not just for panoramic batches.
    // Re-observing re-fires the initial callback and keeps it alive.
  }, [error, hasMore, images.length, loadMore]);

  useEffect(() => {
    if (!hasImages || typeof window === "undefined") return;
    let frameId: number | null = null;

    const updateScrolled = () => {
      frameId = null;
      const scrollY = window.scrollY;
      const viewportHeight = window.innerHeight;
      setScrolledPastFold(
        hasScrolledPastFirstScreen(scrollY, viewportHeight)
      );
      if (!scrubbingRef.current) {
        const streamEl = streamContainerRef.current;
        if (streamEl && typeof streamEl.getBoundingClientRect === "function") {
          const rect = streamEl.getBoundingClientRect();
          const streamTop = rect.top + scrollY;
          const nextRatio = computeStreamScrollRatio(
            scrollY,
            viewportHeight,
            streamTop,
            rect.height
          );
          setScrubRatio((prev) =>
            Math.abs(prev - nextRatio) < 0.002 ? prev : nextRatio
          );
        }
      }
    };

    const handleScroll = () => {
      setIsScrolling((prev) => (prev ? prev : true));
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
      }
      scrollIdleTimerRef.current = setTimeout(() => {
        setIsScrolling(false);
        scrollIdleTimerRef.current = null;
      }, SCRUBBER_SCROLL_IDLE_MS);

      if (frameId !== null) return;
      frameId = window.requestAnimationFrame(updateScrolled);
    };

    updateScrolled();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      if (scrollIdleTimerRef.current !== null) {
        clearTimeout(scrollIdleTimerRef.current);
        scrollIdleTimerRef.current = null;
      }
      if (scrubRafRef.current !== null) {
        window.cancelAnimationFrame(scrubRafRef.current);
        scrubRafRef.current = null;
      }
    };
  }, [hasImages]);

  const jumpToLoadedFrame = useCallback(
    (targetIndex: number) => {
      const loaded = imagesRef.current.length;
      if (loaded <= 0) return;
      const clampedIdx = Math.min(loaded - 1, Math.max(0, targetIndex));
      visibleFrameIndexRef.current = clampedIdx;
      setVisibleFrameIndex(clampedIdx);

      const streamEl = streamContainerRef.current;
      const frameEl = streamEl?.querySelector?.<HTMLElement>(
        `[data-gallery-frame-index="${clampedIdx}"]`
      );
      if (
        frameEl &&
        typeof frameEl.getBoundingClientRect === "function" &&
        typeof window !== "undefined" &&
        typeof window.scrollTo === "function"
      ) {
        const targetTop = Math.max(
          0,
          Math.round(
            frameEl.getBoundingClientRect().top +
              window.scrollY -
              SCRUBBER_HEADER_OFFSET_PX
          )
        );
        window.scrollTo({ top: targetTop, behavior: "auto" });
      }
      if (clampedIdx >= loaded - 2 && hasMore && !loadingRef.current) {
        void loadMore();
      }
    },
    [hasMore, loadMore]
  );

  const flushScrubMove = useCallback(() => {
    scrubRafRef.current = null;
    const session = scrubSessionRef.current;
    const clientY = pendingScrubYRef.current;
    if (!session || clientY === null || typeof window === "undefined") return;

    const adjustedY = clientY - session.grabOffsetY;
    const ratio = Math.min(
      1,
      Math.max(0, (adjustedY - session.trackTop) / session.trackHeight)
    );
    session.lastRatio = ratio;
    setScrubRatio(ratio);

    const targetScrollY = Math.round(
      session.startScrollY + ratio * (session.endScrollY - session.startScrollY)
    );
    if (typeof window.scrollTo === "function") {
      window.scrollTo({ top: targetScrollY, behavior: "auto" });
    }

    // Update frame readout smoothly from the actual frame spanning the viewport anchor
    const streamEl = streamContainerRef.current;
    const loaded = imagesRef.current.length;
    if (streamEl && loaded > 0) {
      const targetIdx = computeScrubberTargetIndex(ratio, loaded);
      if (targetIdx !== visibleFrameIndexRef.current) {
        visibleFrameIndexRef.current = targetIdx;
        setVisibleFrameIndex(targetIdx);
      }
    }
  }, []);

  const scheduleScrubToClientY = useCallback(
    (clientY: number) => {
      pendingScrubYRef.current = clientY;
      if (scrubRafRef.current !== null || typeof window === "undefined") return;
      if (typeof window.requestAnimationFrame === "function") {
        scrubRafRef.current = window.requestAnimationFrame(flushScrubMove);
      } else {
        flushScrubMove();
      }
    },
    [flushScrubMove]
  );

  const handleScrubberPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const track = scrubTrackRef.current;
      const streamEl = streamContainerRef.current;
      if (
        !track ||
        typeof track.getBoundingClientRect !== "function" ||
        typeof window === "undefined"
      ) {
        return;
      }

      const trackRect = track.getBoundingClientRect();
      if (trackRect.height <= 0) return;

      const currentScrollY = window.scrollY;
      const viewportHeight = window.innerHeight;
      let startScrollY = 0;
      let endScrollY = Math.max(
        0,
        (document.documentElement?.scrollHeight ?? viewportHeight) - viewportHeight
      );
      if (streamEl && typeof streamEl.getBoundingClientRect === "function") {
        const streamRect = streamEl.getBoundingClientRect();
        const streamTop = streamRect.top + currentScrollY;
        startScrollY = Math.max(0, Math.round(streamTop - SCRUBBER_HEADER_OFFSET_PX));
        endScrollY = Math.max(
          startScrollY + 1,
          Math.round(streamTop + streamRect.height - viewportHeight * 0.65)
        );
      }

      const currentRatio =
        endScrollY > startScrollY
          ? Math.min(1, Math.max(0, (currentScrollY - startScrollY) / (endScrollY - startScrollY)))
          : 0;
      const thumbCenterY = trackRect.top + currentRatio * trackRect.height;
      const distanceFromThumb = event.clientY - thumbCenterY;
      // If touching on/near the thumb, preserve grab offset so touch-down never jumps.
      const grabOffsetY =
        Math.abs(distanceFromThumb) <= 36 ? distanceFromThumb : 0;

      if (typeof event.currentTarget.setPointerCapture === "function") {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {}
      }

      scrubSessionRef.current = {
        trackTop: trackRect.top,
        trackHeight: trackRect.height,
        startScrollY,
        endScrollY,
        grabOffsetY,
        lastRatio: currentRatio,
      };
      scrubbingRef.current = true;
      setScrubbing(true);
      setScrubRatio(currentRatio);

      // Only scroll immediately if user tapped far from the current thumb on the rail.
      if (grabOffsetY === 0) {
        scheduleScrubToClientY(event.clientY);
      }
    },
    [scheduleScrubToClientY]
  );

  const handleScrubberPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!scrubbingRef.current) return;
      event.preventDefault();
      scheduleScrubToClientY(event.clientY);
    },
    [scheduleScrubToClientY]
  );

  const handleScrubberPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!scrubbingRef.current) return;
      if (
        typeof event.currentTarget.hasPointerCapture === "function" &&
        typeof event.currentTarget.releasePointerCapture === "function"
      ) {
        try {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
        } catch {}
      }
      if (scrubRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(scrubRafRef.current);
        scrubRafRef.current = null;
      }
      const finalRatio = scrubSessionRef.current?.lastRatio ?? 0;
      scrubSessionRef.current = null;
      pendingScrubYRef.current = null;
      scrubbingRef.current = false;
      setScrubbing(false);

      // Defer pagination load until finger lifts so document height never shifts mid-drag.
      if (finalRatio >= 0.88 && hasMore && !loadingRef.current) {
        void loadMore();
      }
    },
    [hasMore, loadMore]
  );

  const handleScrubberKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const loaded = imagesRef.current.length;
      if (loaded <= 1) return;
      const current = visibleFrameIndexRef.current;
      let next: number | null = null;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        next = Math.min(loaded - 1, current + 1);
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        next = Math.max(0, current - 1);
      } else if (event.key === "PageDown") {
        next = Math.min(loaded - 1, current + 5);
      } else if (event.key === "PageUp") {
        next = Math.max(0, current - 5);
      } else if (event.key === "Home") {
        next = 0;
      } else if (event.key === "End") {
        next = loaded - 1;
      }
      if (next === null) return;
      event.preventDefault();
      setScrubRatio(loaded > 1 ? next / (loaded - 1) : 0);
      jumpToLoadedFrame(next);
    },
    [jumpToLoadedFrame]
  );

  useEffect(() => {
    if (!hasImages || typeof IntersectionObserver === "undefined") return;

    const observed = observedFrameElsRef.current;
    const visible = visibleFramesRef.current;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          const rawIdx = target.dataset?.galleryFrameIndex;
          const idx =
            rawIdx !== undefined ? Number.parseInt(rawIdx, 10) : Number.NaN;
          if (!Number.isInteger(idx) || idx < 0) continue;

          if (entry.isIntersecting) {
            visible.set(idx, {
              index: idx,
              overlapHeight: entry.intersectionRect?.height ?? 0,
              intersectionRatio: entry.intersectionRatio ?? 0,
            });
          } else {
            visible.delete(idx);
          }
        }

          const nextIndex = pickPrimaryVisibleFrameIndex(
            visible.values(),
            visibleFrameIndexRef.current,
            imagesRef.current.length
          );
          if (!scrubbingRef.current && nextIndex !== visibleFrameIndexRef.current) {
            visibleFrameIndexRef.current = nextIndex;
            setVisibleFrameIndex(nextIndex);
          }
      },
      { rootMargin: FRAME_OBSERVER_ROOT_MARGIN, threshold: 0 }
    );

    frameObserverRef.current = observer;

    return () => {
      observer.disconnect();
      frameObserverRef.current = null;
      observed.clear();
      visible.clear();
    };
  }, [hasImages]);

  useEffect(() => {
    const observer = frameObserverRef.current;
    const container = streamContainerRef.current;
    if (!observer || !container) return;

    const currentEls = new Set<Element>(
      Array.from(
        container.querySelectorAll<HTMLElement>("[data-gallery-frame-index]")
      )
    );

    for (const el of Array.from(observedFrameElsRef.current)) {
      if (!currentEls.has(el)) {
        observer.unobserve(el);
        observedFrameElsRef.current.delete(el);
        const rawIdx = (el as HTMLElement).dataset?.galleryFrameIndex;
        const idx =
          rawIdx !== undefined ? Number.parseInt(rawIdx, 10) : Number.NaN;
        if (Number.isInteger(idx)) {
          visibleFramesRef.current.delete(idx);
        }
      }
    }

    for (const el of currentEls) {
      if (!observedFrameElsRef.current.has(el)) {
        observer.observe(el);
        observedFrameElsRef.current.add(el);
      }
    }
  }, [hasImages, effectiveReadingMode, images.length]);

  const justifiedItems = useMemo<JustifiedItem<Cell>[]>(
    () =>
      images.map((image, index) => ({
        key: image.id,
        data: { image, index },
        ratio: aspectRatio(image.width, image.height),
        render: ({ image: img, index: idx }) => {
          return (
            <div
              data-gallery-frame-index={idx}
              data-sort-order={img.sort_order}
              className="group relative h-full w-full overflow-hidden rounded-lg bg-placeholder"
            >
              <button
                type="button"
                onClick={() => setActiveIndex(idx)}
                className="absolute inset-0 z-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground"
                aria-label={`放大查看 ${gallery.title} 第 ${img.sort_order} 张`}
              />
              <div className="pointer-events-none relative h-full w-full">
                <RemoteImage
                  id={img.id}
                  alt={`${gallery.title} #${img.sort_order}`}
                  className="h-full w-full object-cover transition-opacity duration-150 ease-[var(--ease-out)] group-hover:opacity-95"
                  priority={idx < PRIORITY_IMAGE_COUNT}
                />
              </div>
              <span
                aria-hidden="true"
                className="keep-white pointer-events-none absolute left-2 top-2 z-10 rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] tabular-nums opacity-0 backdrop-blur-sm transition-opacity duration-150 ease-[var(--ease-out)] group-hover:opacity-100 group-focus-within:opacity-100"
              >
                {img.sort_order} / {total}
              </span>
            </div>
          );
        },
      })),
    [images, gallery.title, total]
  );

  if (images.length === 0) {
    return <p className="py-16 text-center text-subtle">该图集暂无可用图片</p>;
  }

  const clampedVisibleIndex = Math.max(
    0,
    Math.min(visibleFrameIndex, images.length - 1)
  );
  const currentSortOrder =
    images[clampedVisibleIndex]?.sort_order ?? clampedVisibleIndex + 1;
  const showProgressPill = scrolledPastFold && activeIndex === null;
  const showMobileScrubber =
    images.length > 1 && activeIndex === null && (scrolledPastFold || scrubbing);
  const displayScrubRatio = scrubbing
    ? scrubRatio
    : scrubRatio > 0 || clampedVisibleIndex === 0
      ? scrubRatio
      : images.length > 1
        ? clampedVisibleIndex / (images.length - 1)
        : 0;

  return (
    <>
      <div className="mb-4 hidden items-center justify-between gap-3 md:flex">
        <div
          role="group"
          aria-label="阅读视图"
          className="inline-flex h-9 items-center rounded-lg border border-border bg-surface p-0.5"
        >
          <button
            type="button"
            aria-pressed={readingMode === "collage"}
            onClick={() => handleReadingModeChange("collage")}
            className={`inline-flex h-full items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
              readingMode === "collage"
                ? "border-border bg-background text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            <LayoutGrid
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>拼贴</span>
          </button>
          <button
            type="button"
            aria-pressed={readingMode === "single"}
            onClick={() => handleReadingModeChange("single")}
            className={`inline-flex h-full items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors duration-150 ease-[var(--ease-out)] ${
              readingMode === "single"
                ? "border-border bg-background text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            <Rows2
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span>长图</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setActiveIndex(0)}
          aria-label={`从头看图，以第 1 张打开 ${gallery.title}`}
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-xs font-medium text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
        >
          <Maximize2
            className="h-3.5 w-3.5 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>从头看图</span>
        </button>
      </div>

      {effectiveReadingMode === "collage" ? (
        <div
          ref={streamContainerRef}
          data-gallery-stream="true"
          data-gallery-scrubber-enabled={images.length > 1 ? "true" : undefined}
          data-reading-mode="collage"
        >
          <JustifiedLayout items={justifiedItems} />
        </div>
      ) : (
        <div
          ref={streamContainerRef}
          data-gallery-stream="true"
          data-gallery-scrubber-enabled={images.length > 1 ? "true" : undefined}
          data-reading-mode="single"
          className="mx-auto flex w-full max-w-4xl flex-col gap-3 sm:gap-4"
        >
          {images.map((img, idx) => {
            const hasKnownDimensions =
              typeof img.width === "number" &&
              typeof img.height === "number" &&
              img.width > 0 &&
              img.height > 0;
            const frameRatio = hasKnownDimensions
              ? nativeImageAspectRatio(img.width, img.height)
              : (measuredRatios[img.id] ??
                nativeImageAspectRatio(img.width, img.height));

            return (
              <div
                key={img.id}
                data-gallery-frame-index={idx}
                data-sort-order={img.sort_order}
                className="group relative w-full overflow-hidden rounded-lg bg-placeholder"
                style={{ aspectRatio: String(frameRatio) }}
              >
                <button
                  type="button"
                  onClick={() => setActiveIndex(idx)}
                  className="absolute inset-0 z-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground"
                  aria-label={`放大查看 ${gallery.title} 第 ${img.sort_order} 张`}
                />
                <div className="pointer-events-none relative h-full w-full">
                  <RemoteImage
                    id={img.id}
                    alt={`${gallery.title} #${img.sort_order}`}
                    className="h-full w-full object-contain transition-opacity duration-150 ease-[var(--ease-out)] group-hover:opacity-95"
                    priority={idx < SINGLE_PRIORITY_IMAGE_COUNT}
                    onLoad={
                      hasKnownDimensions
                        ? undefined
                        : (nw, nh) => handleMeasureMissingRatio(img.id, nw, nh)
                    }
                  />
                </div>
                <span
                  aria-hidden="true"
                  className="keep-white pointer-events-none absolute left-2.5 top-2.5 z-10 rounded-md bg-black/60 px-2 py-0.5 text-[11px] tabular-nums opacity-0 backdrop-blur-sm transition-opacity duration-150 ease-[var(--ease-out)] group-hover:opacity-100 group-focus-within:opacity-100"
                >
                  {img.sort_order} / {total}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div
        ref={sentinelRef}
        data-gallery-sentinel="true"
        className="flex min-h-24 items-center justify-center py-6"
      >
        {loading && (
          <div className="flex items-center gap-3 text-xs text-subtle">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-foreground/20 border-t-foreground" />
            正在加载更多图片…
          </div>
        )}
        {!loading && error && hasMore && (
          <button
            type="button"
            onClick={() => void loadMore()}
            className="rounded-full bg-surface px-4 py-2 text-xs text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:bg-surface-hover active:scale-95"
          >
            加载失败，点击重试
          </button>
        )}
        {!loading && !hasMore && (
          <p className="text-xs tabular-nums text-subtle">
            已加载全部 {images.length} 张图片
          </p>
        )}
      </div>

      {showProgressPill && (
        <button
          type="button"
          data-gallery-progress-pill="true"
          onClick={() => setActiveIndex(clampedVisibleIndex)}
          title="从当前张打开灯箱"
          aria-label={`当前第 ${currentSortOrder} 张，共 ${total} 张，从此处打开灯箱`}
          className="fixed right-[4.75rem] bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 hidden h-11 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-xs font-medium tabular-nums text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:border-accent/60 hover:text-accent active:scale-95 motion-reduce:transition-none touch-manipulation animate-[veil-fade-in_160ms_var(--ease-out)_both] motion-reduce:animate-none sm:right-[5.25rem] md:bottom-7 md:inline-flex"
        >
          <Maximize2
            className="h-3.5 w-3.5 text-muted"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>
            {currentSortOrder} / {total}P
          </span>
        </button>
      )}

      {showMobileScrubber && (
        <div
          ref={scrubTrackRef}
          data-gallery-edge-scrubber="true"
          data-scrubbing={scrubbing ? "true" : "false"}
          role="slider"
          aria-label="快速拖拽定位当前图片"
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={currentSortOrder}
          aria-valuetext={`第 ${currentSortOrder} 张，共 ${total} 张`}
          tabIndex={0}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberPointerMove}
          onPointerUp={handleScrubberPointerEnd}
          onPointerCancel={handleScrubberPointerEnd}
          onKeyDown={handleScrubberKeyDown}
          className="fixed right-[env(safe-area-inset-right)] top-[calc(4.5rem+env(safe-area-inset-top))] bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-40 w-7 cursor-ns-resize touch-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground md:hidden"
        >
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute right-[5px] inset-y-0 w-[2px] rounded-full bg-foreground/15 transition-opacity duration-150 motion-reduce:transition-none ${
              scrubbing ? "opacity-100" : "opacity-0"
            }`}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute right-0 flex items-center"
            style={{
              top: `calc(${Math.min(1, Math.max(0, displayScrubRatio)) * 100}% - 16px)`,
            }}
          >
            <span
              data-gallery-scrubber-bubble="true"
              className={`mr-2.5 inline-flex items-center whitespace-nowrap rounded-full border border-border bg-header px-2.5 py-1 font-mono text-[11px] font-medium tabular-nums text-foreground backdrop-blur-xl transition-[opacity,transform] duration-150 ease-[var(--ease-out)] motion-reduce:transition-none ${
                scrubbing
                  ? "translate-x-0 scale-100 opacity-100"
                  : "translate-x-2 scale-95 opacity-0"
              }`}
            >
              {currentSortOrder} / {total}
            </span>
            <span
              className={`mr-[3px] rounded-full transition-[width,height,background-color] duration-150 ease-[var(--ease-out)] motion-reduce:transition-none ${
                scrubbing
                  ? "h-10 w-[5px] bg-foreground"
                  : isScrolling
                    ? "h-8 w-[3px] bg-foreground/60"
                    : "h-7 w-[3px] bg-foreground/25"
              }`}
            />
          </div>
        </div>
      )}

      <AppLightbox
        images={images}
        index={activeIndex}
        total={total}
        title={gallery.title}
        galleryId={gallery.id}
        seriesNumber={gallery.series_number}
        canLoadMore={hasMore}
        loadingMore={loading}
        loadMoreError={error}
        onClose={() => setActiveIndex(null)}
        onIndexChange={setActiveIndex}
        onRequestMore={() => {
          void loadMore();
        }}
      />
    </>
  );
}
