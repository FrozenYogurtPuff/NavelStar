import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { assess, textPlacement, type ChangeVerdict, type WorkText } from "./changeList";

/**
 * AI 改稿不盖作者后来写的字——前端那一半的判定（EXP-BATCH2 单 2 · H1，单子 order-fe-h1-no-overwrite 第 1 条；合同 `contracts/no-overwrite.json` 的
 * `paragraphTexts`）。全是真 `assess` / `textPlacement`。
 *
 * ~~段号那一路只拿 `head`（第 N 段开头十二个字）认~~：作者在提议之后改了第 N+1 段、或者在 N–M 中间加了一段，`head` 照样对得上，判 `ready`，采纳就把他
 * 后来写的字换掉（插段那一种原来的第 3 段还会留在 AI 改写的后面，同一段字出现两次；exp 11-03 用真 `assess` 复现）。现在记着那几段原文
 * （`paragraph_texts`）的逐段比，对不上是「原文已变」、照旧给「覆盖应用」，卡上那一句说哪几段变了、按下去换掉哪几段。
 */

const P = ["第一段的字。", "第二段的字。", "第三段的字。", "第四段的字。", "第五段的字。"];
const CHAPTER = P.join("\n");
const REWRITE = "改写过的第二三段。";
/** 作者在提议之后往第 3 段里添的一句、在第 2、3 段之间加的一段、改第 5 段。 */
const P3_EDITED = "第三段的字，作者后来添的一句。";
const INSERTED = "作者后来加的一段。";
const P5_EDITED = "第五段的字，作者后来改的。";

