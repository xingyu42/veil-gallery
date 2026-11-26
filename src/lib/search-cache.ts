import { unstable_cache } from "next/cache";

/**
 * Cache successful read-only search/directory queries across SSR and API routes
 * using Next.js Data Cache (5 min default), while never caching thrown errors
 * and bypassing cleanly inside Vitest / non-Next runtimes.
 */
export async function withSearchCache<T>(
  keyParts: readonly string[],
  revalidateSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  if (process.env.VITEST || process.env.NODE_ENV === "test") {
    return loader();
  }

  try {
    const serializedKey = JSON.stringify(keyParts);
    const cached = unstable_cache(loader, ["veil-search", serializedKey], {
      revalidate: revalidateSeconds,
    });
    return await cached();
  } catch (error) {
    if (error instanceof Error && /incrementalCache/i.test(error.message)) {
      return loader();
    }
    throw error;
  }
}
