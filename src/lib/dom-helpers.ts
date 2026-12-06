const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_ROLES = new Set(["textbox", "combobox", "searchbox"]);

interface ElementLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

/**
 * Determine whether a DOM node or event target is an editable form/text control.
 */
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

/**
 * Scroll the viewport back to the top while respecting `prefers-reduced-motion`.
 */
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