function work(text: string): WorkText {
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

/** 「替换 / 删除第 2–3 段」那一条；`texts` 是记下的那几段原文（`null` = 这一格出现之前的老条目）。 */
function item(of: "replace" | "delete", texts: readonly unknown[] | null = [P[1], P[2]]): ChangeItemView {
  const span = of === "replace" ? { replace_from: 2, replace_to: 3 } : { delete_from: 2, delete_to: 3 };
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", ...span, head: P[1], ...(texts === null ? {} : { paragraph_texts: texts }) },
    payload: { text: of === "replace" ? REWRITE : "" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: CHAPTER },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/** 按下去（「应用」或「覆盖应用」）之后那一章；判定不给 `apply` 是 `null`。 */
function landed(verdict: ChangeVerdict): string | null {
  const apply = verdict.outcome === "ready" || verdict.outcome === "drifted" ? verdict.apply : null;
  return apply !== null && apply.to === "chapter" ? apply.text : null;
}

const note = (verdict: ChangeVerdict) => (verdict.outcome === "drifted" ? verdict.note : undefined);

describe("替换第 2–3 段（记着原文）", () => {
  it("作者在提议之后改了第 3 段：原文已变，照旧给「覆盖应用」；卡上那一句点出第 3 段；按下去换掉现在的第 2–3 段（卡上说改过的字也会一起换掉）", () => {
    const verdict = assess(item("replace"), work([P[0], P[1], P3_EDITED, P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("drifted");
    // 落点在卡上那一句前面断：落点错了要红在落点这一句（卡上那一句的段号也跟着落点走，放前面会先红、把这一句挡住）。
    expect(landed(verdict)).toBe([P[0], REWRITE, P[3], P[4]].join("\n"));
    expect(note(verdict)).toBe("第 3 段在提议之后改过。按「覆盖应用」会换掉现在的第 2–3 段，改过的字也会一起换掉。");
  });

  it("作者在第 2、3 段之间加了一段：原文已变，照旧给「覆盖应用」；卡上点出多了一段；按下去换掉现在的第 2–4 段，原来的第 3 段不会留在改写后面", () => {
    const verdict = assess(item("replace"), work([P[0], P[1], INSERTED, P[2], P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("drifted");
    const after = landed(verdict);
    // exp 复现的那一种：原来的第 3 段留在 AI 改写的后面、同一段字出现两次。
    expect(after).not.toContain(P[2]);
    expect(after).toBe([P[0], REWRITE, P[3], P[4]].join("\n"));
    expect(note(verdict)).toBe("第 2、3 段之间多了一段。按「覆盖应用」会换掉现在的第 2–4 段，多出来的那一段也会一起换掉。");
  });

  it("只改了第 5 段（不在第 2–3 段里）：照旧 ready、「应用」", () => {
    const verdict = assess(item("replace"), work([P[0], P[1], P[2], P[3], P5_EDITED].join("\n")));
    expect(verdict.outcome).toBe("ready");
    expect(landed(verdict)).toBe([P[0], REWRITE, P[3], P5_EDITED].join("\n"));
  });

  it("原文一个字没动、前面多了一段（挪了位置）：原文已变，卡上说现在在第 3–4 段；按下去换的就是那两段", () => {
    const verdict = assess(item("replace"), work([P[0], INSERTED, P[1], P[2], P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("drifted");
    expect(landed(verdict)).toBe([P[0], INSERTED, REWRITE, P[3], P[4]].join("\n"));
    expect(note(verdict)).toBe("这几段没改过，现在在第 3–4 段。按「覆盖应用」会换掉现在的第 3–4 段。");
  });

  it("没有 paragraph_texts 的老条目：照旧只认 head——第 3 段改过照样 ready（这一格出现之前记下的，不许崩）", () => {
    const verdict = assess(item("replace", null), work([P[0], P[1], P3_EDITED, P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("ready");
    expect(note(verdict)).toBeUndefined();
  });

  it("paragraph_texts 形状不对（段数对不上、不是字符串）：当没有，照旧只认 head", () => {
    expect(assess(item("replace", [P[1]]), work(CHAPTER)).outcome).toBe("ready");
    expect(assess(item("replace", [P[1], 3]), work([P[0], P[1], P3_EDITED, P[3], P[4]].join("\n"))).outcome).toBe("ready");
  });

  it("live 影子画的就是「覆盖应用」落的那几段（同一份落点）", () => {
    const now = [P[0], P[1], INSERTED, P[2], P[3], P[4]].join("\n");
    const placement = textPlacement(item("replace"), work(now));
    expect(placement).not.toBeNull();
    if (placement === null || placement.at !== "found") throw new Error("落点没找到");
    expect(now.slice(placement.start, placement.end)).toBe([P[1], INSERTED, P[2]].join("\n"));
    expect(placement.text).toBe(REWRITE);
  });
});

describe("删除第 2–3 段（记着原文）", () => {
  it("作者在提议之后改了第 3 段：原文已变，照旧给「覆盖应用」；按下去删掉现在的第 2–3 段", () => {
    const verdict = assess(item("delete"), work([P[0], P[1], P3_EDITED, P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("drifted");
    expect(landed(verdict)).toBe([P[0], P[3], P[4]].join("\n"));
    expect(note(verdict)).toBe("第 3 段在提议之后改过。按「覆盖应用」会删掉现在的第 2–3 段，改过的字也会一起删掉。");
  });

  it("作者在第 2、3 段之间加了一段：原文已变；按下去删掉现在的第 2–4 段（卡上点出多出来的那一段也会一起删掉）", () => {
    const verdict = assess(item("delete"), work([P[0], P[1], INSERTED, P[2], P[3], P[4]].join("\n")));
    expect(verdict.outcome).toBe("drifted");
    expect(landed(verdict)).toBe([P[0], P[3], P[4]].join("\n"));
    expect(note(verdict)).toBe("第 2、3 段之间多了一段。按「覆盖应用」会删掉现在的第 2–4 段，多出来的那一段也会一起删掉。");
  });

  it("只改了第 5 段：照旧 ready", () => {
    const verdict = assess(item("delete"), work([P[0], P[1], P[2], P[3], P5_EDITED].join("\n")));
    expect(verdict.outcome).toBe("ready");
    expect(landed(verdict)).toBe([P[0], P[3], P5_EDITED].join("\n"));
  });
});
