import { describe, expect, it } from "vitest";
import golden from "../../contracts/paragraph-overlay-golden.json?raw";
import type { ChangeItemView } from "./api/writes";
import { assess, type WorkText } from "./changeList";

/**
 * 说段号的正文提议（插在第几段后 / 换掉、删掉第几到第几段）照先后采纳，前端这一侧（单子 order-be-chained-paragraph-ui 第 2 条）。每条用例的
 * 几条待定提议照先后交给采纳那一条路的判定（`assess`）：判 `ready` 就把 `apply.text`（采纳时写进这一章的那一份）当成下一条的正文，别的下场
 * 不动正文。出来的正文、每一条的下场要和合同里的 `expected` 逐字一样。同一份用例后端在 `backend/tests/test_merged_paragraphs.py` 里拿
 * `_merged_work`（AI 读正文时叠待定提议的那一份）跑；哪一边改了落点，另一边没跟上，就红。
 */
type Case = {
  id: string;
  why: string;
  text: string;
  items: { kind: string; target: Record<string, unknown>; text: string }[];
  expected: { text: string; outcomes: string[] };
};
const CONTRACT = JSON.parse(golden) as { why: string; cases: Case[] };

/** 判定只问 `chapters` 那一格；别的格子缺省回 `undefined`（= 查不到），同 `changeList.test.ts` 的 `work()`。 */
function workOf(text: string): WorkText {
  return {
    chapters: { c1: text },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

function itemOf(entry: Case["items"][number], position: number, text: string): ChangeItemView {
  return {
    id: `i${position}`,
    versionRootId: `i${position}`,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: entry.kind,
    target: { chapter_id: "c1", anchor: "", ...entry.target },
    payload: { text: entry.text },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text },
    variantGroup: `g${position}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

describe("段号提议照先后采纳 · 对拍合同", () => {
  it("still carries every case the two sides agreed on", () => {
    // 用例表被删空，下面那组 it.each 会一起消失；「一条都没跑」和「全过」长得一样。
    const ids = CONTRACT.cases.map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(43);
    // 删段连着一处接缝（DELBLANK）：三种章 × 删第一段 / 中间 / 最后一段，加删到最后、混着的章、章尾有换行、链式先删再插。
    const seams = ["spaced", "double", "plain"].flatMap((shape) => ["first", "middle", "last"].map((where) => `seam/${shape}/delete-${where}`));
    for (const id of [
      "insert/middle",
      "insert/start",
      "delete/middle",
      "delete/last",
      "blank-lines/delete",
      "head/astral",
      "head/mismatch",
      "chain/insert-after-the-first-block",
      ...seams,
      "seam/spaced/delete-to-the-end",
      "seam/mixed/delete-middle",
      "seam/trailing-newline/delete-last",
      "seam/chain/delete-then-insert-there",
    ]) {
      expect(ids).toContain(id);
    }
  });

  it.each(CONTRACT.cases)("$id", (entry) => {
    let text = entry.text;
    const outcomes: string[] = [];
    entry.items.forEach((one, position) => {
      const verdict = assess(itemOf(one, position, text), workOf(text));
      outcomes.push(verdict.outcome);
      if (verdict.outcome === "ready" && verdict.apply.to === "chapter") text = verdict.apply.text;
    });
    expect(outcomes).toEqual(entry.expected.outcomes);
    expect(text).toBe(entry.expected.text);
  });
});
