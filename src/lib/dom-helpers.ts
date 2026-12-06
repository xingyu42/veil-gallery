const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_ROLES = new Set(["textbox", "combobox", "searchbox"]);

interface ElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export interface ViewportQueryEnv {
  matchMedia?: ((query: string) => { matches: boolean }) | null;
  innerWidth?: number | null;
}

export function matchesMediaQueryOrMinWidth(
  mediaQuery: string,
  minWidthPx: number,
  env?: ViewportQueryEnv
): boolean {
  const hasExplicitMatchMedia = env !== undefined && "matchMedia" in env;
  const matchMediaFn = hasExplicitMatchMedia
    ? env.matchMedia
    : typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? (query: string) => window.matchMedia(query)
      : null;

  if (typeof matchMediaFn === "function") {
    try {
      const result = matchMediaFn(mediaQuery);
      if (result && typeof result.matches === "boolean") {
        return result.matches;
      }
    } catch {}
  }

  const width =
    env !== undefined && "innerWidth" in env
      ? env.innerWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : null;

  if (typeof width === "number" && Number.isFinite(width) && width > 0) {
    return width >= minWidthPx;
  }

  return true;
}

export function subscribeMediaQueryChange(
  mediaQuery: string,
  onChange: () => void
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia(mediaQuery);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    if (typeof mq.addListener === "function") {
      mq.addListener(onChange);
      return () => mq.removeListener(onChange);
    }
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }

  return () => {};
}

export function isEditableElement(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const el = node as ElementLike;
  if (
    typeof el.tagName === "string" &&
    EDITABLE_TAGS.has(el.tagName.toUpperCase())
  ) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const contentEditable = el.getAttribute("contenteditable");
    if (contentEditable === "" || contentEditable === "true") {
      return true;
    }
    const role = el.getAttribute("role")?.toLowerCase();
    if (role && EDITABLE_ROLES.has(role)) {
      return true;
    }
  }
  if (
    typeof el.closest === "function" &&
    el.closest(
      '[contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"]'
    )
  ) {
    return true;
  }
  return false;
}

export function scrollPageToTop(): void {
  if (typeof window === "undefined" || typeof window.scrollTo !== "function") {
    return;
  }
  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollTo({
    top: 0,
    behavior: prefersReduced ? "auto" : "smooth",
  });
}
