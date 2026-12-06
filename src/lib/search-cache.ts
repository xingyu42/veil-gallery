import { unstable_cache } from "next/cache";

/**
 * Shared Next.js Data Cache tag attached to all public catalog / search queries
 * so hiding or restoring a gallery purges stale public listings immediately.
 */
export const PUBLIC_CATALOG_CACHE_TAG = "veil-catalog";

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
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return loader();
  }

  try {
    const serializedKey = JSON.stringify(keyParts);
    const tags =
      extraTags && extraTags.length > 0
        ? Array.from(new Set([PUBLIC_CATALOG_CACHE_TAG, ...extraTags]))
        : [PUBLIC_CATALOG_CACHE_TAG];
    const cached = unstable_cache(loader, ["veil-search", serializedKey], {
      revalidate: revalidateSeconds,
      tags,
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
 * Same as `withSearchCache`, while reporting whether the returned value was served
 * from Next.js Data Cache (`fromCache: true`) or freshly loaded from the origin
 * loader (`fromCache: false`).
 */
export async function withSearchCacheMeta<T>(
  keyParts: readonly string[],
  revalidateSeconds: number,
  loader: () => Promise<T>,
  extraTags?: readonly string[]
): Promise<{ data: T; fromCache: boolean }> {
  let ranLoader = false;
  const data = await withSearchCache(
    keyParts,
    revalidateSeconds,
    async () => {
      ranLoader = true;
      return loader();
    },
    extraTags
  );
  return { data, fromCache: !ranLoader };
}
