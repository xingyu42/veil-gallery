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
import { subscribeMediaQueryChange } from "@/lib/dom-helpers";
import { availableImages } from "@/lib/search-sql";
import { aspectRatio } from "@/lib/justified";
import {
  DESKTOP_READING_MODE_MEDIA_QUERY,
  type GalleryReadingMode,
  isDesktopReadingModeViewport,
  nativeImageAspectRatio,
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
  const [hasMore, setHasMore] = useState(initialImages.length < total);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const imagesRef = useRef(images);
  const loadingRef = useRef(false);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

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
    return subscribeMediaQueryChange(
      DESKTOP_READING_MODE_MEDIA_QUERY,
      syncViewport
    );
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
        <div data-gallery-stream="true" data-reading-mode="collage">
          <JustifiedLayout items={justifiedItems} />
        </div>
      ) : (
        <div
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
