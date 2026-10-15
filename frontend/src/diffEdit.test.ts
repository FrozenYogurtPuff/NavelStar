import { describe, expect, it } from "vitest";
import { diffChars, diffParagraphs, diffText, laidParts } from "./diff";
import { authorRanges, hunksOf, laidWithAuthorEdits, undoHunk } from "./diffEdit";

/**
 * 在 diff 上直接改提议（作者 10-15 第 4 条）的那几样纯算法：一处改动是哪几片、撤销一处只动那一处、作者自己改的地方不套用「交错时先红后绿分开摆」。
 * 屏幕上的手感（悬停气泡、打字）在 `variants/EditableLiveDiff.test.tsx` 和 `e2e/inline-edit-proposal.spec.ts`。
 */

describe("逐处撤销：只动那一处", () => {
  it("逐字的三处（前、中、后各一处）：撤中间那一处，只有它回到书里的字，前后两处原样", () => {
    const before = "春天来了，花开了，鸟叫了。";
    const after = "夏天来了，花谢了，鸟飞了。";
    const { hunks, of } = hunksOf(diffChars(before, after));
    expect(hunks).toHaveLength(3);
    // 每一片改动都认得出是第几处（同一处的删 + 增是同一个号）。
    expect(of.filter((one) => one !== null)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(undoHunk(before, after, hunks[1])).toBe("夏天来了，花开了，鸟飞了。");
    expect(undoHunk(before, after, hunks[0])).toBe("春天来了，花谢了，鸟飞了。");
    expect(undoHunk(before, after, hunks[2])).toBe("夏天来了，花谢了，鸟叫了。");
  });

  it("按段按句排的（中间那一句改碎了、原文 + 改后两块先红后绿）：那两块是一处，撤它只换回那一句，前后两段的改动原样", () => {
    const before = ["他走了。", "这是北衙与南衙心照谁都不宣的界限。", "他点头。"].join("\n");
    const after = ["他来了。", "这是两衙之间谁都不提的那条线。", "他点头，转身走了。"].join("\n");
    const laid = laidParts(diffParagraphs(diffText(before, after)));
    // 夹具得真有先红后绿那一块（不然这一条问不到「两块算一处」）。
    expect(laid.some((part) => part.side === "before")).toBe(true);
    const { hunks, of } = hunksOf(laid);
    expect(hunks).toHaveLength(3);
    const stacked = laid.map((part, at) => (part.side === null ? null : of[at]));
    expect(new Set(stacked.filter((one) => one !== null))).toEqual(new Set([1]));
    expect(undoHunk(before, after, hunks[1])).toBe(["他来了。", "这是北衙与南衙心照谁都不宣的界限。", "他点头，转身走了。"].join("\n"));
  });

  it("撤完拼回去一字不差：每一处撤一遍再全撤，等于书里现在的字", () => {
    const before = "甲乙丙丁戊己庚";
    const after = "甲一丙丁二己三";
    let text = after;
    for (;;) {
      const { hunks } = hunksOf(diffChars(before, text));
      if (hunks.length === 0) break;
      text = undoHunk(before, text, hunks[hunks.length - 1]);
    }
    expect(text).toBe(before);
  });
});

describe("作者自己改的地方原位标红绿，不分开摆", () => {
  /** 书里那一句；AI 改了前一句的一个词，后一句没动。 */
  const before = "伍长应声下去。这是北衙与南衙心照谁都不宣的界限。";
  const ai = "伍长应声退下。这是北衙与南衙心照谁都不宣的界限。";

  it("作者把 AI 没动的那一句改碎：照原来的判据会先红后绿分开摆，作者改的就原位逐字", () => {
    const edited = "伍长应声退下。这是两衙之间谁都不提的那条线。";
    const paragraphs = diffParagraphs(diffText(before, edited));
    // 不认作者改过：那一句先红后绿（这一条要守的就是它不出现）。
    expect(laidParts(paragraphs).some((part) => part.side !== null)).toBe(true);
    const laid = laidWithAuthorEdits(paragraphs, authorRanges(ai, edited));
    expect(laid.every((part) => part.side === null)).toBe(true);
    // 拼回去照旧是那两份字。
    expect(laid.filter((part) => part.kind !== "added").map((part) => part.text).join("")).toBe(before);
    expect(laid.filter((part) => part.kind !== "removed").map((part) => part.text).join("")).toBe(edited);
  });

  it("AI 原来就分开摆的那一句、作者没碰：照旧分开摆；作者只改了别处", () => {
    const aiBroken = "伍长应声下去。这是两衙之间谁都不提的那条线。";
    const edited = "伍长应声下去了。这是两衙之间谁都不提的那条线。";
    const laid = laidWithAuthorEdits(diffParagraphs(diffText(before, edited)), authorRanges(aiBroken, edited));
    expect(laid.filter((part) => part.side !== null).map((part) => [part.side, part.text])).toEqual([
      ["before", "这是北衙与南衙心照谁都不宣的界限。"],
      ["after", "这是两衙之间谁都不提的那条线。"],
    ]);
  });

  it("作者在 AI 分开摆的那一句里动了一个字：那一句改回逐字（不再一边改一边被拆成两块）", () => {
    const aiBroken = "伍长应声下去。这是两衙之间谁都不提的那条线。";
    const edited = "伍长应声下去。这是两衙之间谁都不提的那一条线。";
    const laid = laidWithAuthorEdits(diffParagraphs(diffText(before, edited)), authorRanges(aiBroken, edited));
    expect(laid.every((part) => part.side === null)).toBe(true);
  });

  it("没改过（和 AI 一样）：原样，什么都不动", () => {
    const paragraphs = diffParagraphs(diffText(before, ai));
    expect(authorRanges(ai, ai)).toEqual([]);
    expect(laidWithAuthorEdits(paragraphs, [])).toEqual(laidParts(paragraphs));
  });
});
