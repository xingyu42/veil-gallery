import type {
  Paginated,
  TagItem,
  CategoryItem,
  GalleryListItem,
  GalleryDetail,
  GalleryImage,
  GalleryImagePage,
  SiteConfig,
  FeaturedTag,
  ImageMeta,
} from "./types";
import { availableImages } from "./search-sql";
import { consumeUpstreamRateLimit } from "./rate-limit";
import { USER_AGENT, upstreamUrl } from "./upstream";
import { getUpstreamError } from "./upstream-error";

/**
 * JSON upstream fetch. Consumes one shared per-region quota unit before fetch
 * (same bucket as image MISS / random / calibrate).
 *
 * Note: Next data-cache may still satisfy the subsequent fetch without a network
 * hop; we intentionally charge first (conservative). Prefer route/CDN cache so
 * handlers are not re-entered on hot paths.
 */
export interface ApiFetchOptions {
  timeoutMs?: number;
  /** When `true`, sends `cache: "no-store"` (omitting `next: { revalidate }`) with an `AbortController` timeout. */
  bypassCache?: boolean;
}

export async function apiFetch<T>(
  path: string,
  revalidateSeconds = 900,
  opts?: ApiFetchOptions
): Promise<T> {
  await consumeUpstreamRateLimit();

  const bypassCache = opts?.bypassCache === true;
  const timeoutMs =
    opts?.timeoutMs ?? (bypassCache ? 15_000 : undefined);

  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let signal: AbortSignal | undefined;

  if (timeoutMs && timeoutMs > 0) {
    if (bypassCache) {
      controller = new AbortController();
      signal = controller.signal;
      timer = setTimeout(() => {
        controller?.abort();
      }, timeoutMs);
    } else {
      signal = AbortSignal.timeout(timeoutMs);
    }
  }

  try {
    const res = await fetch(upstreamUrl(path), {
      ...(bypassCache
        ? { cache: "no-store" as const }
        : { next: { revalidate: revalidateSeconds } }),
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) {
      const upstreamError = getUpstreamError(res.status);
      if (upstreamError) throw upstreamError;
      throw new Error(`API ${res.status}: ${path}`);
    }
    return (await res.json()) as T;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

export async function getSiteConfig(): Promise<SiteConfig> {
  return apiFetch("/v1/site-config", 3600, { timeoutMs: 8_000 });
}

export async function getFeaturedTags(): Promise<{ items: FeaturedTag[] }> {
  return apiFetch("/v1/featured-tags", 3600, { timeoutMs: 8_000 });
}

export async function getCategories(): Promise<{
  items: CategoryItem[];
  total: number;
}> {
  return apiFetch("/v1/categories", 3600);
}

export async function getTags(
  limit = 48,
  offset = 0
): Promise<Paginated<TagItem>> {
  return apiFetch(`/v1/tags?limit=${limit}&offset=${offset}`, 1800);
}

export async function getAllTags(): Promise<Paginated<TagItem>> {
  // The 20,000-item payload exceeds Next's 2 MB data-cache limit.
  // The API route caches the complete response at the CDN layer instead.
  return apiFetch("/v1/tags?limit=20000&offset=0", 0);
}

/** Shared with dense-tail boundary search so both paths use one definition. */
export function isDisplayableGallery(gallery: GalleryListItem): boolean {
  return (
    (gallery.uploaded_images ?? 0) > 0 && Boolean(gallery.cover?.image_id)
  );
}

/**
 * Fetch galleries with uploaded covers.
 * Upstream offsets address raw galleries, so every examined item advances the
 * cursor even when it is filtered out. Scan sequentially to avoid skipped rows.
 */
export async function getGalleries(
  limit = 24,
  offset = 0,
  category?: string
): Promise<Paginated<GalleryListItem> & { next_offset: number }> {
  const batchSize = Math.min(48, Math.max(limit * 2, limit));
  const maxScans = 12;
  // Align with upstream latency at large offsets (measured ~7.4s at offset=50k).
  const FETCH_TIMEOUT_MS = 12_000;
  const collected: GalleryListItem[] = [];
  const seen = new Set<number>();
  let cursor = Math.max(0, offset);
  let total = 0;
  let scans = 0;
  let exhausted = false;
  let lastData: Paginated<GalleryListItem> | null = null;

  while (collected.length < limit && scans < maxScans && !exhausted) {
    const params = new URLSearchParams({
      limit: String(batchSize),
      offset: String(cursor),
    });
    if (category) params.set("category", category);

    const data = await apiFetch<Paginated<GalleryListItem>>(
      `/v1/galleries?${params}`,
      300,
      { timeoutMs: FETCH_TIMEOUT_MS }
    );
    lastData = data;
    total = data.total;
    scans += 1;

    if (data.offset !== cursor) {
      throw new Error("UPSTREAM_GALLERY_OFFSET_MISMATCH");
    }

    const raw = data.items || [];
    if (raw.length === 0) {
      exhausted = true;
      break;
    }

    const pageStart = cursor;
    let consumed = 0;
    for (const gallery of raw) {
      consumed += 1;
      if (seen.has(gallery.id)) continue;
      seen.add(gallery.id);
      if (!isDisplayableGallery(gallery)) continue;
      collected.push(gallery);
      if (collected.length >= limit) break;
    }

    cursor = pageStart + consumed;

    if (consumed === raw.length && cursor >= total) {
      exhausted = true;
    }
  }

  const nextOffset = cursor;
  const hasNext = !exhausted && nextOffset < total;

  return {
    items: collected,
    total: lastData?.total ?? total,
    limit,
    offset,
    page: lastData?.page,
    total_pages: lastData?.total_pages,
    has_prev: offset > 0,
    has_next: hasNext,
    next_offset: nextOffset,
  };
}

function isGalleryImage(value: unknown): value is GalleryImage {
  if (!value || typeof value !== "object") return false;
  return typeof (value as { id?: unknown }).id === "number";
}

function normalizeImages(payload: unknown): GalleryImage[] {
  if (Array.isArray(payload)) {
    return payload.filter(isGalleryImage);
  }
  if (!payload || typeof payload !== "object") return [];

  const record = payload as Record<string, unknown>;
  const candidates = [
    record.images,
    record.items,
    (record.data as Record<string, unknown> | undefined)?.images,
    (record.data as Record<string, unknown> | undefined)?.items,
    (record.gallery as Record<string, unknown> | undefined)?.images,
  ];

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter(isGalleryImage);
  }
  return [];
}

function getImageTotal(payload: unknown, fallback: number): number {
  if (!payload || typeof payload !== "object") return fallback;
  const record = payload as Record<string, unknown>;
  const values = [
    record.uploaded_images,
    record.image_count,
    record.total,
    (record.pagination as Record<string, unknown> | undefined)?.total,
    (record.gallery as Record<string, unknown> | undefined)?.uploaded_images,
    (record.gallery as Record<string, unknown> | undefined)?.image_count,
  ];
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return fallback;
}

export { availableImages };

export async function getGallery(
  id: number | string,
  options?: { bypassCache?: boolean; timeoutMs?: number }
): Promise<GalleryDetail> {
  const bypassCache = options?.bypassCache === true;
  const timeoutMs =
    options?.timeoutMs ?? (bypassCache ? 15_000 : undefined);
  const gallery = await apiFetch<GalleryDetail>(`/v1/gallery/${id}`, 3600, {
    ...(bypassCache ? { bypassCache: true } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  gallery.images = availableImages(
    Array.isArray(gallery.images) ? gallery.images : []
  );
  return gallery;
}

export async function getGalleryImages(
  id: number | string,
  offset = 0,
  limit = 20,
  expectedTotal = 0,
  afterSortOrder = offset
): Promise<GalleryImagePage> {
  const safeOffset = Math.max(0, offset);
  const safeLimit = Math.min(40, Math.max(1, limit));
  const safeAfterSortOrder = Math.max(0, afterSortOrder);
  // The upstream OpenAPI exposes image_limit/image_offset; limit/offset is ignored.
  const payload = await apiFetch<unknown>(
    `/v1/gallery/${id}?image_limit=${safeLimit}&image_offset=${safeOffset}`,
    300
  );
  const allImages = availableImages(normalizeImages(payload));
  const total = getImageTotal(
    payload,
    Math.max(expectedTotal, safeOffset, allImages.length)
  );
  const items = allImages
    .filter(
      (image) =>
        !(typeof image.sort_order === "number" && image.sort_order > 0) ||
        image.sort_order > safeAfterSortOrder
    )
    .slice(0, safeLimit);

  if (items.length === 0 && safeOffset < total) {
    throw new Error("暂时没有加载到新的图片，请稍后重试");
  }

  const nextOffset = safeOffset + items.length;
  return {
    items,
    total,
    offset: safeOffset,
    limit: safeLimit,
    next_offset: nextOffset,
    has_more: nextOffset < total,
  };
}

export async function getImageMeta(
  id: number | string
): Promise<ImageMeta> {
  return apiFetch(`/v1/image/${id}/meta`, 86400);
}

export { imageUrl } from "./image-url";
