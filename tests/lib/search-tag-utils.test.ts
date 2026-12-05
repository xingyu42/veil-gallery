import { describe, expect, it } from "vitest";
import { cleanDisplayTags, dedupeTags } from "@/lib/search-tag-utils";

describe("cleanDisplayTags", () => {
  it("returns an empty array for null, undefined, or empty tag lists", () => {
    expect(cleanDisplayTags(null, "Some Title")).toEqual([]);
    expect(cleanDisplayTags(undefined, "Some Title")).toEqual([]);
    expect(cleanDisplayTags([], "Some Title")).toEqual([]);
  });

  it("deduplicates whitespace, case, and NFKC fullwidth variants", () => {
    expect(
      dedupeTags(["丝袜", " 丝袜 ", "Cosplay", "ｃｏｓｐｌａｙ", "   "])
    ).toEqual(["丝袜", "Cosplay"]);
  });

  it("drops tags repeating the raw or count-stripped gallery title while keeping real tags", () => {
    const title = "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)";
    expect(
      cleanDisplayTags(
        [
          title,
          "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily",
          "ＸｉｎｇＹａｎ星颜社 Vol.447 Coser@星之迟迟Hoshilily (70P)",
          "丝袜",
          " 丝袜 ",
          "Cosplay",
          "   ",
        ],
        title
      )
    ).toEqual(["丝袜", "Cosplay"]);

    expect(
      cleanDisplayTags(
        ["IESS异思趣向 SXJ No.2041 Mei Ko", "IESS异思趣向", "美腿"],
        "IESS异思趣向 SXJ No.2041 Mei Ko [88P]"
      )
    ).toEqual(["IESS异思趣向", "美腿"]);
  });
});
