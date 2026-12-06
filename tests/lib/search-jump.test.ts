import { describe, expect, it } from "vitest";
import { parsePositiveIntId } from "@/lib/account-types";
import * as searchJump from "@/lib/search-jump";
import {
  parseDirectGalleryJump,
  shouldHandleSearchShortcut,
} from "@/lib/search-jump";

describe("parsePositiveIntId (used directly without middle-man wrapper)", () => {
  it("parses valid 32-bit positive integer strings and trims whitespace", () => {
    expect(parsePositiveIntId("447")).toBe(447);
    expect(parsePositiveIntId(" 12345 ")).toBe(12345);
    expect(parsePositiveIntId("2147483647")).toBe(2147483647);
    expect("parsePurePositiveGalleryId" in searchJump).toBe(false);
  });

  it("rejects zero, negative, leading-zero, out-of-range, and non-numeric strings", () => {
    expect(parsePositiveIntId("")).toBeNull();
    expect(parsePositiveIntId("   ")).toBeNull();
    expect(parsePositiveIntId("0")).toBeNull();
    expect(parsePositiveIntId("0447")).toBeNull();
    expect(parsePositiveIntId("-42")).toBeNull();
    expect(parsePositiveIntId("2147483648")).toBeNull();
    expect(parsePositiveIntId("Vol.447")).toBeNull();
    expect(parsePositiveIntId("id:447")).toBeNull();
    expect(parsePositiveIntId("447 448")).toBeNull();
  });
});

describe("parseDirectGalleryJump", () => {
  it("recognizes explicit id:<number> syntax with ASCII or fullwidth colon and case-insensitivity", () => {
    expect(parseDirectGalleryJump("id:12345")).toEqual({
      galleryId: 12345,
      source: "id-prefix",
    });
    expect(parseDirectGalleryJump("  ID: 447  ")).toEqual({
      galleryId: 447,
      source: "id-prefix",
    });
    expect(parseDirectGalleryJump("Id：8888")).toEqual({
      galleryId: 8888,
      source: "id-prefix",
    });
  });

  it("recognizes relative and same-origin gallery detail URLs with optional trailing slash, query, or hash", () => {
    expect(parseDirectGalleryJump("/gallery/12345")).toEqual({
      galleryId: 12345,
      source: "gallery-url",
    });
    expect(parseDirectGalleryJump(" /gallery/447/?from=share#top ")).toEqual({
      galleryId: 447,
      source: "gallery-url",
    });
    expect(
      parseDirectGalleryJump("https://veil.example.com/gallery/9001?ref=copy", {
        currentOrigin: "https://veil.example.com",
      })
    ).toEqual({
      galleryId: 9001,
      source: "gallery-url",
    });
    expect(
      parseDirectGalleryJump("http://localhost:3000/gallery/88/", {
        currentOrigin: "http://localhost:3000",
      })
    ).toEqual({
      galleryId: 88,
      source: "gallery-url",
    });
  });

  it("rejects cross-origin URLs, non-detail gallery paths, malformed id: inputs, and pure numbers", () => {
    expect(parseDirectGalleryJump("447")).toBeNull();
    expect(parseDirectGalleryJump("8888")).toBeNull();
    expect(parseDirectGalleryJump("12345")).toBeNull();
    expect(parseDirectGalleryJump("id:0")).toBeNull();
    expect(parseDirectGalleryJump("id:0447")).toBeNull();
    expect(parseDirectGalleryJump("id:-5")).toBeNull();
    expect(parseDirectGalleryJump("id:2147483648")).toBeNull();
    expect(parseDirectGalleryJump("id:123 extra")).toBeNull();
    expect(parseDirectGalleryJump("/gallery/12345/images")).toBeNull();
    expect(parseDirectGalleryJump("/gallery/abc")).toBeNull();
    expect(
      parseDirectGalleryJump("https://other-site.example/gallery/9001", {
        currentOrigin: "https://veil.example.com",
      })
    ).toBeNull();
    expect(
      parseDirectGalleryJump("https://veil.example.com/gallery/9001")
    ).toBeNull();
  });
});

describe("shouldHandleSearchShortcut", () => {
  it("matches bare / and Cmd/Ctrl + K when no input is focused and no overlay is open", () => {
    expect(shouldHandleSearchShortcut({ key: "/" })).toBe(true);
    expect(shouldHandleSearchShortcut({ key: "k", metaKey: true })).toBe(true);
    expect(shouldHandleSearchShortcut({ key: "K", ctrlKey: true })).toBe(true);
    expect(
      shouldHandleSearchShortcut({
        key: "/",
        target: { tagName: "BODY" },
      })
    ).toBe(true);
  });

  it("ignores unrelated keys, modified slash, IME composition, prevented events, editable targets, and open overlays", () => {
    expect(shouldHandleSearchShortcut({ key: "k" })).toBe(false);
    expect(shouldHandleSearchShortcut({ key: "/", ctrlKey: true })).toBe(false);
    expect(shouldHandleSearchShortcut({ key: "/", metaKey: true })).toBe(false);
    expect(shouldHandleSearchShortcut({ key: "k", metaKey: true, altKey: true })).toBe(
      false
    );
    expect(shouldHandleSearchShortcut({ key: "/", defaultPrevented: true })).toBe(
      false
    );
    expect(shouldHandleSearchShortcut({ key: "/", isComposing: true })).toBe(false);
    expect(
      shouldHandleSearchShortcut(
        { key: "/" },
        { hasOpenOverlay: true }
      )
    ).toBe(false);
    expect(
      shouldHandleSearchShortcut(
        { key: "k", metaKey: true },
        { hasOpenOverlay: true }
      )
    ).toBe(false);

    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
      {
        tagName: "DIV",
        getAttribute: (name: string) => (name === "role" ? "combobox" : null),
      },
      {
        tagName: "SPAN",
        closest: (selector: string) =>
          selector.includes("contenteditable") ? { tagName: "DIV" } : null,
      },
    ]) {
      expect(shouldHandleSearchShortcut({ key: "/", target })).toBe(false);
      expect(
        shouldHandleSearchShortcut({ key: "k", ctrlKey: true, target })
      ).toBe(false);
    }

    expect(
      shouldHandleSearchShortcut(
        { key: "/" },
        { activeElement: { tagName: "INPUT" } }
      )
    ).toBe(false);
  });
});
