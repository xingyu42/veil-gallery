import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
  return {};
});

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    [key: string]: unknown;
  }) => createElement("a", { href, ...rest }, children),
}));
vi.mock("@/components/FeaturedBar", () => ({
  default: () => null,
}));
vi.mock("@/components/HomeGalleryPreview", () => ({
  default: () => null,
}));
vi.mock("@/lib/api", () => ({
  getSiteConfig: vi.fn(),
  getFeaturedTags: vi.fn(),
}));

import HomePage from "@/app/page";

await mocks;

async function captureRedirect(category?: string): Promise<string> {
  try {
    await HomePage({
      searchParams: Promise.resolve(category !== undefined ? { category } : {}),
    });
  } catch (error) {
    if (error instanceof Error && "digest" in error) {
      return String((error as { digest: unknown }).digest);
    }
    throw error;
  }
  throw new Error(`Expected HomePage(category=${category}) to redirect`);
}

describe("HomePage (/)", () => {
  it("forwards /?category=<cat> to /galleries?category=<encodedCat>", async () => {
    const cjkDigest = await captureRedirect("XingYan星颜社");
    expect(cjkDigest).toBe(
      `NEXT_REDIRECT;replace;/galleries?category=${encodeURIComponent("XingYan星颜社")};307;`
    );

    const trimmedDigest = await captureRedirect("  Cosplay  ");
    expect(trimmedDigest).toBe("NEXT_REDIRECT;replace;/galleries?category=Cosplay;307;");
  });

  it("renders normally without redirecting when category is absent or blank", async () => {
    const element = await HomePage({
      searchParams: Promise.resolve({ category: "   " }),
    });
    expect(element).toBeTruthy();
  });
});
