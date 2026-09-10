import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  chronologyAxis,
  chronologyRows,
  defaultChapterExpansion,
  type ChronologyAxis,
} from "./chronology";
import { pointRank } from "./model";
import type { Work } from "./types";

const scoped = (parts: Partial<Work>): Work => ({ ...work, ...parts });

const nodeAxis = (expanded: string[] = [], lineId = "l1") =>
  chronologyAxis(work, "node", { lineId, expanded: new Set(expanded) });

const chapterAxis = (expanded?: Set<string>) =>
  chronologyAxis(work, "chapter", {
    expanded: expanded ?? defaultChapterExpansion(work),
  });

const labels = (axis: ChronologyAxis) =>
  axis.columns.map((column) => column.label);

const column = (axis: ChronologyAxis, match: string) =>
  axis.columns.find((item) => item.label.includes(match))!;

const times = (axis: ChronologyAxis, match: string) =>
  column(axis, match).marks.map((mark) => mark.timePointId);

// --- shared shape -----------------------------------------------------------

describe("chronologyAxis · rows", () => {
  it("uses the timeline's own order as the vertical axis", () => {
    // 展开的文件夹留作分组行，所以纵轴读起来和时间轴页一样。
    expect(nodeAxis().rows.map((row) => row.id)).toEqual([
      "sf1",
      "t0",
      "sf2",
      "t1",
      "t2",
      "sf3",
      "t3",
      "t4",
      "t5",
    ]);
  });

  it("orders every column's marks earliest first", () => {
    [nodeAxis([], "l2"), chapterAxis()].forEach((axis) => {
      axis.columns.forEach((item) => {
        const ranks = item.marks.map((mark) => pointRank(work, mark.timePointId));
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      });
    });
  });
});

// --- mode A · node order ----------------------------------------------------

describe("chronologyAxis · node mode", () => {
  it("starts at the line's root nodes", () => {
    expect(labels(nodeAxis())).toEqual([
      "1 沈砚入巡夜司",
      "2 青绫私信",
      "3 当众揭穿",
    ]);
  });

  it("keeps an unwritten node on the axis — it still has a place on the line", () => {
    // 「当众揭穿」还没有对应正文，但它在线上有位置、有对应时间。
    expect(times(nodeAxis(), "当众揭穿")).toEqual(["t5"]);
  });

  it("gives one column several marks when one node lands at several times", () => {
    // 核心诡计的五处对应各有各的时刻；这是它们竖成一条线的来源。
    expect(times(nodeAxis([], "l2"), "核心诡计")).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
    ]);
  });

  it("hands an expanded node's column to its children and bands the parent", () => {
    const axis = nodeAxis(["n1"]);
    expect(labels(axis)).toEqual([
      "1.1 名册第三十七行",
      "2 青绫私信",
      "3 当众揭穿",
    ]);
    expect(axis.bands.map((band) => band.label)).toEqual(["1 沈砚入巡夜司"]);
  });

  it("does not draw an expanded node twice", () => {
    const axis = nodeAxis(["n1"]);
    expect(labels(axis)).not.toContain("1 沈砚入巡夜司");
  });

  it("bands two levels when two levels are expanded", () => {
    const axis = nodeAxis(["n1", "n2"]);
    expect(labels(axis)[0]).toBe("1.1.1 墨点是谁点的");
    expect(axis.bands.map((band) => band.depth).sort()).toEqual([0, 1]);
  });

  it("spans a band across exactly the columns its subtree occupies", () => {
    const axis = nodeAxis(["n1"]);
    const band = axis.bands[0];
    expect(band.from).toBe(0);
    expect(band.to).toBe(0);
  });

  it("shows a collapsed parent its own mark alongside the subtree's", () => {
    // 收起时 1 自己标在入司夜，子树里还有名册被点。
    expect(times(nodeAxis(), "沈砚入巡夜司")).toEqual(["t1", "t2"]);
  });

  it("marks a node expandable only when it has children", () => {
    const axis = nodeAxis();
    expect(column(axis, "沈砚入巡夜司").expandable).toBe(true);
    expect(column(axis, "当众揭穿").expandable).toBe(false);
  });

  it("colours a mark by the line the node sits on", () => {
    expect(column(nodeAxis(), "青绫私信").marks[0].lineId).toBe("l1");
    expect(column(nodeAxis([], "l2"), "核心诡计").marks[0].lineId).toBe("l2");
  });
});

// --- mode B · chapter order -------------------------------------------------

