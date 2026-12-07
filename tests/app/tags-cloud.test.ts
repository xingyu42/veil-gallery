import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(async () => {
  const reactMod = await import("react");
  (globalThis as Record<string, unknown>).React = reactMod;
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

import TagsCloud, {
  parseTagsUrlParams,
  shouldHandleTagsHistoryLocation,
} from "@/components/TagsCloud";

describe("TagsCloud URL parameter restoration and uniform pill layout", () => {
  it("renders merged mobile sticky back+search bar, centered desktop search, underline sort tabs, and uniform #tag pills without variable word-cloud font sizes", () => {
    const html = renderToStaticMarkup(
      createElement(TagsCloud, {
        initialQuery: "",
        initialSort: "popular",
        initialPage: 1,
        initialData: {
          items: [
            {
              id: 1,
              name: "YiTuYu艺图语",
              normalized_name: "yituyu艺图语",
              gallery_count: 7758,
            },
            {
              id: 2,
              name: "Ri Nai Jiao",
              normalized_name: "ri nai jiao",
              gallery_count: 372,
            },
          ],
          total: 159278,
          limit: 120,
          offset: 0,
          has_next: true,
          has_prev: false,
          next_offset: 120,
          sort: "popular",
          q: "",
        },
        initialError: null,
      })
    );

    expect(html).toContain("sticky top-0 z-40");
    expect(html).toContain("md:mx-auto md:mb-4 md:max-w-xl");
    expect(html).not.toContain("返回");
    expect(html).toContain('role="tablist"');
    expect(html).toContain("图集最多");
    expect(html).toContain("名称排序");
    expect(html).toContain("共 159,278 个标签");
    expect(html).toContain("YiTuYu艺图语");
    expect(html).toContain("7,758");
    expect(html).toContain("rounded-full bg-surface");
    expect(html).not.toContain("font-size:");
    expect(html).not.toContain("按图集数排序");
  });
  it("parses q, sort, and page from window query strings after back navigation", () => {
    expect(parseTagsUrlParams("?page=2&q=%E4%B8%9D%E8%A2%9C&sort=name")).toEqual({
      q: "丝袜",
      sort: "name",
      page: 2,
    });
    expect(parseTagsUrlParams("?page=3")).toEqual({
      q: "",
      sort: "popular",
      page: 3,
    });
    expect(parseTagsUrlParams("?page=0&sort=unknown")).toEqual({
      q: "",
      sort: "popular",
      page: 1,
    });
    expect(parseTagsUrlParams("")).toEqual({
      q: "",
      sort: "popular",
      page: 1,
    });
  });

  it("ignores history state synchronization when pathname is not /tags", () => {
    expect(shouldHandleTagsHistoryLocation("/tags")).toBe(true);
    expect(shouldHandleTagsHistoryLocation("/popular")).toBe(false);
    expect(shouldHandleTagsHistoryLocation("/search")).toBe(false);
  });
});
