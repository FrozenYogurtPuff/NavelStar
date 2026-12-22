import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  chartDotCount,
  chronologyAxis,
  chronologyRows,
  defaultChapterExpansion,
  defaultRowExpansion,
  FIRST_LOOK_DOTS,
  firstLookExpansion,
  type ChronologyAxis,
} from "./chronology";
import { narrativeIndex, pointRank } from "./model";
import type { PlanNode, Work } from "./types";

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

  /**
   * PRD（`08-15-story-structure-unification`）：「存在倒叙章时，时序图两种模式都能把该处画到更早的纵轴位置」。
   * 章序那一种由下面「separates the flashback onto its own column once the chapter opens」钉着；计划节点序这一种
   * 夹具里碰不到——北衙旧案的倒叙（北衙抄档旧事）恰好排在那条线的第一个，往上跳不出来。
   *
   * 所以就地造一个：主线第三个节点「当众揭穿」本来在结案前夜，挪回三年前。它横着仍是第三列，竖着要跑到
   * 前两列的上面去——「往上跳」本身就是和顺叙的对角走向分开的那个记号（页脚那句「某一列往上跳，就是插叙或
   * 倒叙」说的就是它），这里不另找样式。
   */
  it("排在后面、时间却更早的节点，画到更靠上的一行——倒叙往上跳", () => {
    const flashback = scoped({
      nodes: work.nodes.map((node) =>
        node.id === "n6" ? { ...node, timePointId: "t0" } : node,
      ),
    });
    const axis = chronologyAxis(flashback, "node", {
      lineId: "l1",
      expanded: new Set(),
    });
    const at = (match: string) =>
      axis.columns.findIndex((item) => item.label.includes(match));
    const topRow = (match: string) =>
      Math.min(
        ...column(axis, match).marks.map((mark) => axis.rowOfPoint.get(mark.timePointId!)!),
      );

    // 横着没动：还是第三列。
    expect(at("当众揭穿")).toBeGreaterThan(at("青绫私信"));
    expect(at("青绫私信")).toBeGreaterThan(at("沈砚入巡夜司"));
    // 竖着跑到了前两列的上面。
    expect(topRow("当众揭穿")).toBeLessThan(topRow("沈砚入巡夜司"));
    expect(topRow("当众揭穿")).toBeLessThan(topRow("青绫私信"));
  });
});

// --- mode B · chapter order -------------------------------------------------

