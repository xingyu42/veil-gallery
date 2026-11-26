/**
 * Shared SQL fragments, escaping, error classification, and paging helpers
 * for the self-hosted Neon search index.
 */

import type { GalleryImage } from "./types";

export const DISPLAYABLE_GALLERY_SQL =
  "uploaded_images > 0 AND cover_image_id IS NOT NULL";

/**
 * Filter a gallery image list down to uploaded, active images in display order.
 * Shared across runtime gallery pages and offline/read-through enrichment.
 */
export function availableImages(images: GalleryImage[]): GalleryImage[] {
  return images
    .filter((image) => {
      const statusOk = image.status === "active" || !image.status;
      const uploaded = image.uploaded === true || image.uploaded === undefined;
      return statusOk && uploaded;
    })
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
}

/** Escape `%`, `_`, and `\` for SQL `ILIKE ... ESCAPE '\\'` patterns. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Identify errors caused by ParadeDB `pg_search` extension, schema, type,
 * operator, or BM25 index being absent on the target Postgres instance.
 * Intentionally excludes general SQL syntax errors so bugs are never masked.
 */
export function isPgSearchUnavailableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message;
  if (/\bsyntax error\b/i.test(msg)) return false;
  return /extension[^"\n]*pg_search|access method\s+"?paradedb"?|schema\s+"?pdb"?\s+does not exist|(?:type|function)\s+"?pdb\.[^"\s]*"?\s+does not exist|operator does not exist|\b(?:galleries|tags)_bm25_idx\b/i.test(
    msg
  );
}

/**
 * Parse a strict positive integer (`>= 1`) from a query string parameter.
 * Returns `null` when absent/blank, or `NaN` when invalid.
 */
export function parseStrictPositiveInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : Number.NaN;
}

function parseStrictNonNegativeInt(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return Number.NaN;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : Number.NaN;
}

export type PagingValidationResult =
  | { ok: true; limit: number; offset: number }
  | { ok: false; message: string };

/**
 * Validate `limit` (`>= 1`, clamped to `maxLimit`) and `offset` (`>= 0`)
 * query parameters consistently across search and tags API routes.
 */
export function validatePagingParams(
  searchParams: URLSearchParams,
  defaultLimit: number,
  maxLimit: number
): PagingValidationResult {
  const parsedLimit = parseStrictPositiveInt(searchParams.get("limit"));
  let limit = defaultLimit;
  if (parsedLimit !== null) {
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return { ok: false, message: "Invalid limit parameter" };
    }
    limit = Math.min(maxLimit, parsedLimit);
  }

  const parsedOffset = parseStrictNonNegativeInt(searchParams.get("offset"));
  let offset = 0;
  if (parsedOffset !== null) {
    if (!Number.isInteger(parsedOffset) || parsedOffset < 0) {
      return { ok: false, message: "Invalid offset parameter" };
    }
    offset = parsedOffset;
  }

  return { ok: true, limit, offset };
}

/**
 * Normalize a Next.js App Router query param (`string | string[] | undefined`)
 * by returning the trimmed first value (never throws on duplicate params).
 */
export function firstQueryParam(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return typeof value === "string" ? value.trim() : "";
}
