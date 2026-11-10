import { describe, expect, it } from "vitest";
import { remapBeatRangesAfterTextChange, shiftBeatRangesAcrossEdits, shiftBeatRangesAtEdits, type BeatRangeClaim } from "./manuscript";
import { editEndingAt } from "./textChange";

/**
 * 节拍交界上补的段落归哪个节拍（EXP-BATCH16 单 36 · R14 + EXP-BATCH17「单 36 补」）的纯函数那一层：编辑器按光标认出改在哪儿（`editEndingAt`），
 * 节拍范围照位置挪（`shiftBeatRangesAtEdits`）。真浏览器里打字、回车、粘贴、拼字、⌘Z、采纳正文提议那一路在 `e2e/beat-edge.spec.ts`。
 *
 * 摆法照 exp 的探针（`probe-beat-newline.mjs`）：c1 写成「第一段A。\n第二段A。\n第三段B。」，A（夜试）圈前两段 0–11，B（名册）圈第三段 12–17。
 */

const TEXT = "第一段A。\n第二段A。\n第三段B。";
const BEATS = [
  { id: "a", start: 0, end: 11 },
  { id: "b", start: 12, end: 17 },
];
const RANGES = { a: { start: 0, end: 11 }, b: { start: 12, end: 17 } };

type Step = { text: string; ranges: Record<string, { start: number; end: number } | null>; claims: Record<string, BeatRangeClaim> | null };

/** 在 `at` 打进 `typed`（光标停在新字后面），照编辑器那一路认改动、挪范围；`held` 接着用上一次留下的「没吸之前」那一份（会话那一层就是这么接的）。 */
function type(from: Step, at: number, typed: string): Step {
  const text = from.text.slice(0, at) + typed + from.text.slice(at);
  const edit = editEndingAt(from.text, text, at + typed.length);
  if (edit === null) throw new Error("认不出改在哪儿");
  const { ranges, claims } = shiftBeatRangesAtEdits(text, [edit], BEATS, from.ranges, from.claims);
  return { text, ranges, claims };
}

const start: Step = { text: TEXT, ranges: RANGES, claims: null };
const slice = (step: Step, id: string) => {
  const range = step.ranges[id];
  return range === null || range === undefined ? null : step.text.slice(range.start, range.end);
};

describe("editEndingAt：改完以后光标停在改动末尾，认出改在哪儿", () => {
  it("「第二段A。」末尾回车和「第三段B。」段首回车，改完的字一样，光标分得开", () => {
    const after = "第一段A。\n第二段A。\n\n第三段B。";
    expect(editEndingAt(TEXT, after, 12)).toEqual({ start: 11, end: 11, text: "\n" });
    expect(editEndingAt(TEXT, after, 13)).toEqual({ start: 12, end: 12, text: "\n" });
  });

  it("退格停在删掉的那一处；选着一段打字换掉那一段", () => {
    expect(editEndingAt(TEXT, "第一段A。\n第二段\n第三段B。", 9)).toEqual({ start: 9, end: 11, text: "" });
    expect(editEndingAt(TEXT, "第一段A。\n第二段甲。\n第三段B。", 10)).toEqual({ start: 9, end: 10, text: "甲" });
  });

  it("光标后面那截不是旧版的结尾（光标不在改动末尾）、或者一字没改：认不出，交回 null", () => {
    expect(editEndingAt(TEXT, "第一段A。\n第二段A。\n第三段B。接", 3)).toBeNull();
    expect(editEndingAt(TEXT, TEXT, 5)).toBeNull();
  });
});

