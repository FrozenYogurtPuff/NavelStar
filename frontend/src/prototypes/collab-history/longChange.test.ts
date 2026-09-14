import { describe, expect, it } from "vitest";
import { diffChars, type DiffPart } from "../../diff";
import { diffLayout, diffShape } from "./diffLayout";
import { changeItem } from "./fixture";
import { changeSummary, foldUnchanged, isLongChange, type DiffPiece } from "./longChange";

/*
 * 长改动的判据（BRIEF「D · 长改动怎么显示」）。界线写的是 BRIEF 里的数（200 字、12 行），不是常量名：
 * 常量改错了，这里就对不上、就红——拿常量名写，改错的常量会带着测试一起挪，照样绿。
 *
 * 卡片上「不是长改动就整张显示、什么都不加」那一半在 `a/round.test.tsx`。
 */

const same = (text: string): DiffPart => ({ text, kind: "same" });
const removed = (text: string): DiffPart => ({ text, kind: "removed" });
const added = (text: string): DiffPart => ({ text, kind: "added" });

/** 这么多个互不相同的字（码点），拿来凑长度。 */
const run = (count: number, from = 0x4e00) =>
  Array.from({ length: count }, (_, index) => String.fromCodePoint(from + index)).join("");

const textOf = (pieces: readonly DiffPiece[]) => pieces.map((piece) => piece.text).join("");

describe("多长算长改动", () => {
  it("改动 201 字，排出来只有 3 行 → 长", () => {
    expect(isLongChange({ changed: 201, lines: 3 })).toBe(true);
  });

  it("改动正好 200 字 → 不长（界线本身不算）", () => {
    expect(isLongChange({ changed: 200, lines: 3 })).toBe(false);
  });

  it("改得少，但排出来 13 行 → 长", () => {
    expect(isLongChange({ changed: 20, lines: 13 })).toBe(true);
  });

  it("排出来正好 12 行 → 不长（界线本身不算）", () => {
    expect(isLongChange({ changed: 20, lines: 12 })).toBe(false);
  });

  it("排出来 11 行 → 不长：没有「只限高」的中间档（CONTROL 2026-09-14）", () => {
    expect(isLongChange({ changed: 20, lines: 11 })).toBe(false);
  });
});

describe("逐字模式只留改动附近", () => {
  it("纯追加、原文很长：原文收起来，只留紧挨着续写的 12 个字", () => {
    const original = run(60);
    const pieces = foldUnchanged([same(original), added("续写的一段")]);
    expect(pieces).toEqual([
      { kind: "folded", text: original.slice(0, 48), chars: 48 },
      { kind: "same", text: original.slice(48) },
      { kind: "added", text: "续写的一段" },
    ]);
  });

  it("结尾那段没改的：只留开头 12 个字", () => {
    const tail = run(60);
    const pieces = foldUnchanged([removed("甲"), added("乙"), same(tail)]);
    expect(pieces.slice(2)).toEqual([
      { kind: "same", text: tail.slice(0, 12) },
      { kind: "folded", text: tail.slice(12), chars: 48 },
    ]);
  });

  it("夹在两处改动中间的：两边各留 12 个字", () => {
    const middle = run(60);
    const pieces = foldUnchanged([removed("甲"), same(middle), added("乙")]);
    expect(pieces).toEqual([
      { kind: "removed", text: "甲" },
      { kind: "same", text: middle.slice(0, 12) },
      { kind: "folded", text: middle.slice(12, 48), chars: 36 },
      { kind: "same", text: middle.slice(48) },
      { kind: "added", text: "乙" },
    ]);
  });

  it("留完上下文还藏得下 20 字才收，19 字不收", () => {
    const fold = foldUnchanged([removed("甲"), same(run(12 + 20 + 12)), added("乙")]);
    expect(fold.some((piece) => piece.kind === "folded")).toBe(true);
    const keep = foldUnchanged([removed("甲"), same(run(12 + 19 + 12)), added("乙")]);
    expect(keep.some((piece) => piece.kind === "folded")).toBe(false);
  });

  it("收起来再拼回去，和原来一字不差（按码点切，不切坏生僻字）", () => {
    const parts = [same(run(40, 0x20000)), removed("甲"), added("乙"), same(run(50, 0x20100))];
    const pieces = foldUnchanged(parts);
    expect(pieces.some((piece) => piece.kind === "folded")).toBe(true);
    expect(textOf(pieces)).toBe(textOf(parts));
  });

  it("一处都没改的 → 原样", () => {
    const parts = [same(run(80))];
    expect(foldUnchanged(parts)).toEqual(parts);
  });
});

describe("长改动的卡顶上那一行", () => {
  it("改动字数 · 原文字数 → 修改后字数", () => {
    expect(changeSummary(run(480), run(610), 523)).toBe("改动 523 字 · 原文 480 字 → 修改后 610 字");
  });

  it("新建的没有原文，只说新增多少", () => {
    expect(changeSummary(null, run(35), 35)).toBe("新增 35 字");
  });
});

describe("fixture 里两张长改动", () => {
  function textParts(itemId: string): DiffPart[] {
    const item = changeItem(itemId);
    if (item === null) throw new Error(`fixture 里没有 ${itemId}`);
    return diffChars(String(item.base.text), String(item.payload.text));
  }

  it("第 4 轮那段 500 多字的重写：光看字数就是长改动，自动对照", () => {
    const item = changeItem("item-long-04-1");
    expect([...String(item?.base.text)].length).toBeGreaterThan(500);
    const parts = textParts("item-long-04-1");
    expect(isLongChange({ changed: diffShape(parts).changed, lines: 0 })).toBe(true);
    expect(diffLayout(parts)).toBe("stacked");
  });

  it("第 12 轮那段大段续写：纯追加、逐字，原文收成「…未改 N 字…」", () => {
    const parts = textParts("item-long-12-1");
    const shape = diffShape(parts);
    expect(shape.removed).toBe(0);
    expect(isLongChange({ changed: shape.changed, lines: 0 })).toBe(true);
    expect(diffLayout(parts)).toBe("inline");
    expect(foldUnchanged(parts)[0]?.kind).toBe("folded");
  });
});
