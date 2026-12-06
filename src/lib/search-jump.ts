import { parsePositiveIntId } from "./account-types";
import { isEditableElement } from "./dom-helpers";

export { isEditableElement };

export interface DirectGalleryJump {
  galleryId: number;
  source: "id-prefix" | "gallery-url";
}

export interface DirectGalleryJumpOptions {
  currentOrigin?: string | null;
}

export interface SearchShortcutEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  target?: unknown;
}

export interface SearchShortcutContext {
  activeElement?: unknown;
  hasOpenOverlay?: boolean;
}

const ID_PREFIX_RE = /^id\s*[:：]\s*(\S+)$/i;
const GALLERY_PATH_RE = /^\/gallery\/([1-9]\d*)\/?$/;

function parseGalleryPath(pathname: string): number | null {
  const match = GALLERY_PATH_RE.exec(pathname);
  if (!match) return null;
  return parsePositiveIntId(match[1]);
}

function normalizeOrigin(origin: string | null | undefined): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).origin;
  } catch {
    return null;
  }
}

/**
 * Parse explicit `id:<number>` syntax or same-site `/gallery/<number>` detail URLs.
 * Intentionally returns `null` for pure numeric strings so series-number search is never hijacked.
 */
export function parseDirectGalleryJump(
  raw: string,
  options?: DirectGalleryJumpOptions
): DirectGalleryJump | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const prefixMatch = ID_PREFIX_RE.exec(trimmed);
  if (prefixMatch) {
    const galleryId = parsePositiveIntId(prefixMatch[1]);
    return galleryId !== null ? { galleryId, source: "id-prefix" } : null;
  }

  if (trimmed.startsWith("/gallery/")) {
    try {
      const parsed = new URL(trimmed, "https://veil.local");
      const galleryId = parseGalleryPath(parsed.pathname);
      return galleryId !== null ? { galleryId, source: "gallery-url" } : null;
    } catch {
      return null;
    }
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const expectedOrigin = normalizeOrigin(options?.currentOrigin);
    if (!expectedOrigin) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== expectedOrigin) return null;
      const galleryId = parseGalleryPath(parsed.pathname);
      return galleryId !== null ? { galleryId, source: "gallery-url" } : null;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Determine whether a global desktop keydown event should focus the top search input.
 */
export function shouldHandleSearchShortcut(
  event: SearchShortcutEventLike,
  context?: SearchShortcutContext
): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  if (context?.hasOpenOverlay) return false;

  const isSlash =
    event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
  const isModK =
    event.key.toLowerCase() === "k" &&
    Boolean(event.metaKey || event.ctrlKey) &&
    !event.altKey;

  if (!isSlash && !isModK) return false;
  if (isEditableElement(event.target) || isEditableElement(context?.activeElement)) {
    return false;
  }
  return true;
}
