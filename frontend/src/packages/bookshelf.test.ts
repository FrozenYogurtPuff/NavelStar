import { describe, expect, it } from "vitest";
import {
  bookAccessibleName,
  BOOK_UNREADABLE,
  bookDetailsOf,
  chapterWordLine,
  COVER_TONES,
  coverTone,
  shelfBooks,
  updatedLine,
} from "./bookshelf";

/** 书架上那几样算出来的东西（`bookshelf.ts`）。长相在 `WorkHome.tsx`，由浏览器看。 */

describe("封面颜色", () => {
  it("同一本书调多少次都是同一个颜色——没有随机数", () => {
    for (const name of ["巡夜录.navelstar", "第二部.navelstar", "青绫记"]) {
      const first = coverTone(name);
      for (let round = 0; round < 20; round += 1) expect(coverTone(name)).toEqual(first);
    }
  });

  it("带不带后缀、macOS 那两种字节写法，都是同一本书、同一个颜色", () => {
    expect(coverTone("巡夜录.navelstar")).toEqual(coverTone("巡夜录"));
    const composed = "蓝色的书".normalize("NFC");
    const decomposed = "蓝色的书".normalize("NFD");
    expect(coverTone(decomposed)).toEqual(coverTone(composed));
  });

  it("颜色只从那张沉稳的色表里出", () => {
    for (const name of ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]) {
      expect(COVER_TONES).toContainEqual(coverTone(name));
    }
  });
});

describe("书下面那两行小字", () => {
  const now = new Date(2026, 8, 12, 9, 0, 0);

  it("「N 章 · M 字」", () => {
    expect(chapterWordLine(15, 1234)).toBe("15 章 · 1234 字");
  });

  it("「x 天前改过」按本地日历日数：昨晚十一点改的，今早看是「昨天」", () => {
    expect(updatedLine(new Date(2026, 8, 12, 0, 30).toISOString(), now)).toBe("今天改过");
    expect(updatedLine(new Date(2026, 8, 11, 23, 0).toISOString(), now)).toBe("昨天改过");
    expect(updatedLine(new Date(2026, 8, 9, 12, 0).toISOString(), now)).toBe("3 天前改过");
    expect(updatedLine(new Date(2026, 6, 1, 12, 0).toISOString(), now)).toBe("2 个月前改过");
    expect(updatedLine(new Date(2024, 8, 1, 12, 0).toISOString(), now)).toBe("2 年前改过");
  });

  it("读不到时间、或者时间写坏了：那一行不画；钟对不上时比现在还晚，当成今天", () => {
    expect(updatedLine(null, now)).toBeNull();
    expect(updatedLine("不是时间", now)).toBeNull();
    expect(updatedLine(new Date(2026, 8, 13, 9, 0).toISOString(), now)).toBe("今天改过");
  });
});

describe("名单配概况", () => {
  const now = new Date(2026, 8, 12, 9, 0, 0);

  it("顺序照名单；没有概况的那一本只有名字，书名是空的也退回包名", () => {
    const books = shelfBooks(
      ["甲.navelstar", "乙.navelstar", "丙.navelstar"],
      [
        { name: "丙.navelstar", title: "丙的书名", chapterCount: 2, wordCount: 30, updatedAt: null },
        { name: "甲.navelstar", title: "  ", chapterCount: 1, wordCount: 5, updatedAt: null },
      ],
      now,
    );
    expect(books.map((book) => book.title)).toEqual(["甲", "乙", "丙的书名"]);
    expect(books[1]).toEqual({ name: "乙.navelstar", title: "乙", facts: null, updated: null });
    expect(bookAccessibleName(books[2])).toBe("丙的书名，2 章 · 30 字");
  });

  it("坏掉的那一本（章数、字数、时间都是 null）：照样上书架，下面那一行说「读不出」，不是空白、也不是「0 章」", () => {
    const [broken] = shelfBooks(
      ["坏了.navelstar"],
      bookDetailsOf({
        details: [{ name: "坏了.navelstar", title: "坏了", chapterCount: null, wordCount: null, updatedAt: null }],
      }),
      now,
    );
    expect(broken).toEqual({ name: "坏了.navelstar", title: "坏了", facts: BOOK_UNREADABLE, updated: null });
    expect(bookAccessibleName(broken)).toBe(`坏了，${BOOK_UNREADABLE}`);
  });

  it("概况浅读：读不懂的那一条跳过，不把整个书架拖成读不回来；没有 details 就是一条都没有", () => {
    expect(bookDetailsOf({ packages: [] })).toEqual([]);
    expect(
      bookDetailsOf({
        details: [
          { name: "甲.navelstar", title: "甲", chapterCount: 1, wordCount: 2, updatedAt: "2026-09-10T00:00:00Z" },
          { name: "乙.navelstar", title: "乙", chapterCount: "三", wordCount: 2, updatedAt: null },
          null,
        ],
      }),
    ).toEqual([
      { name: "甲.navelstar", title: "甲", chapterCount: 1, wordCount: 2, updatedAt: "2026-09-10T00:00:00Z" },
    ]);
  });
});
