import { describe, expect, it } from "vitest";
import { CHARACTER_COUNT_RULE, manuscriptCharacterCount } from "./manuscript";

/**
 * 界面上「N 字」悬停那一句（`CHARACTER_COUNT_RULE`，作者 10-21 转来的使用意见第 10 条：「196 字」是怎么数的）和真数法对得上。
 * 后端那一份（`backend/text_metrics.py` 的 `manuscript_character_count`）的判据在 `backend/tests/test_text_metrics.py`：这里照抄同两句，
 * 前后端一个说法。
 */

const count = (text: string) => manuscriptCharacterCount(text, 0, text.length);

/** ECMAScript `\s` 那一套空白（同 `backend/text_metrics.py` 的 `_JAVASCRIPT_WHITESPACE`）。按码位拼，源码里不放看不见的字。 */
const WHITESPACE = String.fromCharCode(
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
);

describe("「N 字」怎么数：悬停那一句和数法一个说法", () => {
  it("那一句：按字符数，去掉空格和换行，标点也算", () => {
    expect(CHARACTER_COUNT_RULE).toBe("按字符数：去掉空格和换行，标点也算。");
  });

  it("去掉空格和换行：那一整套空白（半角、全角空格、换行、制表……）都不算，同后端判据那一句", () => {
    expect(count(`甲${WHITESPACE}乙丙`)).toBe(3);
    // 不是空白的控制字（U+001C–U+001F）照算：后端判据里专门有这一句（Python 的 `\s` 会把它们也去掉，所以那边照抄了 JS 的一套）。
    expect(count(`甲${String.fromCharCode(0x1c, 0x1d, 0x1e, 0x1f)}乙`)).toBe(6);
  });

  it("标点也算：每个字符一个，中文标点、引号、省略号都数", () => {
    expect(count("「到了。」他说……")).toBe(9);
    expect(count("第30章：AI，好。")).toBe(10);
  });
});
