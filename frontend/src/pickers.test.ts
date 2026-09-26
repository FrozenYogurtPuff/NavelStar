import { describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import {
  chapterPickerRows,
  defaultMoments,
  momentPickerRows,
  pointFromRowId,
  rowIdFromPoint,
  timePickerRows,
} from "./pickers";
import { beatsInTextOrder, narrativeIndex } from "./model";
import type { Tensed, Work } from "./types";

// 选择树章下节拍的次序要和左侧树**同一个函数**（`beatsInTextOrder`），不是一份长得一样的副本：包一层探针，问它调没调。
vi.mock("./model", async (importOriginal) => {
  const real = await importOriginal<typeof import("./model")>();
  return { ...real, beatsInTextOrder: vi.fn(real.beatsInTextOrder) };
});

const scoped = (parts: Partial<Work>): Work => ({ ...work, ...parts });
const row = (rows: ReturnType<typeof chapterPickerRows>, label: string) =>
  rows.find((item) => item.label.includes(label))!;

describe("chapterPickerRows", () => {
  it("nests 卷 → 章 → 节拍", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "卷一").depth).toBe(0);
    expect(row(rows, "青绫纸").depth).toBe(1);
    expect(row(rows, "未拆的信").depth).toBe(2);
  });

  it("groups by volume but refuses to let one be picked", () => {
    // 卷不是一个叙述位置。
    expect(row(chapterPickerRows(work), "卷一").selectable).toBe(false);
  });

  it("lets both a chapter and a beat be picked", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "青绫纸").selectable).toBe(true);
    expect(row(rows, "未拆的信").selectable).toBe(true);
  });

  it("follows the same order the rest of the app compares positions in", () => {
    const chapters = chapterPickerRows(work)
      .filter((item) => item.hint === "整章")
      .map((item) => narrativeIndex(work, { chapterId: item.id, beatId: null }));
    expect(chapters).toEqual([...chapters].sort((a, b) => a - b));
  });

  it("lists a chapter's beats in text order, through the one function the 卷与章 tree uses", () => {
    // 第 3 章三拍 position 和正文相反，再加一拍没定范围的（position 最小）。
    const book = scoped({
      chapters: work.chapters.map((chapter) => {
        if (chapter.id !== "c3") return chapter;
        const [b4, b5, b6] = chapter.beats;
        return {
          ...chapter,
          beats: [
            { ...b6, position: 1 },
            { ...b4, id: "b9", title: "还没写的一拍", range: null, position: 0 },
            { ...b5, position: 2 },
            { ...b4, position: 3 },
          ],
        };
      }),
    });
    vi.mocked(beatsInTextOrder).mockClear();
    const beats = chapterPickerRows(book)
      .filter((item) => item.id.startsWith("c3:"))
      .map((item) => item.id.slice("c3:".length));
    expect(beats).toEqual(["b4", "b5", "b6", "b9"]);
    const slots = beats.map((beatId) => narrativeIndex(book, { chapterId: "c3", beatId }));
    expect(slots).toEqual([...slots].sort((a, b) => a - b));
    const c3 = book.chapters.find((chapter) => chapter.id === "c3");
    expect(vi.mocked(beatsInTextOrder)).toHaveBeenCalledWith(c3?.beats);
  });

  it("says how a chapter row differs from a beat row", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "青绫纸").hint).toBe("整章");
    expect(row(rows, "未拆的信").hint).toMatch(/字$/);
  });

  it("only offers a disclosure on a chapter that has beats", () => {
    const rows = chapterPickerRows(work);
    expect(row(rows, "青绫纸").expandable).toBe(true);
    expect(row(rows, "火班").expandable).toBe(false);
  });

  it("keeps a chapter outside any volume reachable", () => {
    const orphaned = scoped({
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c8" ? { ...chapter, volumeId: null } : chapter,
      ),
    });
    const found = row(chapterPickerRows(orphaned), "认纸");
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
    expect(row(timePickerRows(work), "卷一 · 青绫").hint).toBe("5 个时间点");
    expect(row(timePickerRows(work), "青绫案发").hint).toBe("3 个时间点");
  });

  it("shows a moment's references so an unused one is obvious", () => {
    expect(row(timePickerRows(work), "青绫抵司").hint).toBe("2节点 · 3快照");
  });

  it("leaves an empty folder in the list with nothing to open", () => {
    const empty = row(timePickerRows(work), "卷二 · 未名");
    expect(empty.hint).toBe("0 个时间点");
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


describe("momentPickerRows", () => {
  const tensed = (overrides: Partial<Tensed>): Tensed => ({
    description: "初始描述",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
    ...overrides,
  });

  const moment = (rows: ReturnType<typeof momentPickerRows>, id: string) =>
    rows.find((item) => item.id === id)!;

  // 从 t0-t3 收成 t1-t2：两端的时刻仍然在列，但取不了。
  const wide = tensed({
    snapshots: { t0: "最早", t1: "登场那一刻", t3: "最晚" },
    existsFrom: "t0",
    existsUntil: "t3",
  });
  const narrow = { ...wide, existsFrom: "t1", existsUntil: "t2" };

  it("takes every moment while the range holds them all", () => {
    const rows = momentPickerRows(work, wide, "t1");
    expect(moment(rows, "t0").unavailable).toBeUndefined();
    expect(moment(rows, "t3").unavailable).toBeUndefined();
  });

  it("blocks the moments outside the range, and says which side", () => {
    const rows = momentPickerRows(work, narrow, "t1");
    // 两侧不是同一句话，所以理由跟着行走，而不是整批共用一句。
    expect(moment(rows, "t0").unavailable).toBe("这一刻卡未登场");
    expect(moment(rows, "t3").unavailable).toBe("这一刻卡已退场");
    expect(moment(rows, "t1").unavailable).toBeUndefined();
    expect(moment(rows, "t2").unavailable).toBeUndefined();
  });

  it("keeps a blocked row in the list, bullet and all", () => {
    // 消失会让作者去找一个他知道在时间线上的时刻；灰掉并写明理由才是答案。
    const rows = momentPickerRows(work, narrow, "t1");
    expect(rows.map((item) => item.id)).toContain("t0");

    const blocked = moment(rows, "t0");
    expect(blocked.selectable).toBe(true);
    expect(blocked.updated).toBe(true);
  });

  it("unblocks them again when the range is widened back", () => {
    const widened = { ...narrow, existsFrom: "t0", existsUntil: "t3" };
    const rows = momentPickerRows(work, widened, "t1");
    expect(moment(rows, "t0").unavailable).toBeUndefined();
    expect(moment(rows, "t3").unavailable).toBeUndefined();
  });
});

describe("defaultMoments", () => {
  const tensed = (overrides: Partial<Tensed>): Tensed => ({
    description: "初始描述",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
    ...overrides,
  });

  it("does not call a card 正在改变 at a moment it cannot be read at", () => {
    // t1 上有版本，但卡从 t3 才登场：那一版读不到，此刻就不是转折点。
    const card = tensed({
      snapshots: { t0: "前一版", t1: "这一版" },
      existsFrom: "t3",
    });
    expect(defaultMoments(work, card, "t1")).toEqual({
      selected: ["t1"],
      changingNow: false,
    });
  });

  it("steps over a silenced version when it looks for the 改变前 half", () => {
    // t0 那一版落在区间外，读不到，所以不能当「改变前」拿去对照——
    // 越过它落到 初始，而不是就近抓上一个有快照的时刻。
    const card = tensed({
      snapshots: { t0: "前一版", t3: "这一版" },
      existsFrom: "t3",
    });
    expect(defaultMoments(work, card, "t3")).toEqual({
      selected: [null, "t3"],
      changingNow: true,
    });
  });

  it("says the card is not turning when nothing readable came before", () => {
    // 连初始都没话说，前面又只有一份失效的版本：这是它第一次开口，不是转折。
    const card = tensed({
      description: "",
      snapshots: { t0: "前一版", t3: "这一版" },
      existsFrom: "t3",
    });
    expect(defaultMoments(work, card, "t3")).toEqual({
      selected: ["t3"],
      changingNow: false,
    });
  });

  it("picks both halves again once the range is widened back", () => {
    const card = tensed({
      snapshots: { t0: "前一版", t3: "这一版" },
      existsFrom: "t0",
    });
    expect(defaultMoments(work, card, "t3")).toEqual({
      selected: ["t0", "t3"],
      changingNow: true,
    });
  });
});
