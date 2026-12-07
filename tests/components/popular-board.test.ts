import * as React from "react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { GalleryListItem } from "@/lib/types";

(globalThis as Record<string, unknown>).React = React;

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    replace: _replace,
    ...rest
  }: {
    href: string;
    children?: ReactNode;
    prefetch?: boolean;
    replace?: boolean;
    [key: string]: unknown;
  }) => {
    void _prefetch;
    void _replace;
    return createElement("a", { href, ...rest }, children);
  },
}));

import GalleryCard from "@/components/GalleryCard";
import MasonryGrid from "@/components/MasonryGrid";

function makeGallery(id: number): GalleryListItem {
  return {
    id,
    title: `[Brand] Vol.${id} Sample Model ${id}`,
    series_number: `Vol.${id}`,
    category: "Brand",
    image_count: 32,
    uploaded_images: 32,
    status: "ready",
    updated_at: "2026-12-06T00:00:00.000Z",
    cover: {
      image_id: 7000 + id,
      width: 1200,
      height: 1600,
      orientation: "portrait",
    },
  };
}

describe("Popular board out-of-frame monospaced rank rendering", () => {
  it("renders 01/02/03 in bold foreground mono tabular-nums and #4+ in subtle neutral mono in the bottom title row (never inside the cover)", () => {
    for (const topRank of [1, 2, 3]) {
      const html = renderToStaticMarkup(
        createElement(GalleryCard, {
          gallery: makeGallery(100 + topRank),
          rank: topRank,
        })
      );
      const padded = String(topRank).padStart(2, "0");

      // Rank appears in bottom title row right before the gallery link, outside the cover container
      const coverEndIdx = html.indexOf("</button></div><div class=\"mt-1.5");
      const rankIdx = html.indexOf(`data-popular-rank="${topRank}"`);
      const linkIdx = html.indexOf(`href="/gallery/${100 + topRank}"`);
      expect(coverEndIdx).toBeGreaterThan(-1);
      expect(rankIdx).toBeGreaterThan(coverEndIdx);
      expect(rankIdx).toBeLessThan(linkIdx);

      // Bold primary foreground, tabular-nums mono, zero gold/silver/bronze/color tint
      const rankMatch = html.match(
        new RegExp(`<span[^>]*data-popular-rank="${topRank}"[^>]*>${padded}</span>`)
      );
      expect(rankMatch, `rank ${topRank} span`).not.toBeNull();
      const spanTag = rankMatch![0];
      expect(spanTag).toContain("font-mono");
      expect(spanTag).toContain("tabular-nums");
      expect(spanTag).toContain("font-semibold");
      expect(spanTag).toContain("text-foreground");
      expect(spanTag).not.toMatch(
        /amber|yellow|gold|orange|bronze|silver|emerald|blue|purple|pink|rose|red|bg-/
      );
    }

    for (const lowerRank of [4, 12]) {
      const html = renderToStaticMarkup(
        createElement(GalleryCard, {
          gallery: makeGallery(200 + lowerRank),
          rank: lowerRank,
        })
      );
      const padded = String(lowerRank).padStart(2, "0");
      const rankMatch = html.match(
        new RegExp(
          `<span[^>]*data-popular-rank="${lowerRank}"[^>]*>${padded}</span>`
        )
      );
      expect(rankMatch, `rank ${lowerRank} span`).not.toBeNull();
      const spanTag = rankMatch![0];
      expect(spanTag).toContain("font-mono");
      expect(spanTag).toContain("tabular-nums");
      expect(spanTag).toContain("text-subtle");
      expect(spanTag).not.toContain("font-semibold");
      expect(spanTag).not.toMatch(
        /amber|yellow|gold|orange|bronze|silver|emerald|blue|purple|pink|rose|red|bg-/
      );
    }
  });

  it("omits rank markup completely on non-popular cards and default MasonryGrid", () => {
    const singleHtml = renderToStaticMarkup(
      createElement(GalleryCard, { gallery: makeGallery(301) })
    );
    expect(singleHtml).not.toContain("data-popular-rank");

    const defaultGridHtml = renderToStaticMarkup(
      createElement(MasonryGrid, {
        items: [makeGallery(301), makeGallery(302), makeGallery(303), makeGallery(304)],
      })
    );
    expect(defaultGridHtml).not.toContain("data-popular-rank");

    const rankedGridHtml = renderToStaticMarkup(
      createElement(MasonryGrid, {
        items: [makeGallery(301), makeGallery(302), makeGallery(303), makeGallery(304)],
        showRank: true,
      })
    );
    expect(rankedGridHtml).toContain('data-popular-rank="1"');
    expect(rankedGridHtml).toContain(">01<");
    expect(rankedGridHtml).toContain('data-popular-rank="4"');
    expect(rankedGridHtml).toContain(">04<");
  });

  it("renders ranked boards as a left-aligned uniform 3:4 grid without masonry column/row placement", () => {
    const landscapeItem: GalleryListItem = {
      ...makeGallery(401),
      cover: {
        image_id: 8401,
        width: 1600,
        height: 900,
        orientation: "landscape",
      },
    };
    const html = renderToStaticMarkup(
      createElement(MasonryGrid, {
        items: [landscapeItem, makeGallery(402)],
        showRank: true,
      })
    );
    expect(html).toContain("gap-y-3.5 sm:gap-y-5");
    expect(html).toContain("aspect-ratio:0.75");
    expect(html).not.toContain("grid-column:");
    expect(html).not.toContain("grid-row-start:");
    expect(html).not.toContain("data-masonry-item");
  });
});