describe("chronologyAxis · chapter mode", () => {
  it("starts at chapters, with volumes already expanded above them", () => {
    const axis = chapterAxis();
    // 号拼在列抬头里（`chronology.ts` 的 `emitChapter` 走 `chapterLabel`）：这一
    // 列旁边没有另画号的格子，而屏幕上刚建的几章会清一色叫「新的一章」。
    expect(labels(axis)[0]).toBe("第1章 入司");
    expect(axis.bands.map((band) => band.label)).toEqual([
      "卷一 · 青绫",
      "卷二 · 未名",
    ]);
  });

  it("gives a chapter two marks when its beats disagree", () => {
    // 第三章整体在青绫抵司，但「未拆的信」是三年前的回忆——这一列的两个点
    // 就是「本章内有回忆」的信号。
    expect(times(chapterAxis(), "青绫纸")).toEqual(["t0", "t3"]);
  });

  it("separates the flashback onto its own column once the chapter opens", () => {
    const axis = chapterAxis(new Set(["v1", "v2", "c3"]));
    expect(times(axis, "未拆的信")).toEqual(["t0"]);
    expect(times(axis, "雨停")).toEqual(["t3"]);
    expect(labels(axis)).not.toContain("青绫纸");
  });

  it("collapses a volume into a single column spanning its times", () => {
    const axis = chapterAxis(new Set(["v2"]));
    expect(labels(axis)[0]).toBe("卷一 · 青绫");
    // 卷一含第一到第六章，跨越三年前到南市火后。
    expect(times(axis, "卷一")).toEqual(["t0", "t1", "t2", "t3", "t4"]);
  });

  it("leaves unwritten nodes out — they have no place on a chapter axis", () => {
    expect(labels(chapterAxis()).join()).not.toContain("当众揭穿");
  });

  it("colours a mark by the line whose node supplied the time", () => {
    // 第六章的时间来自北衙旧案的核心诡计。
    expect(column(chapterAxis(), "对质").marks[0].lineId).toBe("l2");
  });

  it("reports carried where nothing was marked at all", () => {
    // 第五、七章没有任何标注，时间是沿叙述顺序顺下来的。
    expect(column(chapterAxis(), "火班").marks[0].tier).toBe("carried");
    expect(column(chapterAxis(), "旧档重启").marks[0].tier).toBe("carried");
  });

  it("keeps explicit from being dimmed by a carried duplicate in the same column", () => {
    const axis = chapterAxis(new Set(["v2"]));
    const first = column(axis, "卷一").marks.find(
      (mark) => mark.timePointId === "t3",
    )!;
    expect(first.tier).toBe("explicit");
  });
});

// --- edges ------------------------------------------------------------------

describe("chronologyAxis · edges", () => {
  it("gives an empty volume a column with no marks rather than dropping it", () => {
    const bare = scoped({
      volumes: [...work.volumes, { id: "v3", position: 2, title: "卷三 · 空", outline: "" }],
    });
    const axis = chronologyAxis(bare, "chapter", {
      expanded: defaultChapterExpansion(bare),
    });
    const empty = axis.columns.find((item) => item.label.includes("卷三"))!;
    expect(empty.marks).toEqual([]);
    expect(empty.expandable).toBe(false);
  });

  it("counts conflicting marks on the column they land in", () => {
    const clashing = scoped({
      nodes: [
        {
          id: "main",
          lineId: "l1",
          parentId: null,
          position: 0,
          title: "主线",
          body: "",
          timePointId: null,
          textRefs: [
            {
              id: "r1",
              position: 0,
              from: { chapterId: "c4", beatId: null },
              to: { chapterId: "c4", beatId: null },
              timePointId: "t2",
            },
          ],
        },
        {
          id: "side",
          lineId: "l2",
          parentId: null,
          position: 0,
          title: "支线",
          body: "",
          timePointId: null,
          textRefs: [
            {
              id: "r2",
              position: 0,
              from: { chapterId: "c4", beatId: null },
              to: { chapterId: "c4", beatId: null },
              timePointId: "t4",
            },
          ],
        },
      ],
    });
    const axis = chronologyAxis(clashing, "chapter", {
      expanded: defaultChapterExpansion(clashing),
    });
    expect(axis.columns.find((item) => item.label.includes("南市"))!.conflicts).toBe(
      2,
    );
  });

  it("does not flag the fixture, whose marks agree", () => {
    expect(chapterAxis().columns.every((item) => item.conflicts === 0)).toBe(true);
  });

  it("keeps a chapter outside any volume on the axis", () => {
    const orphaned = scoped({
      chapters: work.chapters.map((chapter) =>
        chapter.id === "c8" ? { ...chapter, volumeId: null } : chapter,
      ),
    });
    const axis = chronologyAxis(orphaned, "chapter", {
      expanded: defaultChapterExpansion(orphaned),
    });
    expect(labels(axis)).toContain("第8章 认纸");
  });

  it("returns an empty axis for a line with no nodes rather than throwing", () => {
    const axis = chronologyAxis(work, "node", {
      lineId: "l-gone",
      expanded: new Set(),
    });
    expect(axis.columns).toEqual([]);
    expect(axis.rows.length).toBeGreaterThan(0);
  });
});

