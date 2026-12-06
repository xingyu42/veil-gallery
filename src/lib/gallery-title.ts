export interface ParsedGalleryTitle {
  /** Model name or clean work title without trailing counts or redundant brand prefix. */
  primaryTitle: string;
  /** Extracted studio or publisher label when present in the raw title. */
  brand: string | null;
  /** Extracted issue / volume / serial token when genuinely present. */
  issue: string | null;
}

const KNOWN_BRAND_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /^(?:YiTuYu\s*艺图语|艺图语)/i, label: "YiTuYu" },
  { re: /^(?:XiuRen\s*秀人网|秀人网)/i, label: "XiuRen" },
  { re: /^(?:IESS\s*异思趣向|异思趣向)/i, label: "IESS" },
  { re: /^(?:XingYan\s*星颜社|星颜社)/i, label: "XingYan" },
  { re: /^(?:XiaoYu\s*语画界|语画界)/i, label: "XiaoYu" },
  { re: /^(?:HuaYang\s*花漾|花漾)/i, label: "HuaYang" },
  { re: /^(?:IMiss\s*爱蜜社|爱蜜社)/i, label: "IMiss" },
  { re: /^(?:MFStar\s*模范学院|模范学院)/i, label: "MFStar" },
  { re: /^(?:FEILIN\s*嗲囡囡|嗲囡囡)/i, label: "FEILIN" },
  { re: /^(?:YouMi\s*尤蜜荟|尤蜜荟)/i, label: "YouMi" },
  { re: /^(?:MiStar\s*魅妍社|魅妍社)/i, label: "MiStar" },
  { re: /^(?:MyGirl\s*美媛馆|美媛馆)/i, label: "MyGirl" },
  { re: /^(?:BoLoli\s*波萝社|波萝社)/i, label: "BoLoli" },
  { re: /^(?:UGirls\s*尤果网|尤果网)/i, label: "UGirls" },
  { re: /^(?:TuiGirl\s*推女郎|推女郎)/i, label: "TuiGirl" },
  { re: /^(?:YouWu\s*尤物馆|尤物馆)/i, label: "YouWu" },
  { re: /^MetArt(?:-X)?\b/i, label: "MetArt" },
  { re: /^FemJoy\b/i, label: "FemJoy" },
  { re: /^X-?Art\b/i, label: "X-Art" },
  { re: /^Graphis\b/i, label: "Graphis" },
  { re: /^HEGRE\b/i, label: "Hegre" },
];

const TRAILING_COUNT_RE =
  /\s*[\[(（【]\s*\d+\s*[Pp张図](?:\s*[-+/–—]\s*\d+\s*[Vv])?\s*[\])）】]\s*$/;
const ISSUE_RE = /\b(?:(?:[A-Z]{2,6}\s+)?(?:No\.?|Vol\.?|VOL\.?)\s*#?\d+[A-Za-z0-9-]*|Part\s*\d+|Pt\.?\s*\d+|#\d+)\b/i;
const BILINGUAL_STUDIO_RE = /^([A-Za-z][A-Za-z0-9-]{1,14}[\u4e00-\u9fff]{2,8})\b/;
const COSER_PREFIX_RE = /^(Coser)\s*[@:：]\s*/i;
const JP_PREFIX_RE = /^(JP)\s+/i;

function normalizeSeparators(value: string): string {
  return value
    .replace(/^[\s\-–—·:|/]+|[\s\-–—·:|/]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Parses raw upstream gallery titles into display-ready components without
 * inventing missing serial numbers or brands.
 */
export function parseGalleryTitle(
  rawTitle: string,
  seriesNumber?: string | null
): ParsedGalleryTitle {
  const original = rawTitle.trim();
  if (!original) {
    return {
      primaryTitle: "未命名图集",
      brand: null,
      issue: seriesNumber?.trim() || null,
    };
  }

  let working = original;
  let prev = "";
  while (working !== prev) {
    prev = working;
    working = working.replace(TRAILING_COUNT_RE, "").trim();
  }

  let brand: string | null = null;
  for (const entry of KNOWN_BRAND_PATTERNS) {
    const match = working.match(entry.re);
    if (match) {
      brand = entry.label;
      working = normalizeSeparators(working.slice(match[0].length));
      break;
    }
  }

  if (!brand) {
    const coserMatch = working.match(COSER_PREFIX_RE);
    if (coserMatch) {
      brand = "Coser";
      working = normalizeSeparators(working.slice(coserMatch[0].length));
    } else {
      const biMatch = working.match(BILINGUAL_STUDIO_RE);
      if (biMatch) {
        brand = biMatch[1];
        working = normalizeSeparators(working.slice(biMatch[0].length));
      } else {
        const jpMatch = working.match(JP_PREFIX_RE);
        if (jpMatch) {
          brand = "JP";
          working = normalizeSeparators(working.slice(jpMatch[0].length));
        }
      }
    }
  }

  let issue: string | null = seriesNumber?.trim() || null;
  const issueMatch = working.match(ISSUE_RE);
  if (issueMatch) {
    if (!issue) {
      issue = issueMatch[0].replace(/\s+/g, " ").trim();
    }
    const idx = issueMatch.index ?? -1;
    if (idx >= 0) {
      const before = working.slice(0, idx);
      const after = working.slice(idx + issueMatch[0].length);
      working = normalizeSeparators(`${before} ${after}`);
    }
  }

  const fallbackClean = normalizeSeparators(original.replace(TRAILING_COUNT_RE, ""));
  const primaryTitle = working || fallbackClean || original;

  return {
    primaryTitle,
    brand,
    issue,
  };
}

const COSER_HANDLE_RE = /\bCoser\s*[@:：]\s*([^\s\-–—/|()（）[\]【】]+)/i;
const DASH_TITLE_SPLIT_RE = /\s+[-–—]\s+/;
const MAX_TITLE_MODEL_LENGTH = 28;
const MAX_TITLE_MODEL_WORDS = 4;

/**
 * Extract a probable model name candidate from a raw gallery title when
 * Gallery Enrichment (`model_name_cn` / `model_name`) is not yet populated.
 * Returns `null` for generic titles lacking studio, issue, handle, or dash markers.
 */
export function extractTitleModelCandidate(
  rawTitle: string,
  seriesNumber?: string | null
): string | null {
  const original = rawTitle.trim();
  if (!original) return null;

  const coserHandle = original.match(COSER_HANDLE_RE);
  if (coserHandle?.[1]) {
    const candidate = normalizeSeparators(coserHandle[1]);
    if (candidate && candidate.length <= MAX_TITLE_MODEL_LENGTH) {
      return candidate;
    }
  }

  const parsed = parseGalleryTitle(original, seriesNumber);
  const primary = parsed.primaryTitle.trim();
  if (!primary || primary === "未命名图集") return null;

  const dashSplit = primary.split(DASH_TITLE_SPLIT_RE);
  if (dashSplit.length >= 2) {
    const beforeDash = normalizeSeparators(dashSplit[0] ?? "");
    if (
      beforeDash &&
      beforeDash.length <= MAX_TITLE_MODEL_LENGTH &&
      beforeDash.split(/\s+/).length <= MAX_TITLE_MODEL_WORDS
    ) {
      return beforeDash;
    }
  }

  if (parsed.brand || parsed.issue) {
    const words = primary.split(/\s+/).filter(Boolean);
    if (
      primary.length <= MAX_TITLE_MODEL_LENGTH &&
      words.length <= MAX_TITLE_MODEL_WORDS
    ) {
      return primary;
    }
  }

  return null;
}
