import { describe, expect, it } from "vitest";
import {
  extractTitleModelCandidate,
  parseGalleryTitle,
} from "@/lib/gallery-title";

describe("parseGalleryTitle", () => {
  it("parses bilingual Chinese studio + series + model + trailing count", () => {
    expect(parseGalleryTitle("IESS异思趣向 SXJ No.2041 Mei Ko (88P)")).toEqual({
      primaryTitle: "Mei Ko",
      brand: "IESS",
      issue: "SXJ No.2041",
    });

    expect(parseGalleryTitle("YiTuYu艺图语 Vol.8077 小杜同学 (30P)")).toEqual({
      primaryTitle: "小杜同学",
      brand: "YiTuYu",
      issue: "Vol.8077",
    });
  });

  it("parses European studio + Part marker without inventing serials", () => {
    expect(parseGalleryTitle("MetArt Irina B - Apvidus Part01 (53P)")).toEqual({
      primaryTitle: "Irina B - Apvidus",
      brand: "MetArt",
      issue: "Part01",
    });
  });

  it("parses JP prefix and full-width brackets", () => {
    expect(
      parseGalleryTitle("JP Hanayagi Anna 花柳杏奈 - 夢見心地（50P）")
    ).toEqual({
      primaryTitle: "Hanayagi Anna 花柳杏奈 - 夢見心地",
      brand: "JP",
      issue: null,
    });
  });

  it("uses provided seriesNumber when title lacks issue marker and never fabricates one", () => {
    expect(parseGalleryTitle("纯粹光影习作 [42张]", "2026-11")).toEqual({
      primaryTitle: "纯粹光影习作",
      brand: null,
      issue: "2026-11",
    });

    expect(parseGalleryTitle("无刊号自然光人像")).toEqual({
      primaryTitle: "无刊号自然光人像",
      brand: null,
      issue: null,
    });
  });

  it("parses Coser@ prefix and P+V trailing counts", () => {
    expect(parseGalleryTitle("Coser@软合金TiTi - 西海龙王敖闰 (82P - 1V)")).toEqual({
      primaryTitle: "软合金TiTi - 西海龙王敖闰",
      brand: "Coser",
      issue: null,
    });
    expect(parseGalleryTitle("Coser@软合金TiTi - 西海龙王 敖闰 (82P – 1V)")).toEqual({
      primaryTitle: "软合金TiTi - 西海龙王 敖闰",
      brand: "Coser",
      issue: null,
    });
  });
});

describe("extractTitleModelCandidate", () => {
  it("extracts model names from Coser@ handles, brand/issue titles, and dash-delimited work titles", () => {
    expect(
      extractTitleModelCandidate(
        "[XingYan星颜社] Vol.447 Coser@星之迟迟Hoshilily (70P – 1V)",
        "Vol.447"
      )
    ).toBe("星之迟迟Hoshilily");
    expect(
      extractTitleModelCandidate("Coser@软合金TiTi - 西海龙王敖闰 (82P - 1V)")
    ).toBe("软合金TiTi");
    expect(
      extractTitleModelCandidate("YiTuYu艺图语 Vol.8077 小杜同学 (30P)")
    ).toBe("小杜同学");
    expect(
      extractTitleModelCandidate("IESS异思趣向 SXJ No.2041 Mei Ko (88P)")
    ).toBe("Mei Ko");
    expect(
      extractTitleModelCandidate("MetArt Irina B - Apvidus Part01 (53P)")
    ).toBe("Irina B");
    expect(
      extractTitleModelCandidate("JP Hanayagi Anna 花柳杏奈 - 夢見心地（50P）")
    ).toBe("Hanayagi Anna 花柳杏奈");
  });

  it("returns null for generic titles without studio/issue/coser/separator markers or empty titles", () => {
    expect(extractTitleModelCandidate("无刊号自然光人像")).toBeNull();
    expect(extractTitleModelCandidate("   ")).toBeNull();
  });
});
