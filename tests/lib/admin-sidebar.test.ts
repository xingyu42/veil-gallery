import { afterEach, describe, expect, it } from "vitest";
import {
  ADMIN_SIDEBAR_COLLAPSED_KEY,
  ADMIN_SIDEBAR_PREF_KEY,
  isSidebarToggleShortcut,
  parseAdminSidebarPreference,
  readAdminSidebarCollapsed,
  writeAdminSidebarCollapsed,
} from "@/lib/admin-sidebar";

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = originalWindow;
  }
});

describe("admin-sidebar persistence & Cmd/Ctrl+B shortcut", () => {
  it("reads and writes collapsed preference safely in SSR, browser localStorage, and restricted storage", () => {
    delete (globalThis as Record<string, unknown>).window;
    expect(readAdminSidebarCollapsed()).toBe(false);
    expect(() => writeAdminSidebarCollapsed(true)).not.toThrow();

    const store = new Map<string, string>();
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };

    expect(readAdminSidebarCollapsed()).toBe(false);
    writeAdminSidebarCollapsed(true);
    expect(store.get(ADMIN_SIDEBAR_COLLAPSED_KEY)).toBe("1");
    expect(readAdminSidebarCollapsed()).toBe(true);

    writeAdminSidebarCollapsed(false);
    expect(store.get(ADMIN_SIDEBAR_COLLAPSED_KEY)).toBe("0");
    expect(readAdminSidebarCollapsed()).toBe(false);

    // Storage throwing (e.g. private browsing quota) degrades safely
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    };
    expect(readAdminSidebarCollapsed()).toBe(false);
    expect(() => writeAdminSidebarCollapsed(true)).not.toThrow();
    expect(ADMIN_SIDEBAR_PREF_KEY).toBe("veil_admin_sidebar");
    expect(parseAdminSidebarPreference("1")).toBe(true);
    expect(parseAdminSidebarPreference("0")).toBe(false);
    expect(parseAdminSidebarPreference(undefined)).toBeUndefined();
  });

  it("matches Cmd+B and Ctrl+B outside editable targets and ignores other combinations", () => {
    expect(isSidebarToggleShortcut({ key: "b", metaKey: true })).toBe(true);
    expect(isSidebarToggleShortcut({ key: "B", ctrlKey: true })).toBe(true);
    expect(isSidebarToggleShortcut({ key: "b", metaKey: false, ctrlKey: false })).toBe(
      false
    );
    expect(
      isSidebarToggleShortcut({ key: "b", ctrlKey: true, shiftKey: true })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({ key: "b", metaKey: true, altKey: true })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({ key: "k", metaKey: true })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        defaultPrevented: true,
      })
    ).toBe(false);

    // Ignore when focused inside form inputs or contentEditable nodes
    expect(
      isSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        target: { tagName: "INPUT" } as unknown as EventTarget,
      })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({
        key: "b",
        metaKey: true,
        target: { tagName: "TEXTAREA" } as unknown as EventTarget,
      })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        target: { tagName: "DIV", isContentEditable: true } as unknown as EventTarget,
      })
    ).toBe(false);
    expect(
      isSidebarToggleShortcut({
        key: "b",
        ctrlKey: true,
        target: { tagName: "BUTTON", isContentEditable: false } as unknown as EventTarget,
      })
    ).toBe(true);
  });
});
