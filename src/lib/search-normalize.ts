import { Converter } from "opencc-js/t2cn";
import { dedupeTags } from "./search-tag-utils";

export { dedupeTags };

const TRAILING_COUNT_MARKER_RE =
  /(\s*[(\[（【]\s*\d+\s*[pPvV](?:\s*[-–—~+/]\s*\d+\s*[pPvV])*\s*[)\]）】])+\s*$/u;

const HAN_RE = /\p{Script=Han}/u;
const CJK_CHAR_CLASS =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}";
const CJK_TO_ALNUM_RE = new RegExp(`([${CJK_CHAR_CLASS}])([a-z0-9])`, "gu");
const ALNUM_TO_CJK_RE = new RegExp(`([a-z0-9])([${CJK_CHAR_CLASS}])`, "gu");
const LATIN_TO_DIGIT_RE = /([a-z])([0-9])/g;
const DIGIT_TO_LATIN_RE = /([0-9])([a-z])/g;
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu;

const t2sConverter = Converter({ from: "t", to: "cn" });

/**
 * Convert Traditional Chinese characters to Simplified Chinese on the server
 * using OpenCC, with a fast-path skip for strings without Han characters.
 */
export function toSimplifiedChinese(input: string): string {
  if (!HAN_RE.test(input)) return input;
  return t2sConverter(input);
}

/**
 * Strip trailing page/video count markers such as `(70P)`, `(70P – 1V)`, or `[12P]`
 * from a title without touching the display title itself.
 */
export function stripTrailingCountMarker(title: string): string {
  return title.normalize("NFKC").replace(TRAILING_COUNT_MARKER_RE, "").trim();
}

/**
 * Normalize text for search indexing and querying:
 * - NFKC fullwidth-to-halfwidth folding + Traditional-to-Simplified Chinese + lowercase
 * - Space insertion across CJK <-> ASCII alphanumeric boundaries
 * - Symbol/punctuation boundaries collapsed into single spaces
 */
export function normalizeSearchText(input: string): string {
  const folded = toSimplifiedChinese(input.normalize("NFKC")).toLowerCase();
  const spaced = folded
    .replace(CJK_TO_ALNUM_RE, "$1 $2")
    .replace(ALNUM_TO_CJK_RE, "$1 $2")
    .replace(LATIN_TO_DIGIT_RE, "$1 $2")
    .replace(DIGIT_TO_LATIN_RE, "$1 $2")
    .replace(NON_WORD_RE, " ")
    .trim();
  return spaced;
}

/**
 * Build the dedicated searchable title stored in `galleries.search_title`.
 * Preserves issue numbers (e.g. `Vol.447` -> `vol 447`) while stripping trailing count suffixes.
 */
export function normalizeSearchTitle(title: string): string {
  return normalizeSearchText(stripTrailingCountMarker(title));
}

/** Normalize a user search query with the same tokenization rules as indexed text. */
export function normalizeSearchQuery(query: string): string {
  return normalizeSearchText(query);
}

/**
 * Build `galleries.search_tags` by normalizing tags, deduplicating, and dropping
 * redundant tags that merely repeat the entire normalized title.
 */
export function normalizeSearchTags(
  tags: readonly string[],
  normalizedTitle: string
): string {
  const seen = new Set<string>();
  const tokens: string[] = [];

  for (const tag of tags) {
    const normalized = normalizeSearchText(tag);
    if (!normalized) continue;
    if (normalizedTitle && normalized === normalizedTitle) continue;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    tokens.push(normalized);
  }

  return tokens.join(" ");
}