// --- vertical folding -------------------------------------------------------

describe("chronologyRows", () => {
  const rowsWith = (expanded: string[]) =>
    chronologyRows(work, new Set(expanded));

  it("shows every moment when the timeline is small enough to read", () => {
    // 主 fixture 只有 6 个时刻，默认就该看到每一个。
    expect(
      chronologyRows(work)
        .rows.filter((row) => row.kind === "point")
        .map((row) => row.id),
    ).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]);
  });

  it("keeps an expanded group as a header, so it can be folded back", () => {
    const { rows } = chronologyRows(work);
    const header = rows.find((row) => row.id === "sf3")!;
    expect(header.kind).toBe("folder");
    expect(header.expandable).toBe(true);
    // 分组行本身不承接任何时刻——它的时刻各自占行。
    expect(chronologyRows(work).rowOfPoint.get("t3")).toBe(
      rows.findIndex((row) => row.id === "t3"),
    );
  });

  it("falls back to the top level when there are too many to read", () => {
    const many = scoped({
      timeNodes: [
        { id: "f", parentId: null, position: 0, kind: "folder", title: "全部", description: "" },
        ...Array.from({ length: 60 }, (_, index) => ({
          id: `p${index}`,
          parentId: "f",
          position: index,
          kind: "point" as const,
          title: `时刻 ${index}`,
          description: "",
        })),
      ],
    });
    expect(chronologyRows(many).rows.map((row) => row.id)).toEqual(["f"]);
  });

  it("folds a group's moments onto the group's own row", () => {
    const { rows, rowOfPoint } = rowsWith(["sf1", "sf2"]);
    const at = rows.findIndex((row) => row.id === "sf3");
    expect(at).toBeGreaterThanOrEqual(0);
    // 青绫案发 收起时，它的三个时刻都落在它这一行。
    expect(rowOfPoint.get("t3")).toBe(at);
    expect(rowOfPoint.get("t4")).toBe(at);
    expect(rowOfPoint.get("t5")).toBe(at);
  });

  it("folds all the way up to the outermost group", () => {
    const { rows, rowOfPoint } = rowsWith([]);
    expect(rows.map((row) => row.id)).toEqual(["sf1", "sf2"]);
    // 1-1-1 式的深层时刻最终落在最外层那一行上。
    expect(rowOfPoint.get("t3")).toBe(rows.findIndex((row) => row.id === "sf2"));
    expect(rowOfPoint.get("t0")).toBe(rows.findIndex((row) => row.id === "sf1"));
  });

  it("puts a moment back on its own row once the group opens", () => {
    const { rows, rowOfPoint } = rowsWith(["sf1", "sf2", "sf3"]);
    expect(rowOfPoint.get("t3")).toBe(rows.findIndex((row) => row.id === "t3"));
  });

  it("can be folded back after opening, because the header stays", () => {
    // 展开 → 收起，回到原状。分组行消失就没有任何地方能收回来了。
    // sf3 在 sf2 里，父级收着就到不了它。
    const opened = rowsWith(["sf1", "sf2", "sf3"]);
    expect(opened.rows.map((row) => row.id)).toContain("t3");
    const closed = chronologyRows(work, new Set());
    expect(closed.rows.map((row) => row.id)).not.toContain("t3");
    expect(closed.rowOfPoint.get("t3")).toBe(
      closed.rows.findIndex((row) => row.id === "sf2"),
    );
  });

  it("leaves an empty folder off the axis — it holds no story time", () => {
    expect(rowsWith([]).rows.map((row) => row.id)).not.toContain("sf4");
  });

  it("marks a folder row expandable and a moment row not", () => {
    const { rows } = chronologyRows(work);
    expect(
      rows.filter((row) => row.kind === "folder").every((row) => row.expandable),
    ).toBe(true);
    expect(
      rows.filter((row) => row.kind === "point").every((row) => !row.expandable),
    ).toBe(true);
  });

  it("keeps the axis in story order however it is folded", () => {
    const { rows } = rowsWith(["sf2"]);
    expect(rows.map((row) => row.id)).toEqual(["sf1", "sf2", "t1", "t2", "sf3"]);
  });
});
