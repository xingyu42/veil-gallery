import { isEditableElement } from "./dom-helpers";

export const ADMIN_SIDEBAR_COLLAPSED_KEY = "veil:admin-sidebar-collapsed";
export const ADMIN_SIDEBAR_PREF_KEY = "veil_admin_sidebar";

export function parseAdminSidebarPreference(
  raw: string | undefined | null
): boolean | undefined {
  if (raw === "1") return true;
  if (raw === "0") return false;
  return undefined;
}

export function readAdminSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(ADMIN_SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeAdminSidebarCollapsed(collapsed: boolean): void {
  if (typeof window === "undefined") return;
  const value = collapsed ? "1" : "0";
  try {
    window.localStorage.setItem(ADMIN_SIDEBAR_COLLAPSED_KEY, value);
  } catch {}
  try {
    if (typeof document !== "undefined") {
      document.cookie = `${ADMIN_SIDEBAR_PREF_KEY}=${value}; path=/; max-age=31536000; samesite=lax`;
    }
  } catch {}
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
