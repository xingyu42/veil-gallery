"use client";

import {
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
import { availableImages } from "@/lib/search-sql";
import { aspectRatio } from "@/lib/justified";
import {
  DESKTOP_READING_MODE_MEDIA_QUERY,
  type GalleryReadingMode,
  type VisibleFrameObservation,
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
/** First viewport: ~4 portrait tiles × 2 justified rows covers desktop LCP candidates. */
const PRIORITY_IMAGE_COUNT = 8;
/** Single-column mode displays larger full-width frames, so fewer eager loads are needed. */
const SINGLE_PRIORITY_IMAGE_COUNT = 3;
const FRAME_OBSERVER_ROOT_MARGIN = "-40% 0px -40% 0px";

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
  const [hasMore, setHasMore] = useState(initialImages.length < total);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const streamContainerRef = useRef<HTMLDivElement | null>(null);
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
    if (typeof window === "undefined") return;
    const syncViewport = () => {
      setIsDesktopViewport(isDesktopReadingModeViewport());
    };
    const mql =
      typeof window.matchMedia === "function"
        ? window.matchMedia(DESKTOP_READING_MODE_MEDIA_QUERY)
        : null;
    if (mql && typeof mql.addEventListener === "function") {
      mql.addEventListener("change", syncViewport);
      return () => {
        mql.removeEventListener("change", syncViewport);
      };
    }
    if (typeof window.addEventListener === "function") {
      window.addEventListener("resize", syncViewport, { passive: true });
      return () => {
        window.removeEventListener("resize", syncViewport);
      };
    }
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
        if (entries[0]?.isIntersecting) void loadMore();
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
      setScrolledPastFold(
        hasScrolledPastFirstScreen(window.scrollY, window.innerHeight)
      );
    };

    const handleScroll = () => {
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
    };
  }, [hasImages]);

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
        if (nextIndex !== visibleFrameIndexRef.current) {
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
          data-reading-mode="collage"
        >
          <JustifiedLayout items={justifiedItems} />
        </div>
      ) : (
        <div
          ref={streamContainerRef}
          data-gallery-stream="true"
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
          className="fixed right-[4.75rem] bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-40 inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-surface px-3.5 text-xs font-medium tabular-nums text-foreground transition-colors duration-150 ease-[var(--ease-out)] hover:border-accent/60 hover:text-accent active:scale-95 motion-reduce:transition-none touch-manipulation animate-[veil-fade-in_160ms_var(--ease-out)_both] motion-reduce:animate-none sm:right-[5.25rem] md:bottom-7"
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
