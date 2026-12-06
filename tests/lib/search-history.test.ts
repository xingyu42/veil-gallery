import { describe, expect, it } from "vitest";
import {
  addHistoryTerm,
  clearSearchHistory,
  deleteSearchHistoryItem,
  MAX_SEARCH_HISTORY,
  readSearchHistory,
  recordSearchHistory,
  removeHistoryTerm,
  SEARCH_HISTORY_STORAGE_KEY,
  type SearchHistoryStorageLike,
  writeSearchHistory,
} from "@/lib/search-history";

function createMemoryStorage(): SearchHistoryStorageLike & {
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

describe("search-history pure LRU operations", () => {
  it("prepends new terms, promotes NFKC case-insensitive duplicates to front, and caps at 16 entries", () => {
    expect(MAX_SEARCH_HISTORY).toBe(16);

    let history: string[] = [];
    for (let i = 1; i <= 18; i += 1) {
      history = addHistoryTerm(history, `term-${i}`);
    }
    expect(history).toHaveLength(16);
    expect(history[0]).toBe("term-18");
    expect(history[15]).toBe("term-3");
    expect(history).not.toContain("term-1");
    expect(history).not.toContain("term-2");

    const promoted = addHistoryTerm(history, "  TERM-5  ");
    expect(promoted).toHaveLength(16);
    expect(promoted[0]).toBe("TERM-5");
    expect(promoted.filter((t) => t.toLowerCase() === "term-5")).toHaveLength(1);
  });

  it("ignores blank strings and removes matching single items cleanly", () => {
    const base = ["星颜社", "Cosplay", "447"];
    expect(addHistoryTerm(base, "   ")).toEqual(base);
    expect(removeHistoryTerm(base, "ｃｏｓｐｌａｙ")).toEqual(["星颜社", "447"]);
    expect(removeHistoryTerm(base, "nonexistent")).toEqual(base);
  });
});

describe("search-history storage persistence & graceful degradation", () => {
  it("records, deletes, and clears terms in storage while sanitizing corrupted payloads", () => {
    const storage = createMemoryStorage();

    expect(recordSearchHistory("星颜社", storage)).toEqual(["星颜社"]);
    expect(recordSearchHistory("秀人网", storage)).toEqual(["秀人网", "星颜社"]);
    expect(recordSearchHistory("星颜社", storage)).toEqual(["星颜社", "秀人网"]);
    expect(readSearchHistory(storage)).toEqual(["星颜社", "秀人网"]);

    expect(deleteSearchHistoryItem("星颜社", storage)).toEqual(["秀人网"]);
    expect(readSearchHistory(storage)).toEqual(["秀人网"]);

    expect(clearSearchHistory(storage)).toEqual([]);
    expect(storage.getItem(SEARCH_HISTORY_STORAGE_KEY)).toBeNull();

    storage.setItem(SEARCH_HISTORY_STORAGE_KEY, "{not valid json");
    expect(readSearchHistory(storage)).toEqual([]);

    storage.setItem(
      SEARCH_HISTORY_STORAGE_KEY,
      JSON.stringify(["  a ", "", 123, null, "A", "b"])
    );
    expect(readSearchHistory(storage)).toEqual(["a", "b"]);
  });

  it("degrades safely during SSR (no window/localStorage) and when storage throws", () => {
    expect(readSearchHistory()).toEqual([]);
    expect(writeSearchHistory(["a"])).toBe(false);
    expect(recordSearchHistory("星颜社")).toEqual(["星颜社"]);
    expect(clearSearchHistory()).toEqual([]);

    const throwingStorage: SearchHistoryStorageLike = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
    };
    expect(readSearchHistory(throwingStorage)).toEqual([]);
    expect(writeSearchHistory(["a"], throwingStorage)).toBe(false);
    expect(recordSearchHistory("星颜社", throwingStorage)).toEqual(["星颜社"]);
    expect(deleteSearchHistoryItem("星颜社", throwingStorage)).toEqual([]);
    expect(clearSearchHistory(throwingStorage)).toEqual([]);
  });
});