describe("chronologyAxis · chapter mode", () => {
  it("starts at chapters, with volumes already expanded above them", () => {
    const axis = chapterAxis();
    // 号拼在列抬头里（`chronology.ts` 的 `emitChapter` 走 `chapterLabel`）：这一
    // 列旁边没有另画号的格子，而屏幕上刚建的几章会清一色叫「未命名」（`UNNAMED_CHAPTER`）。
    expect(labels(axis)[0]).toBe("第1章 入司");
    expect(axis.bands.map((band) => band.label)).toEqual([
      "卷一 · 青绫",
      "卷二 · 未名",
    ]);
  });

  it("章展开成节拍时，列照正文里的先后排（调度员 09-27），不照 position；没定范围的在最后", () => {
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
    const axis = chronologyAxis(book, "chapter", { expanded: new Set(["v1", "v2", "c3"]) });
    const beats = axis.columns.filter((one) => one.kind === "beat").map((one) => one.id);
    expect(beats).toEqual(["c3:b4", "c3:b5", "c3:b6", "c3:b9"]);
    // 轴上的列就是叙述先后：和 `narrativeIndex` 一个次序。
    const slots = beats.map((id) => {
      const [chapterId, beatId] = id.split(":");
      return narrativeIndex(book, { chapterId, beatId });
    });
    expect(slots).toEqual([...slots].sort((a, b) => a - b));
  });

  it("收起的一章里两拍落在同一个时间、都是写明的：点的颜色取正文里靠前那一拍的来源（照正文先后走，不照 position）", () => {
    // 第 3 章：雨停在正文最前、position 最后；南市火光在正文最后、position 最前。两个节点各挂一拍，都写 t2，在两条线上。
    const pinnedAt = (id: string, lineId: string, beatId: string): PlanNode => ({
      id,
      lineId,
      parentId: null,
      position: 0,
      title: id,
      body: "",
      fieldValues: {},
      timePointId: null,
      textRefs: [
        {
          id: `${id}-ref`,
          position: 0,
          from: { chapterId: "c3", beatId },
          to: { chapterId: "c3", beatId },
          timePointId: "t2",
        },
      ],
    });
    const book = scoped({
      chapters: work.chapters.map((chapter) => {
        if (chapter.id !== "c3") return chapter;
        const [b4, b5, b6] = chapter.beats;
        return { ...chapter, beats: [{ ...b6, position: 0 }, { ...b5, position: 1 }, { ...b4, position: 2 }] };
      }),
      nodes: [pinnedAt("na", "l1", "b4"), pinnedAt("nb", "l2", "b6")],
    });
    const axis = chronologyAxis(book, "chapter", { expanded: new Set(["v1", "v2"]) });
    const mark = column(axis, "青绫纸").marks.find((one) => one.timePointId === "t2");
    expect(mark?.tier).toBe("explicit");
    // 同一格同一档，先到的那个定颜色：先到的得是正文里靠前的雨停（l1）。
    expect(mark?.lineId).toBe("l1");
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

// --- mode B · 同一节点的几处连成一条线 ------------------------------------------

/**
 * PRD（`08-15-story-structure-unification`）：一个节点挂五处互不相邻的正文后，时序图全书章序模式下这五处横向
 * 散开、并以同色细线相连（作者 2026-09-13 选的是「照文档补上」，146-FE）。
 *
 * 期望值一律照夹具的数据推，不照实现抄：核心诡计（`n8`，北衙旧案 `l2`）五处在第 1、2、3、6、8 章，各自写的
 * 对应时间是 t1、t2、t3、t4，第五处没写、沿用节点自己的 t5。
 */
describe("chronologyAxis · chapter mode · 同一节点的几处连成一条线", () => {
  const traceOf = (axis: ChronologyAxis, nodeId: string) =>
    axis.traces.find((trace) => trace.nodeId === nodeId);
  /** 线上的每个点落在哪一列、哪一行，给的是 id。 */
  const cells = (axis: ChronologyAxis, nodeId: string) =>
    traceOf(axis, nodeId)?.points.map((point) => [
      axis.columns[point.col].id,
      axis.rows[point.row].id,
    ]);
  const withN8 = (change: (node: Work["nodes"][number]) => Work["nodes"][number]) =>
    scoped({ nodes: work.nodes.map((node) => (node.id === "n8" ? change(node) : node)) });
  const chapterAxisOf = (source: Work, expanded?: Set<string>) =>
    chronologyAxis(source, "chapter", { expanded: expanded ?? defaultChapterExpansion(source) });
  const FIVE = [
    ["c1", "t1"],
    ["c2", "t2"],
    ["c3", "t3"],
    ["c6", "t4"],
    ["c8", "t5"],
  ];

  // K1：一条线都不画 → 红。
  it("核心诡计挂了五处：五个点连成一条线", () => {
    expect(cells(chapterAxis(), "n8")).toEqual(FIVE);
  });

  // K3（数据那一半；颜色画没画对在 `ChronologyWorkbench.test.tsx`）。
  it("线跟那几个点同一条线：核心诡计所在的北衙旧案", () => {
    expect(traceOf(chapterAxis(), "n8")?.lineId).toBe("l2");
  });

  // K2：按挂上去的先后连 → 红。
  it("挂上去的先后和章的先后不一样时，线照章的先后连", () => {
    const reversed = withN8((node) => ({
      ...node,
      textRefs: [...node.textRefs].reverse().map((ref, index) => ({ ...ref, position: index })),
    }));
    // 前提：挂上去的先后真的反过来了——第一处现在是第 8 章那一处。
    expect(reversed.nodes.find((node) => node.id === "n8")?.textRefs[0].from.chapterId).toBe("c8");
    expect(cells(chapterAxisOf(reversed), "n8")).toEqual(FIVE);
  });

  // K4：只挂一处的也画 → 红。
  it("只挂一处的节点不画线", () => {
    // 青绫私信（n3）只挂一处。
    expect(traceOf(chapterAxis(), "n3")).toBeUndefined();
    // 核心诡计减到一处，也就没有线了。
    const single = withN8((node) => ({ ...node, textRefs: node.textRefs.slice(0, 1) }));
    expect(chapterAxisOf(single).traces).toEqual([]);
  });

  it("某一处的时间不在时间轴上（图上没有它的点）：跳过这一处，不凭空画一个点", () => {
    const missing = withN8((node) => ({
      ...node,
      textRefs: node.textRefs.map((ref) =>
        ref.id === "ref-n8-2" ? { ...ref, timePointId: "t-不存在" } : ref,
      ),
    }));
    expect(cells(chapterAxisOf(missing), "n8")).toEqual([
      ["c1", "t1"],
      ["c3", "t3"],
      ["c6", "t4"],
      ["c8", "t5"],
    ]);
  });

  it("某一处在那一列里画的是别的时间（两处打架，那一段沿用了前面的时间）：跳过这一处", () => {
    // 另一条线上的节点在整个第 6 章写了 t0，和核心诡计第四处的 t4 打架：`currentStoryTime` 跳过这一层，
    // 那一列画出来的是沿用下来的时间，不是 t4——核心诡计在第 6 章那一处在图上没有点。
    // （~~起初放在第 2 章~~：第 2 章自己钉住的就是 t2，打架之后沿用下来的还是 t2，那一处的点照样在。）
    const quarrel = scoped({
      nodes: [
        ...work.nodes,
        {
          id: "n-打架",
          lineId: "l1",
          parentId: null,
          position: 99,
          title: "打架的那一处",
          body: "",
          fieldValues: {},
          textRefs: [
            {
              id: "ref-打架",
              position: 0,
              from: { chapterId: "c6", beatId: null },
              to: { chapterId: "c6", beatId: null },
              timePointId: "t0",
            },
          ],
          timePointId: null,
        },
      ],
    });
    const axis = chapterAxisOf(quarrel);
    // 前提：第 6 章那一列里确实没有 t4 这个点。
    const c6 = axis.columns.find((item) => item.id === "c6")!;
    expect(c6.marks.some((mark) => mark.timePointId === "t4")).toBe(false);
    expect(cells(axis, "n8")).toEqual([
      ["c1", "t1"],
      ["c2", "t2"],
      ["c3", "t3"],
      ["c8", "t5"],
    ]);
  });

  it("卷收起来时，那几处落在卷那一列（竖着连），线照样按先后走", () => {
    // 收起卷一：第 1–6 章并成一列，前四处都在这一列里；第五处在卷二的第 8 章。
    expect(cells(chapterAxis(new Set(["v2"])), "n8")).toEqual([
      ["v1", "t1"],
      ["v1", "t2"],
      ["v1", "t3"],
      ["v1", "t4"],
      ["c8", "t5"],
    ]);
  });

  it("章展开成节拍时，那一处落在它起头的那个节拍上", () => {
    // 展开第 1 章：第一处写在「名册」那个节拍（b2）上。
    const axis = chapterAxis(new Set(["v1", "v2", "c1"]));
    expect(cells(axis, "n8")?.[0]).toEqual(["c1:b2", "t1"]);
  });

  // K5：计划节点序也画 → 红。
  it("计划节点序那种排法不画这种线（核心诡计那条线上也一样）", () => {
    expect(nodeAxis([], "l2").traces).toEqual([]);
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
          fieldValues: {},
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
          fieldValues: {},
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

// --- 第一次进来展开到哪（UIPOLISH 7）------------------------------------------

/**
 * 通读清单 12-22 之后的小项：写开了的书第一次进时序图，两条轴全折，整张图只有两个点（`shots/08-时序图.png`）。
 * 改成从最外层往里一层层展开，直到露出的点不少于 8 个或者全展开。
 *
 * 夹具里再塞 45 个时刻进「入司之前」，时刻多于 40 个，行就照旧规矩全折（`defaultRowExpansion`）——先断言旧缺省确实只剩几个点，判据才说得出两样话。
 */
describe("firstLookExpansion · 第一次进来展开到图上有东西可看", () => {
  const crowded = scoped({
    timeNodes: [
      ...work.timeNodes,
      ...Array.from({ length: 45 }, (_, index) => ({
        id: `x${index}`,
        parentId: "sf1",
        position: 100 + index,
        kind: "point" as const,
        title: `填充 ${index}`,
        description: "",
      })),
    ],
  });
  const dots = (book: Work, mode: "node" | "chapter", expanded: Set<string>, rowExpanded: Set<string>) =>
    chartDotCount(chronologyAxis(book, mode, { lineId: "l1", expanded, rowExpanded }));
  const allFolders = (book: Work) => new Set(book.timeNodes.filter((node) => node.kind === "folder").map((node) => node.id));
  const allNodes = (book: Work) => new Set(book.nodes.map((node) => node.id));

  it("旧缺省（计划节点序列全折、行全折）点不到 8 个", () => {
    expect(dots(crowded, "node", new Set(), defaultRowExpansion(crowded))).toBeLessThan(FIRST_LOOK_DOTS);
  });

  it("计划节点序：展开到不少于 8 个点，或者全展开", () => {
    const first = firstLookExpansion(crowded, "node", "l1");
    const shown = dots(crowded, "node", first.expanded, first.rowExpanded);
    const full = dots(crowded, "node", allNodes(crowded), allFolders(crowded));
    expect(shown).toBeGreaterThanOrEqual(Math.min(FIRST_LOOK_DOTS, full));
    expect(shown).toBeGreaterThan(dots(crowded, "node", new Set(), defaultRowExpansion(crowded)));
  });

  it("一层层往里开：够了就停，不多开一层", () => {
    const first = firstLookExpansion(crowded, "node", "l1");
    // 第 1 层（最外层的文件夹、根节点）就够了：更深的那几格还收着。
    const deepFolders = [...first.rowExpanded].filter((id) => crowded.timeNodes.find((node) => node.id === id)?.parentId !== null);
    expect(first.rowExpanded.has("sf1")).toBe(true);
    expect(first.rowExpanded.has("sf2")).toBe(true);
    expect(deepFolders).toEqual([]);
    expect(dots(crowded, "node", first.expanded, first.rowExpanded)).toBeGreaterThanOrEqual(FIRST_LOOK_DOTS);
  });

  it("全书章序：卷照旧展开，行也开到够", () => {
    const first = firstLookExpansion(crowded, "chapter", "l1");
    for (const id of defaultChapterExpansion(crowded)) expect(first.expanded.has(id)).toBe(true);
    expect(dots(crowded, "chapter", first.expanded, first.rowExpanded)).toBeGreaterThanOrEqual(
      Math.min(FIRST_LOOK_DOTS, dots(crowded, "chapter", new Set([...defaultChapterExpansion(crowded), ...crowded.chapters.map((one) => one.id)]), allFolders(crowded))),
    );
    expect(dots(crowded, "chapter", first.expanded, first.rowExpanded)).toBeGreaterThan(dots(crowded, "chapter", defaultChapterExpansion(crowded), defaultRowExpansion(crowded)));
  });

  it("缺省那一份已经够看：原样不动", () => {
    const enough = dots(work, "chapter", defaultChapterExpansion(work), defaultRowExpansion(work));
    expect(enough).toBeGreaterThanOrEqual(FIRST_LOOK_DOTS);
    const first = firstLookExpansion(work, "chapter", "l1");
    expect(first.expanded).toEqual(defaultChapterExpansion(work));
    expect(first.rowExpanded).toEqual(defaultRowExpansion(work));
  });

  it("怎么开都凑不够 8 个：全展开", () => {
    const sparse = scoped({ nodes: work.nodes.filter((node) => node.lineId === "l1").slice(0, 3) });
    const first = firstLookExpansion(sparse, "node", "l1");
    const full = dots(sparse, "node", allNodes(sparse), allFolders(sparse));
    expect(full).toBeLessThan(FIRST_LOOK_DOTS);
    expect(dots(sparse, "node", first.expanded, first.rowExpanded)).toBe(full);
  });

  it("计划节点序：没选中的那条线也各自开到够（换线不会又是全折）", () => {
    const first = firstLookExpansion(crowded, "node", "l1");
    const other = firstLookExpansion(crowded, "node", "l2");
    const l2Parents = crowded.nodes.filter((node) => node.lineId === "l2" && crowded.nodes.some((child) => child.parentId === node.id)).map((node) => node.id);
    for (const id of l2Parents) expect(first.expanded.has(id)).toBe(other.expanded.has(id));
  });
});
