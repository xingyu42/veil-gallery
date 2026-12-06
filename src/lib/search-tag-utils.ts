const TRAILING_COUNT_MARKER_RE =
  /(\s*[(\[（【]\s*\d+\s*[pPvV](?:\s*[-–—~+/]\s*\d+\s*[pPvV])*\s*[)\]）】])+\s*$/u;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;

function normalizeTagComparisonKey(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(NON_WORD_RE, " ")
    .trim();
}

/**
 * Strip trailing page/video count markers such as `(70P)`, `(70P – 1V)`, or `[12P]`
 * from a title without touching the display title itself.
 */
export function stripTrailingCountMarker(title: string): string {
  return title.normalize("NFKC").replace(TRAILING_COUNT_MARKER_RE, "").trim();
}

/** Deduplicate raw tags while preserving order and trimming whitespace. */
export function dedupeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Deduplicate raw tags and drop redundant entries that merely repeat the
 * gallery title (with or without trailing count suffixes such as `(70P)`).
 */
export function cleanDisplayTags(
  tags: readonly string[] | null | undefined,
  title?: string | null
): string[] {
  if (!tags || tags.length === 0) return [];
  const deduped = dedupeTags(tags);
  if (!title) return deduped;

  const rawTitleKey = normalizeTagComparisonKey(title);
  const strippedTitleKey = normalizeTagComparisonKey(
    stripTrailingCountMarker(title)
  );
  if (!rawTitleKey && !strippedTitleKey) return deduped;

  return deduped.filter((tag) => {
    const rawKey = normalizeTagComparisonKey(tag);
    const strippedKey = normalizeTagComparisonKey(
      stripTrailingCountMarker(tag)
    );
    if (!rawKey && !strippedKey) return false;
    if (rawTitleKey && (rawKey === rawTitleKey || strippedKey === rawTitleKey)) {
      return false;
    }
    if (
      strippedTitleKey &&
      (rawKey === strippedTitleKey || strippedKey === strippedTitleKey)
    ) {
      return false;
    }
    return true;
  });
}