describe("shiftBeatRangesAtEdits：节拍交界上的那一句归哪个节拍", () => {
  it("A 最后一段末尾回车、逐字打一句：每一笔都还在 A 里，B 只往后挪（回车出来的那一行空着时也记得是 A 的）", () => {
    let step = type(start, 11, "\n");
    // 空行那一拍：吸好的 A 缩回「第二段A。」末尾，但「没吸之前」那一份把那一行留给了 A。
    expect(slice(step, "a")).toBe("第一段A。\n第二段A。");
    expect(step.claims?.a).toEqual({ start: 0, end: 12 });
    let at = 12;
    for (const char of "接着写A。") {
      step = type(step, at, char);
      at += 1;
    }
    expect(step.text).toBe("第一段A。\n第二段A。\n接着写A。\n第三段B。");
    expect(slice(step, "a")).toBe("第一段A。\n第二段A。\n接着写A。");
    expect(slice(step, "b")).toBe("第三段B。");
  });

  it("空行那一拍不接着用「没吸之前」那一份（`held` 不给）：下一笔两边都不归——这就是 R14 那个洞", () => {
    const enter = type(start, 11, "\n");
    const next = type({ ...enter, claims: null }, 12, "接");
    expect(slice(next, "a")).toBe("第一段A。\n第二段A。");
    expect(slice(next, "b")).toBe("第三段B。");
  });

  it("A 最后一段末尾一次贴两段：两段都在 A 里，B 范围没变大", () => {
    const step = type(start, 11, "\n贴一。\n贴二。");
    expect(slice(step, "a")).toBe("第一段A。\n第二段A。\n贴一。\n贴二。");
    expect(slice(step, "b")).toBe("第三段B。");
  });

  it("B 第一段段首回车、回上一行打一句：这一句在 B 里（同拆段：两半都还在原来那一节），A 不变", () => {
    let step = type(start, 12, "\n");
    expect(step.claims?.b).toEqual({ start: 12, end: 18 });
    step = type(step, 12, "补");
    step = type(step, 13, "一句。");
    expect(step.text).toBe("第一段A。\n第二段A。\n补一句。\n第三段B。");
    expect(slice(step, "b")).toBe("补一句。\n第三段B。");
    expect(slice(step, "a")).toBe("第一段A。\n第二段A。");
  });

  it("A 一段中间回车拆段：两半都还在 A", () => {
    const step = type(start, 3, "\n");
    expect(slice(step, "a")).toBe("第一段\nA。\n第二段A。");
    expect(slice(step, "b")).toBe("第三段B。");
  });

  it("本来就夹在两个节拍中间的老段落：这次没碰到它，照旧不归", () => {
    const text = "第一段A。\n夹着的。\n第三段B。";
    const beats = [
      { id: "a", start: 0, end: 5 },
      { id: "b", start: 11, end: 16 },
    ];
    const ranges = { a: { start: 0, end: 5 }, b: { start: 11, end: 16 } };
    const next = text.slice(0, 2) + "改" + text.slice(2);
    const { ranges: moved } = shiftBeatRangesAtEdits(next, [{ start: 2, end: 2, text: "改" }], beats, ranges);
    expect(moved).toEqual({ a: { start: 0, end: 6 }, b: { start: 12, end: 17 } });
  });

  it("「全部替换」那一个（`shiftBeatRangesAcrossEdits`）起点上的插入照旧挪到插入之后——这一单没碰它", () => {
    const next = TEXT.slice(0, 12) + "\n" + TEXT.slice(12);
    const moved = shiftBeatRangesAcrossEdits(next, [{ start: 12, end: 12, text: "\n" }], BEATS, RANGES);
    expect(moved.b).toEqual({ start: 13, end: 18 });
  });
});

describe("⌘Z（撤销是整份正文快照回滚，不带位置）：两个节拍回到原来的范围", () => {
  it("A 末尾回车接着打的那一句撤掉 → A 0–11、B 12–17", () => {
    let step = type(start, 11, "\n");
    step = type(step, 12, "接着写A。");
    const undone = remapBeatRangesAfterTextChange(step.text, TEXT, BEATS, step.ranges);
    expect(undone).toEqual(RANGES);
  });

  it("A 末尾贴的两段撤掉 → 回到原来的范围", () => {
    const step = type(start, 11, "\n贴一。\n贴二。");
    expect(remapBeatRangesAfterTextChange(step.text, TEXT, BEATS, step.ranges)).toEqual(RANGES);
  });
});

describe("采纳 / 撤回 AI 的正文提议（EXP-BATCH17「单 36 补」）：照提议知道的位置挪", () => {
  it("插在第 2 段后面（落点是第 2 段末尾、换行补在前面）：新的一段在 A 里，B 范围没变大", () => {
    const inserted = "\nAI 补的一段。";
    const next = TEXT.slice(0, 11) + inserted + TEXT.slice(11);
    const { ranges } = shiftBeatRangesAtEdits(next, [{ start: 11, end: 11, text: inserted }], BEATS, RANGES);
    expect(next.slice(ranges.a!.start, ranges.a!.end)).toBe("第一段A。\n第二段A。\nAI 补的一段。");
    expect(next.slice(ranges.b!.start, ranges.b!.end)).toBe("第三段B。");
    // ~~只交改完的整章、走掐头去尾比~~：新的一段归了 B（exp 复现）。
    const old = remapBeatRangesAfterTextChange(TEXT, next, BEATS, RANGES);
    expect(next.slice(old.b!.start, old.b!.end)).toBe("AI 补的一段。\n第三段B。");
  });

  it("撤回那一条（采纳时写进去的那一截换回空的）：回到原来的范围", () => {
    const inserted = "\nAI 补的一段。";
    const adopted = TEXT.slice(0, 11) + inserted + TEXT.slice(11);
    const { ranges } = shiftBeatRangesAtEdits(adopted, [{ start: 11, end: 11, text: inserted }], BEATS, RANGES);
    const back = shiftBeatRangesAtEdits(TEXT, [{ start: 11, end: 11 + inserted.length, text: "" }], BEATS, ranges);
    expect(back.ranges).toEqual(RANGES);
  });

  it("换掉 B 中间那一段（replace_range）：换进来的仍在 B 里", () => {
    const text = "第一段A。\n第二段A。\n第三段B。\n第四段B。\n第五段B。";
    const beats = [
      { id: "a", start: 0, end: 11 },
      { id: "b", start: 12, end: 29 },
    ];
    const ranges = { a: { start: 0, end: 11 }, b: { start: 12, end: 29 } };
    const replaced = "换进来的一段。";
    const next = text.slice(0, 18) + replaced + text.slice(23);
    const moved = shiftBeatRangesAtEdits(next, [{ start: 18, end: 23, text: replaced }], beats, ranges).ranges;
    expect(next.slice(moved.b!.start, moved.b!.end)).toBe("第三段B。\n换进来的一段。\n第五段B。");
    expect(moved.a).toEqual({ start: 0, end: 11 });
  });
});
