export const ADMIN_SIDEBAR_COLLAPSED_KEY = "veil:admin-sidebar-collapsed";

/**
 * Read persisted desktop sidebar collapse state safely in SSR and restricted storage.
 */
export function readAdminSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ADMIN_SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Persist desktop sidebar collapse state safely without failing in private browsing.
 */
export function writeAdminSidebarCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      ADMIN_SIDEBAR_COLLAPSED_KEY,
      collapsed ? "1" : "0"
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

interface SidebarShortcutEventLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
}

function isEditableElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
  };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName === "string") {
    const tag = el.tagName.toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return true;
    }
  }
  return false;
}

/**
 * Match `Cmd + B` (macOS) or `Ctrl + B` (Windows/Linux) outside editable controls.
 */
export function isSidebarToggleShortcut(
  event: SidebarShortcutEventLike
): boolean {
  if (event.defaultPrevented) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  if (event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "b") return false;
  if (isEditableElement(event.target)) return false;
  return true;
}
