import { describe, expect, it } from "vitest";
import golden from "../../contracts/paragraph-links-golden.json?raw";
import { paragraphSpanByNumber } from "./manuscript";

/**
 * 回复里的「第N章第a—b段」点一下跳到正文那几段（作者 10-21 转来的使用意见第 7 条）：段号口径前端这一侧。链接跳过去用的就是
 * `paragraphSpanByNumber`（建在 `manuscriptParagraphRanges` 上）。同一份用例后端在 `backend/tests/test_paragraph_links_golden.py` 里拿真的
 * `read_chapter` 跑；哪一边改了分段，另一边没跟上，就红。
 */
type Case = {
  name: string;
  text: string;
  paragraphs: { number: number; start: number; end: number; text: string }[];
  lookups: { from: number; to: number; span: { start: number; end: number } | null }[];
};
const CASES = (JSON.parse(golden) as { cases: Case[] }).cases;

describe.each(CASES)("$name", ({ text, paragraphs, lookups }) => {
  it("第 k 段就是用例里的第 k 段：位置一样，取出来的字一样", () => {
    for (const paragraph of paragraphs) {
      const span = paragraphSpanByNumber(text, paragraph.number, paragraph.number);
      expect(span).toEqual({ start: paragraph.start, end: paragraph.end });
      expect(text.slice(span!.start, span!.end)).toBe(paragraph.text);
    }
  });

  it("链接会问的那几种：起段超出是 null，止段超出截到最后一段，止段比起段小照起段", () => {
    for (const lookup of lookups) expect(paragraphSpanByNumber(text, lookup.from, lookup.to)).toEqual(lookup.span);
  });
});
