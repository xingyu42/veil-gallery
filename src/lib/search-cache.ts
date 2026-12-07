import { unstable_cache } from "next/cache";

/**
 * Shared Next.js Data Cache tag attached to all public catalog / search queries
 * so hiding or restoring a gallery purges stale public listings immediately.
 */
export const PUBLIC_CATALOG_CACHE_TAG = "veil-catalog";

/**
 * Separate Next.js Data Cache tag for raw upstream JSON responses (`apiFetch`),
 * keeping upstream quota caches (e.g. 24h image metadata) isolated from single-gallery
 * hide/unhide catalog tag invalidations because visibility is enforced outside `apiFetch`.
 */
export const UPSTREAM_JSON_CACHE_TAG = "veil-upstream-json";

async function runDataCache<T>(
  namespace: string,
  keyParts: readonly string[],
  revalidateSeconds: number,
  loader: () => Promise<T>,
  tags: readonly string[]
): Promise<T> {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return loader();
  }

  try {
    const serializedKey = JSON.stringify(keyParts);
    const cached = unstable_cache(loader, [namespace, serializedKey], {
      revalidate: revalidateSeconds,
      tags: Array.from(new Set(tags)),
    });
    return await cached();
  } catch (error) {
    if (error instanceof Error && /incrementalCache/i.test(error.message)) {
      return loader();
    }
    throw error;
  }
}

/**
 * Cache successful read-only search/directory queries across SSR and API routes
 * using Next.js Data Cache (5 min default), while never caching thrown errors
 * and bypassing cleanly inside Vitest / non-Next runtimes.
 */
export async function withSearchCache<T>(
  keyParts: readonly string[],
  revalidateSeconds: number,
  loader: () => Promise<T>,
  extraTags?: readonly string[]
): Promise<T> {
  const tags =
    extraTags && extraTags.length > 0
      ? [PUBLIC_CATALOG_CACHE_TAG, ...extraTags]
      : [PUBLIC_CATALOG_CACHE_TAG];
  return runDataCache("veil-search", keyParts, revalidateSeconds, loader, tags);
}

/**
 * Cache raw upstream JSON payloads in Next.js Data Cache under a dedicated tag
 * separate from `PUBLIC_CATALOG_CACHE_TAG`, so hiding one gallery never flushes
 * site-wide upstream metadata/detail caches.
 */
export async function withUpstreamCache<T>(
  keyParts: readonly string[],
  revalidateSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  return runDataCache("veil-upstream", keyParts, revalidateSeconds, loader, [
    UPSTREAM_JSON_CACHE_TAG,
  ]);
}
