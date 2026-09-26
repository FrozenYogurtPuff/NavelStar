import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { scrubIndexAt, scrubSegments, sectionOf, type LiveSection } from "./liveScrubber";

/**
 * live 胶囊拖动条的两件纯算的事（作者 09-26：「可以拖拽滚动条快速切换条目，到每个章节的部分要有一定吸附和阻尼感但是不宜过高」）。
 *
 * 吸附 / 阻尼那几条的数都按「一格多宽」写：27 条摆在 324px 的条上一格 12px（按比例那一档），3 条摆在 180px 上一格 60px（顶到像素
 * 上限那一档）。
 */

const chapter = (id: string): LiveSection => ({ key: `chapter:${id}`, label: id });

describe("sectionOf：一条归哪一段", () => {
  /*
    ~~「正文、节拍、章纲落在同一章，是同一段；卷纲按卷」~~——作者 2026-09-26：「现在大纲修改在滚动条中没有被正确聚类为大纲，而是分开
    的，并且显示的是章节名字」。章纲 / 卷纲 / 卷那几类都落在故事计划·大纲那一格，一律是「大纲」那一段。
  */
  it("正文、节拍落在同一章，是同一段；落在大纲那一格的（章纲、卷纲、卷、总览）都是「大纲」；别的按那一栏", () => {
    const text = sectionOf({ page: "write", chapterId: "c3", beatId: null }, work);
    const beat = sectionOf({ page: "write", chapterId: "c3", beatId: "b5" }, work);
    expect(text).toEqual({ key: "chapter:c3", label: "第3章 青绫纸" });
    expect(beat).toEqual(text);
    const outline = { key: "plan:volumes", label: "大纲" };
    expect(sectionOf({ page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c3" } }, work)).toEqual(outline);
    expect(sectionOf({ page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c1" } }, work)).toEqual(outline);
    expect(sectionOf({ page: "plan", planPane: "volumes", outline: { scope: "volume", id: "v1" } }, work)).toEqual(outline);
    expect(sectionOf({ page: "plan", planPane: "volumes", outline: null }, work)).toEqual(outline);
    expect(sectionOf({ page: "plan", planPane: "tree", lineId: null, nodeId: null }, work).label).toBe("故事线");
    expect(sectionOf({ page: "world", worldPane: "material", materialId: null }, work).label).toBe("参考资料");
  });
});

describe("scrubSegments：挨着的同一章并成一段", () => {
  it("按队列原来的次序分段，不重排：同一章隔开出现就是两段", () => {
    const a = chapter("a");
    const b = chapter("b");
    expect(scrubSegments([a, a, b, b, b, a])).toEqual([
      { start: 0, end: 2, section: a },
      { start: 2, end: 5, section: b },
      { start: 5, end: 6, section: a },
    ]);
  });

  it("连着 3 条不同章的章纲修改 + 1 条卷纲修改：一段「大纲」", () => {
    const places = [
      { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c1" } },
      { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c2" } },
      { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c3" } },
      { page: "plan", planPane: "volumes", outline: { scope: "volume", id: "v1" } },
    ] as const;
    const segments = scrubSegments(places.map((place) => sectionOf(place, work)));
    expect(segments.map((one) => [one.start, one.end, one.section?.label])).toEqual([[0, 4, "大纲"]]);
  });

  it("章纲修改夹在两条正文修改中间：三段，章名 / 大纲 / 章名", () => {
    const text = { page: "write", chapterId: "c3", beatId: null } as const;
    const places = [text, { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c3" } } as const, text];
    const segments = scrubSegments(places.map((place) => sectionOf(place, work)));
    expect(segments.map((one) => one.section?.label)).toEqual(["第3章 青绫纸", "大纲", "第3章 青绫纸"]);
  });

  it("认不出落点的那几条跟着前一条；打头就认不出的跟着后面第一条认得出的", () => {
    const a = chapter("a");
    const b = chapter("b");
    expect(scrubSegments([null, a, b, null, b])).toEqual([
      { start: 0, end: 2, section: a },
      { start: 2, end: 5, section: b },
    ]);
  });
});

/** 第 `p` 条（可以带小数，第 i 格的正中是 i）在条上的横向位置。 */
const xOf = (p: number, cell: number) => (p + 0.5) * cell;

describe("scrubIndexAt：拖到哪一处落在第几条", () => {
  const total = 27;
  const cell = 12;
  const width = total * cell;
  // 三章：0–8、9–17、18–26。
  const starts = [0, 9, 18];
  const at = (p: number, from = -1) => scrubIndexAt({ x: xOf(p, cell), width, total, starts, from });

  it("不在章首附近：落在手指下面那一格", () => {
    expect(at(4)).toBe(4);
    expect(at(4.4)).toBe(4);
    expect(at(4.6)).toBe(5);
    expect(at(13)).toBe(13);
    // 拖出条的两头：钉在头尾。
    expect(scrubIndexAt({ x: -40, width, total, starts, from: -1 })).toBe(0);
    expect(scrubIndexAt({ x: width + 40, width, total, starts, from: -1 })).toBe(26);
  });

  it("吸附：章首那一格两边各宽出一截，快到章首时（差 0.25 格 = 3px）就落在章首", () => {
    // 从前一章拖过来：第 8 条那一格里、离第 9 格的边还差 0.25 格。
    expect(at(8.5 - 0.25)).toBe(9);
    // 刚拖过章首一点点（越过第 9 格右边 0.25 格）：还是章首。
    expect(at(9.5 + 0.25)).toBe(9);
  });

  it("吸附不宜过高：离章首那一格的边 0.35 格（4.2px）就不吸了", () => {
    expect(at(8.5 - 0.35)).toBe(8);
    expect(at(9.5 + 0.35)).toBe(10);
  });

  it("阻尼：停在章首时要离开得多拖一点——0.45 格还拽着，0.6 格就走", () => {
    expect(at(9.5 + 0.45, 9)).toBe(9);
    expect(at(9.5 + 0.45, 10)).toBe(10);
    expect(at(9.5 + 0.6, 9)).toBe(10);
    expect(at(8.5 - 0.45, 9)).toBe(9);
    expect(at(8.5 - 0.6, 9)).toBe(8);
  });

  it("快速拖过去不卡手：只看手指在哪，一下从头拖到尾就是尾，从尾拖回章首后面一格就是那一格", () => {
    expect(at(26, 0)).toBe(26);
    expect(at(10, 26)).toBe(10);
    expect(at(19, 0)).toBe(19);
  });

  it("格子宽时吸附、阻尼都顶到像素上限：一格 60px 时离边 5px 吸、8px 不吸；停在章首时离边 8px 还拽着、11px 就走", () => {
    const wide = 60;
    const three = (px: number, from = -1) =>
      scrubIndexAt({ x: px, width: 3 * wide, total: 3, starts: [0, 2], from });
    // 第 2 条是第二章的章首，它那一格是 [120, 180)。
    expect(three(120 - 5)).toBe(2);
    expect(three(120 - 8)).toBe(1);
    expect(three(120 - 8, 2)).toBe(2);
    expect(three(120 - 11, 2)).toBe(1);
  });

  it("两章的章首挨着（前一章只有一条）：叠住的那一截归陷得更深的那一个", () => {
    const snug = (p: number, from = -1) =>
      scrubIndexAt({ x: xOf(p, cell), width, total, starts: [0, 9, 10], from });
    // 两边宽出一样多，抵掉了：分界还在两格中间。
    expect(snug(9.4)).toBe(9);
    expect(snug(9.6)).toBe(10);
    // 停在第 9 条（章首）时它多拽着一点。
    expect(snug(9.55)).toBe(10);
    expect(snug(9.55, 9)).toBe(9);
  });

  it("只有一条、或者条还没量到宽：都是第 0 条", () => {
    expect(scrubIndexAt({ x: 50, width: 100, total: 1, starts: [0], from: 0 })).toBe(0);
    expect(scrubIndexAt({ x: 50, width: 0, total: 5, starts: [0], from: 0 })).toBe(0);
  });
});
