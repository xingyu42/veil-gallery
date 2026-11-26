import { describe, expect, it } from "vitest";
import {
  parseTagsUrlParams,
  shouldHandleTagsHistoryLocation,
} from "@/components/TagsCloud";

describe("TagsCloud URL parameter restoration", () => {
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
    expect(shouldHandleTagsHistoryLocation("/galleries")).toBe(false);
    expect(shouldHandleTagsHistoryLocation("/search")).toBe(false);
  });
});
