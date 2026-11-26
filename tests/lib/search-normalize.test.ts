import { describe, expect, it } from "vitest";
import {
  dedupeTags,
  normalizeSearchQuery,
  normalizeSearchText,
  normalizeSearchTitle,
  toSimplifiedChinese,
} from "@/lib/search-normalize";

describe("search-normalize", () => {
  it("normalizes bidirectional Latin-digit and CJK boundaries and folds Traditional Chinese to Simplified", () => {
    expect(normalizeSearchText("Vol.447")).toBe("vol 447");
    expect(normalizeSearchText("Vol447")).toBe("vol 447");
    expect(normalizeSearchQuery("Vol447")).toBe(normalizeSearchQuery("Vol.447"));
    expect(normalizeSearchText("No12345abc")).toBe("no 12345 abc");
    expect(normalizeSearchTitle("[XiuRen] No.10012 测试 (70P - 1V)")).toBe(
      "xiuren no 10012 测试"
    );
    expect(dedupeTags(["Cosplay", " cosplay ", "Ｃｏｓｐｌａｙ"])).toEqual([
      "Cosplay",
    ]);

    // Traditional -> Simplified Chinese normalization (t2s)
    expect(toSimplifiedChinese("蔚藍檔案 絲襪 夢幻黑絲秘書 李麗莎")).toBe(
      "蔚蓝档案 丝袜 梦幻黑丝秘书 李丽莎"
    );
    expect(normalizeSearchQuery("蔚藍檔案")).toBe(normalizeSearchQuery("蔚蓝档案"));
    expect(normalizeSearchQuery("絲襪")).toBe(normalizeSearchQuery("丝袜"));
    expect(normalizeSearchTitle("MyGirl美媛馆 Vol.510 夢幻黑絲秘書 (45P)")).toBe(
      "mygirl 美媛馆 vol 510 梦幻黑丝秘书"
    );
    expect(normalizeSearchQuery("李麗莎")).toBe("李丽莎");
  });
});
