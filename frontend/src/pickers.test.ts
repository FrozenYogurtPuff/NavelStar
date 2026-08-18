import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  chapterPickerRows,
  pointFromRowId,
  rowIdFromPoint,
  timePickerRows,
} from "./pickers";
import { narrativeIndex } from "./model";
import type { Work } from "./types";

const scoped = (parts: Partial<Work>): Work => ({ ...work, ...parts });
const row = (rows: ReturnType<typeof chapterPickerRows>, label: string) =>
  rows.find((item) => item.label.includes(label))!;

describe("chapterPickerRows", () => {
  it("nests 卷 → 章 → 节拍", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "卷一").depth).toBe(0);
    expect(row(rows, "第三章").depth).toBe(1);
    expect(row(rows, "未拆的信").depth).toBe(2);
  });

  it("groups by volume but refuses to let one be picked", () => {
    // 卷不是一个叙述位置。
    expect(row(chapterPickerRows(work), "卷一").selectable).toBe(false);
  });

  it("lets both a chapter and a beat be picked", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "第三章").selectable).toBe(true);
    expect(row(rows, "未拆的信").selectable).toBe(true);
  });

  it("follows the same order the rest of the app compares positions in", () => {
    const chapters = chapterPickerRows(work)
      .filter((item) => item.hint === "整章")
      .map((item) => narrativeIndex(work, { chapterId: item.id, beatId: null }));
    expect(chapters).toEqual([...chapters].sort((a, b) => a - b));
  });

  it("says how a chapter row differs from a beat row", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "第三章").hint).toBe("整章");
    expect(row(rows, "未拆的信").hint).toMatch(/字$/);
  });

  it("only offers a disclosure on a chapter that has beats", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "第三章").expandable).toBe(true);
    expect(row(rows, "第五章").expandable).toBe(false);
  });

  it("keeps a chapter outside any volume reachable", () => {
    const orphaned = scoped({
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c8" ? { ...chapter, volumeId: null } : chapter,
      ),
    });
    const found = row(chapterPickerRows(orphaned), "第八章");
    expect(found.depth).toBe(0);
    expect(found.selectable).toBe(true);
  });

  it("round-trips a row id through a narrative point", () => {
    expect(pointFromRowId("c3")).toEqual({ chapterId: "c3", beatId: null });
    expect(pointFromRowId("c3:b5")).toEqual({ chapterId: "c3", beatId: "b5" });
    expect(rowIdFromPoint({ chapterId: "c3", beatId: null })).toBe("c3");
    expect(rowIdFromPoint({ chapterId: "c3", beatId: "b5" })).toBe("c3:b5");
  });
});

describe("timePickerRows", () => {
  it("keeps the timeline's own nesting", () => {
    const rows = timePickerRows(work);
    expect(row(rows, "卷一 · 青绫").depth).toBe(0);
    expect(row(rows, "青绫案发").depth).toBe(1);
    expect(row(rows, "青绫抵司").depth).toBe(2);
  });

  it("groups by folder but refuses to let one be picked", () => {
    // 文件夹是一段时间，不是一个时刻——与应用其余部分同一条不变式。
    expect(row(timePickerRows(work), "青绫案发").selectable).toBe(false);
    expect(row(timePickerRows(work), "青绫抵司").selectable).toBe(true);
  });

  it("counts the moments a folder holds, including nested ones", () => {
    expect(row(timePickerRows(work), "卷一 · 青绫").hint).toBe("5 时刻");
    expect(row(timePickerRows(work), "青绫案发").hint).toBe("3 时刻");
  });

  it("shows a moment's references so an unused one is obvious", () => {
    expect(row(timePickerRows(work), "青绫抵司").hint).toBe("2节点 · 3快照");
  });

  it("leaves an empty folder in the list with nothing to open", () => {
    const empty = row(timePickerRows(work), "卷二 · 未名");
    expect(empty.hint).toBe("0 时刻");
    expect(empty.expandable).toBe(false);
  });

  it("does not offer 初始 as a row — the picker adds it separately", () => {
    expect(timePickerRows(work).some((item) => item.label === "初始")).toBe(
      false,
    );
  });

  it("lists moments in story order", () => {
    expect(
      timePickerRows(work)
        .filter((item) => item.selectable)
        .map((item) => item.id),
    ).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]);
  });
});
