import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  beatsInTextOrder,
  cardsAppearingAt,
  cardsChangingAt,
  cardsEndingAt,
  chapterLabel,
  childrenOf,
  conceptText,
  currentStoryTime,
  planNodeAtCaret,
  derivedTextRefs,
  derivedTimeRange,
  insertNodeAt,
  moveSiblingNode,
  narrativeIndex,
  nodeLabel,
  nodeMention,
  nodeNumber,
  normalizeChapterTitle,
  planNodesForChapter,
  planNodesAt,
  projectCard,
  relationFacing,
  relationLabel,
  relationsOf,
  timeDeleteAccount,
  timePointUsage,
  removeTimeSubtree,
  moveTimeNode,
  dissolveTimeFolder,
  regroupTimeFolder,
  timeNodesInFolder,
  timePointsOf,
  timeOrder,
  pointRank,
  project,
  refOrdinalAt,
  relocateChapterIn,
  nodeById,
  removeNodeSubtree,
  spanCovers,
  spanLabel,
  spanMention,
  spanRange,
  subtreeOutsideOwn,
  subtreeTimeOutsideOwn,
  subtreeTimeRange,
  standingAt,
  timeAt,
  timeTitle,
  versionAt,
  fieldValuesAt,
} from "./model";
import type { Projection } from "./model";
// 合同正文，不是 fixture：仓库根的 contracts/ 下那一份，后端读的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule，而 vite/client
// 已经把 `*?raw` 声明成 string，不必为了读一份用例表去动编译配置。
import goldenRaw from "../../contracts/projection-golden.json?raw";
// 同上，另一份合同：剥系统编号这条规则前后端各有一份实现，这张表是共同判据。
// 后端那一侧读它的是 `backend/tests/test_manuscript.py`。
import chapterTitleCasesRaw from "../../contracts/chapter-title-cases.json?raw";
import type {
  Beat,
  Chapter,
  FieldDef,
  FieldValue,
  Fielded,
  NarrativeSpan,
  PlanNode,
  Tensed,
  TextRef,
  TimeNode,
  Volume,
  Work,
} from "./types";

// --- builders ---------------------------------------------------------------

function chapter(overrides: Partial<Chapter> & { id: string }): Chapter {
  return {
    volumeId: "v1",
    position: 0,
    title: `章 ${overrides.id}`,
    wordCount: 0,
    version: 0,
    timePointId: null, status: "draft",
    outline: "",
    beats: [],
    text: "",
    ...overrides,
  };
}

function beat(overrides: Partial<Beat> & { id: string }): Beat {
  return {
    position: 0,
    title: `节拍 ${overrides.id}`,
    range: null,
    color: "#5b8def",
    tailFollowing: false,
    ...overrides,
  };
}

function volume(id: string, position = 0): Volume {
  return { id, position, title: `卷 ${id}`, outline: "" };
}

function ref(
  id: string,
  from: string,
  to = from,
  timePointId: string | null = null,
): TextRef {
  const point = (raw: string) => {
    const [chapterId, beatId] = raw.split(":");
    return { chapterId, beatId: beatId ?? null };
  };
  return { id, position: 0, from: point(from), to: point(to), timePointId };
}

function node(overrides: Partial<PlanNode> & { id: string }): PlanNode {
  const merged: PlanNode = {
    lineId: "l1",
    parentId: null,
    position: 0,
    title: `节点 ${overrides.id}`,
    body: "",
    textRefs: [],
    timePointId: null,
    fieldValues: {},
    ...overrides,
  };
  // 「第 N / M 处」 counts array order; keep the stored positions agreeing.
  return {
    ...merged,
    textRefs: merged.textRefs.map((ref, position) => ({ ...ref, position })),
  };
}

function scoped(parts: Partial<Work>): Work {
  return { ...work, ...parts };
}

const seq = (id: string) => pointRank(work, id);

function tensed(overrides: Partial<Tensed>): Tensed {
  return {
    description: "初始描述",
    snapshots: {},
    existsFrom: null,
    existsUntil: null,
    ...overrides,
  };
}

// --- narrative order --------------------------------------------------------

describe("beatsInTextOrder：章下节拍按正文里的次序摆（作者 2026-09-27）", () => {
  const beat = (id: string, position: number, start: number | null) => ({
    id,
    position,
    range: start === null ? null : { start, end: start + 5 },
  });

  it("按范围起点排，不按 position；没范围的排最后、彼此照 position", () => {
    const beats = [beat("c", 0, 40), beat("x", 1, null), beat("b", 2, 20), beat("a", 3, 0), beat("y", 4, null)];
    expect(beatsInTextOrder(beats).map((one) => one.id)).toEqual(["a", "b", "c", "x", "y"]);
  });

  it("只排显示的那一份：交回新数组，原来那一份（和里面每一拍的 position）一个不动", () => {
    const beats = [beat("c", 0, 40), beat("a", 1, 0)];
    const shown = beatsInTextOrder(beats);
    expect(shown).not.toBe(beats);
    expect(beats.map((one) => [one.id, one.position])).toEqual([
      ["c", 0],
      ["a", 1],
    ]);
  });
});

describe("narrativeIndex", () => {
  it("orders chapters by volume, then by their order inside the volume", () => {
    const order = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"].map((id) =>
      narrativeIndex(work, { chapterId: id, beatId: null }),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
  });

  it("nests beats inside their own chapter", () => {
    const c1 = narrativeIndex(work, { chapterId: "c1", beatId: null });
    const b1 = narrativeIndex(work, { chapterId: "c1", beatId: "b1" });
    const b2 = narrativeIndex(work, { chapterId: "c1", beatId: "b2" });
    const c2 = narrativeIndex(work, { chapterId: "c2", beatId: null });
    expect(c1).toBeLessThan(b1);
    expect(b1).toBeLessThan(b2);
    expect(b2).toBeLessThan(c2);
  });

  it("orders beats with no range yet by their own position, not by array order", () => {
    const shuffled = scoped({
      chapters: [
        chapter({
          id: "cx",
          beats: [
            beat({ id: "late", title: "后", position: 1 }),
            beat({ id: "early", title: "先", position: 0 }),
          ],
        }),
      ],
      volumes: [volume("v1")],
    });
    expect(
      narrativeIndex(shuffled, { chapterId: "cx", beatId: "early" }),
    ).toBeLessThan(narrativeIndex(shuffled, { chapterId: "cx", beatId: "late" }));
  });

  it("orders beats by where they start in the text, not by position; the ones with no range yet go after all of them", () => {
    // 调度员 09-27：节拍就是正文里的一段，先后以正文为准。position 和正文相反，再加一拍没定范围的。
    const book = scoped({
      chapters: [
        chapter({
          id: "cx",
          beats: [
            beat({ id: "late", position: 0, range: { start: 200, end: 300 } }),
            beat({ id: "early", position: 1, range: { start: 0, end: 100 } }),
            beat({ id: "open", position: 2, range: null }),
            beat({ id: "middle", position: 3, range: { start: 100, end: 200 } }),
          ],
        }),
      ],
      volumes: [volume("v1")],
    });
    const at = (beatId: string) => narrativeIndex(book, { chapterId: "cx", beatId });
    // 一对拍的先后：position 说 late 在 early 前面，正文说反过来。
    expect(at("early")).toBeLessThan(at("late"));
    expect(["early", "middle", "late", "open"].map(at)).toEqual([1, 2, 3, 4]);
    // 一段「从 early 到 middle」的正文引用：按正文只盖住这两拍；按 position 会把夹在中间的 open 也算进去。
    const span = {
      from: { chapterId: "cx", beatId: "early" },
      to: { chapterId: "cx", beatId: "middle" },
    };
    expect(spanCovers(book, span, { chapterId: "cx", beatId: "middle" })).toBe(true);
    expect(spanCovers(book, span, { chapterId: "cx", beatId: "open" })).toBe(false);
    expect(spanCovers(book, span, { chapterId: "cx", beatId: "late" })).toBe(false);
  });

  it("appends chapters with no known volume instead of dropping them", () => {
    const orphaned = scoped({
      volumes: [volume("v1")],
      chapters: [
        chapter({ id: "orphan", volumeId: null }),
        chapter({ id: "inside", volumeId: "v1" }),
      ],
    });
    const inside = narrativeIndex(orphaned, {
      chapterId: "inside",
      beatId: null,
    });
    const orphan = narrativeIndex(orphaned, {
      chapterId: "orphan",
      beatId: null,
    });
    expect(orphan).toBeGreaterThan(inside);
  });

  it("returns -1 rather than a plausible index for something gone", () => {
    expect(narrativeIndex(work, { chapterId: "c-gone", beatId: null })).toBe(-1);
    expect(narrativeIndex(work, { chapterId: "c1", beatId: "b-gone" })).toBe(-1);
  });
});

describe("spanRange", () => {
  it("expands a whole-chapter endpoint to cover that chapter's beats", () => {
    const chapterWide = spanRange(work, {
      from: { chapterId: "c3", beatId: null },
      to: { chapterId: "c3", beatId: null },
    })!;
    const firstBeat = narrativeIndex(work, { chapterId: "c3", beatId: "b4" });
    const lastBeat = narrativeIndex(work, { chapterId: "c3", beatId: "b6" });
    expect(chapterWide[0]).toBeLessThan(firstBeat);
    expect(chapterWide[1]).toBe(lastBeat);
  });

  it("keeps a beat endpoint exact", () => {
    const at = narrativeIndex(work, { chapterId: "c3", beatId: "b5" });
    expect(
      spanRange(work, {
        from: { chapterId: "c3", beatId: "b5" },
        to: { chapterId: "c3", beatId: "b5" },
      }),
    ).toEqual([at, at]);
  });

  it("normalises a reversed span instead of returning an empty range", () => {
    const forward = spanRange(work, {
      from: { chapterId: "c2", beatId: null },
      to: { chapterId: "c4", beatId: null },
    });
    const backward = spanRange(work, {
      from: { chapterId: "c4", beatId: null },
      to: { chapterId: "c2", beatId: null },
    });
    expect(backward).toEqual(forward);
  });

  it("returns null when an endpoint no longer resolves", () => {
    expect(
      spanRange(work, {
        from: { chapterId: "c1", beatId: null },
        to: { chapterId: "c-gone", beatId: null },
      }),
    ).toBeNull();
  });
});

describe("spanCovers", () => {
  const wholeChapter: NarrativeSpan = {
    from: { chapterId: "c3", beatId: null },
    to: { chapterId: "c3", beatId: null },
  };

  it("covers every beat of a chapter it names as a whole", () => {
    expect(spanCovers(work, wholeChapter, { chapterId: "c3", beatId: "b5" })).toBe(
      true,
    );
  });

  it("does not bleed into the next chapter", () => {
    expect(spanCovers(work, wholeChapter, { chapterId: "c4", beatId: null })).toBe(
      false,
    );
  });

  it("treats an unresolvable point as not covered", () => {
    expect(
      spanCovers(work, wholeChapter, { chapterId: "c3", beatId: "b-gone" }),
    ).toBe(false);
  });
});

// --- plan tree --------------------------------------------------------------

describe("nodeNumber", () => {
  it("derives the outline number from depth and sibling position", () => {
    expect(nodeNumber(work, "n1")).toBe("1");
    expect(nodeNumber(work, "n2")).toBe("1.1");
    expect(nodeNumber(work, "n7")).toBe("1.1.1");
    expect(nodeNumber(work, "n3")).toBe("2");
    expect(nodeNumber(work, "n6")).toBe("3");
  });

  it("numbers each line independently", () => {
    expect(nodeNumber(work, "n5")).toBe("1");
    expect(nodeNumber(work, "n8")).toBe("2");
  });

  it("follows position, so reordering renumbers immediately", () => {
    const reordered = scoped({
      nodes: [
        node({ id: "a", position: 1 }),
        node({ id: "b", position: 0 }),
        node({ id: "b1", parentId: "b", position: 0 }),
      ],
    });
    expect(nodeNumber(reordered, "b")).toBe("1");
    expect(nodeNumber(reordered, "a")).toBe("2");
    expect(nodeNumber(reordered, "b1")).toBe("1.1");
  });

  it("returns an empty string for an unknown node", () => {
    expect(nodeNumber(work, "n-gone")).toBe("");
  });
});

describe("plan tree mutations", () => {
  it("inserts at the beginning, middle, and end while keeping positions contiguous", () => {
    const base = [node({ id: "a", position: 0 }), node({ id: "b", position: 1 })];
    const withMiddle = insertNodeAt(base, node({ id: "m" }), 1);
    expect(withMiddle.filter((item) => item.parentId === null).sort((a, b) => a.position - b.position).map((item) => item.id)).toEqual(["a", "m", "b"]);
    const withFirst = insertNodeAt(withMiddle, node({ id: "f" }), 0);
    const withLast = insertNodeAt(withFirst, node({ id: "z" }), 4);
    expect(withLast.filter((item) => item.parentId === null).sort((a, b) => a.position - b.position).map((item) => item.id)).toEqual(["f", "a", "m", "b", "z"]);
    expect(withLast.filter((item) => item.parentId === null).map((item) => item.position).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  it("moves within one sibling group without changing parentage", () => {
    const base = [
      node({ id: "a", position: 0 }),
      node({ id: "b", position: 1 }),
      node({ id: "c", position: 2 }),
      node({ id: "child", parentId: "a", position: 0 }),
    ];
    const moved = moveSiblingNode(base, "a", 3);
    expect(moved.filter((item) => item.parentId === null).sort((a, b) => a.position - b.position).map((item) => item.id)).toEqual(["b", "c", "a"]);
    expect(moved.find((item) => item.id === "child")?.parentId).toBe("a");
  });

  it("moves backward and keeps adjacent self slots as no-ops", () => {
    const base = [
      node({ id: "a", position: 0 }),
      node({ id: "b", position: 1 }),
      node({ id: "c", position: 2 }),
    ];
    const idsInOrder = (items: PlanNode[]) =>
      items
        .filter((item) => item.parentId === null)
        .sort((a, b) => a.position - b.position)
        .map((item) => item.id);

    expect(idsInOrder(moveSiblingNode(base, "c", 0))).toEqual(["c", "a", "b"]);
    expect(idsInOrder(moveSiblingNode(base, "b", 1))).toEqual(["a", "b", "c"]);
    expect(idsInOrder(moveSiblingNode(base, "b", 2))).toEqual(["a", "b", "c"]);
  });

  it("removes a whole subtree and closes only the affected sibling gap", () => {
    const base = [
      node({ id: "a", position: 0 }),
      node({ id: "a1", parentId: "a", position: 0 }),
      node({ id: "a2", parentId: "a", position: 1 }),
      node({ id: "b", position: 1 }),
      node({ id: "other", lineId: "l2", position: 0 }),
    ];
    const result = removeNodeSubtree(base, "a");
    expect([...result.removedIds].sort()).toEqual(["a", "a1", "a2"]);
    expect(result.nodes.find((item) => item.id === "b")?.position).toBe(0);
    expect(result.nodes.find((item) => item.id === "other")?.position).toBe(0);
  });
});

describe("derivedTextRefs", () => {
  it("lets a node's own places win outright", () => {
    const own = derivedTextRefs(work, "n8");
    expect(own.derived).toBe(false);
    expect(own.spans).toHaveLength(5);
  });

  it("keeps five scattered places separate rather than collapsing them", () => {
    const chapters = derivedTextRefs(work, "n8").spans.map(
      (span) => span.from.chapterId,
    );
    expect(chapters).toEqual(["c1", "c2", "c3", "c6", "c8"]);
  });

  it("returns the subtree union when the node names nothing itself", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid1", parentId: "parent", textRefs: [ref("r1", "c1")] }),
        node({ id: "kid2", parentId: "parent", position: 1, textRefs: [ref("r2", "c6")] }),
      ],
    });
    const derived = derivedTextRefs(tree, "parent");
    expect(derived.derived).toBe(true);
    expect(derived.spans.map((span) => span.from.chapterId)).toEqual(["c1", "c6"]);
  });

  it("merges runs that sit in adjacent chapters", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid1", parentId: "parent", textRefs: [ref("r1", "c3")] }),
        node({ id: "kid2", parentId: "parent", position: 1, textRefs: [ref("r2", "c4")] }),
      ],
    });
    const derived = derivedTextRefs(tree, "parent");
    expect(derived.spans).toHaveLength(1);
    expect(derived.spans[0].from.chapterId).toBe("c3");
    expect(derived.spans[0].to.chapterId).toBe("c4");
  });

  it("reports no places for a node whose subtree has none", () => {
    const unwritten = derivedTextRefs(work, "n6");
    expect(unwritten.spans).toEqual([]);
  });

  it("ignores places whose chapter is gone", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid", parentId: "parent", textRefs: [ref("r1", "c-gone")] }),
      ],
    });
    expect(derivedTextRefs(tree, "parent").spans).toEqual([]);
  });
});

describe("derivedTimeRange", () => {
  it("lets the node's own 对应时间 win", () => {
    expect(derivedTimeRange(work, "n1")).toEqual({
      derived: false,
      from: "t1",
      to: "t1",
    });
  });

  it("spans earliest to latest across the subtree", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid1", parentId: "parent", timePointId: "t4" }),
        node({ id: "kid2", parentId: "parent", position: 1, timePointId: "t1" }),
      ],
    });
    expect(derivedTimeRange(tree, "parent")).toEqual({
      derived: true,
      from: "t1",
      to: "t4",
    });
  });

  it("counts times set on individual places, not just on nodes", () => {
    const tree = scoped({
      nodes: [
        node({
          id: "parent",
          textRefs: [ref("r1", "c1", "c1", "t2"), ref("r2", "c6", "c6", "t5")],
        }),
      ],
    });
    expect(derivedTimeRange(tree, "parent")).toMatchObject({
      derived: true,
      from: "t2",
      to: "t5",
    });
  });

  it("returns null when nothing underneath is placed in story time", () => {
    const tree = scoped({
      nodes: [node({ id: "parent" }), node({ id: "kid", parentId: "parent" })],
    });
    expect(derivedTimeRange(tree, "parent")).toBeNull();
  });

  it("still places an unwritten node that has no 对应正文", () => {
    expect(derivedTimeRange(work, "n6")).toEqual({
      derived: false,
      from: "t5",
      to: "t5",
    });
  });

  it("compares an explicit node time with the detailed range underneath", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t2" }),
        node({ id: "kid1", parentId: "parent", timePointId: "t1" }),
        node({ id: "kid2", parentId: "parent", position: 1, timePointId: "t4" }),
      ],
    });

    expect(subtreeTimeRange(tree, "parent")).toEqual({
      derived: true,
      from: "t1",
      to: "t4",
    });
  });
});

describe("subtreeTimeOutsideOwn", () => {
  it("names each descendant and the time it holds, not just that one exists", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t2" }),
        node({ id: "kid1", parentId: "parent", title: "南市放火", timePointId: "t1" }),
        node({ id: "kid2", parentId: "parent", position: 1, title: "当众揭穿", timePointId: "t4" }),
      ],
    });

    expect(
      subtreeTimeOutsideOwn(tree, "parent").map((entry) => [
        entry.kind === "descendant" ? entry.node.title : "本节点",
        timeTitle(tree, entry.timePointId),
      ]),
    ).toEqual([
      ["南市放火", "入司夜"],
      ["当众揭穿", "南市火后"],
    ]);
    expect(subtreeTimeOutsideOwn(tree, "kid1")).toEqual([]);
  });

  it("names the grandchild that holds the time, not the child it sits under", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t2" }),
        node({ id: "child", parentId: "parent", title: "名册第三十七行", timePointId: "t2" }),
        node({ id: "grandchild", parentId: "child", title: "墨点是谁点的", timePointId: "t4" }),
      ],
    });

    expect(subtreeTimeOutsideOwn(tree, "parent")).toEqual([
      { kind: "descendant", node: tree.nodes[2], timePointId: "t4" },
    ]);
  });

  // 越界的不一定是子节点：一个节点自己的几处对应正文各带一个时间，
  // 就能和它自己的节点级对应时间对不上，这时没有子节点可指。
  it("blames the node's own places when there is no breakdown at all", () => {
    const trick = nodeById(work, "n8")!;
    expect(childrenOf(work, trick)).toEqual([]);
    expect(trick.timePointId).toBe("t5");

    expect(
      subtreeTimeOutsideOwn(work, "n8").map((entry) => [
        entry.kind === "self" ? entry.place : entry.node.title,
        timeTitle(work, entry.timePointId),
      ]),
    ).toEqual([
      [1, "入司夜"],
      [2, "名册被点"],
      [3, "青绫抵司"],
      [4, "南市火后"],
    ]);
  });

  it("says one node carrying the same time twice only once", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t2" }),
        node({
          id: "kid",
          parentId: "parent",
          title: "南市放火",
          timePointId: "t4",
          textRefs: [ref("r", "c4", "c4", "t4")],
        }),
      ],
    });

    expect(subtreeTimeOutsideOwn(tree, "parent")).toEqual([
      { kind: "descendant", node: tree.nodes[1], timePointId: "t4" },
    ]);
  });

  it("stays quiet while the node names no 对应时间 of its own", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid", parentId: "parent", timePointId: "t4" }),
      ],
    });

    expect(subtreeTimeOutsideOwn(tree, "parent")).toEqual([]);
  });

  // 「本节点的时间有没有被子节点认领」是另一条判定，语义还没定。这一版只换了
  // 返回形状——从「是否」换成「谁越界、越了什么」——所以什么时候出提示必须一字
  // 不差地钉在原来那个布尔值上：一个都不许多，一个都不许少。
  it("fires in exactly the cases the boolean it replaced did", () => {
    // 换形状之前的实现，原样留在这里当参照物。
    const differedBefore = (tree: Work, nodeId: string) => {
      const item = nodeById(tree, nodeId);
      if (!item?.timePointId) return false;
      const range = subtreeTimeRange(tree, nodeId);
      return (
        range !== null &&
        (range.from !== item.timePointId || range.to !== item.timePointId)
      );
    };

    // 时间池里混进一个文件夹和一个已失效的 id：两者都排不进故事顺序，
    // 旧实现靠 rankOf 把它们滤掉，新实现必须滤在同一处。
    const times = [null, "t0", "t2", "t5", "sf3", "已删掉的时刻"];
    const places = ["c1", "c3", "c6"];
    let seed = 20260825;
    const next = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };

    for (let round = 0; round < 300; round += 1) {
      const nodes: PlanNode[] = [];
      for (let index = 0; index < 1 + next(5); index += 1) {
        nodes.push(
          node({
            id: `r${round}-${index}`,
            // 父节点只往前指，所以树里不会长出环。
            parentId: index === 0 ? null : nodes[next(index)].id,
            position: index,
            timePointId: times[next(times.length)],
            textRefs: Array.from({ length: next(3) }, (_unused, place) =>
              ref(
                `r${round}-${index}-${place}`,
                places[next(places.length)],
                places[next(places.length)],
                times[next(times.length)],
              ),
            ),
          }),
        );
      }

      const tree = scoped({ nodes });
      nodes.forEach((item) => {
        expect([
          item.id,
          subtreeTimeOutsideOwn(tree, item.id).length > 0,
        ]).toEqual([item.id, differedBefore(tree, item.id)]);
      });
    }
  });
});

describe("timeAt", () => {
  const trick = work.nodes.find((item) => item.id === "n8")!;

  it("prefers the time set on that particular place", () => {
    expect(timeAt(work, trick, trick.textRefs[0])).toBe("t1");
  });

  it("falls back to the node's default when the place sets none", () => {
    expect(timeAt(work, trick, trick.textRefs[4])).toBe("t5");
  });

  it("climbs to the nearest ancestor that has one", () => {
    const leaf = work.nodes.find((item) => item.id === "n7")!;
    expect(leaf.timePointId).toBeNull();
    expect(timeAt(work, leaf, leaf.textRefs[0])).toBe("t2");
  });

  it("returns null when no ancestor is placed either", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent" }),
        node({ id: "kid", parentId: "parent", textRefs: [ref("r1", "c1")] }),
      ],
    });
    const kid = tree.nodes[1];
    expect(timeAt(tree, kid, kid.textRefs[0])).toBeNull();
  });
});

describe("outline helper projections", () => {
  it("names which descendant reaches outside a node's own span, and where", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", textRefs: [ref("own", "c2", "c3")] }),
        node({ id: "inside", parentId: "parent", title: "章内", textRefs: [ref("inside-ref", "c2")] }),
        node({ id: "outside", parentId: "parent", position: 1, title: "南市放火", textRefs: [ref("outside-ref", "c6")] }),
      ],
    });

    expect(
      subtreeOutsideOwn(tree, "parent").map((entry) => [
        entry.node.title,
        entry.spans.map((span) => spanLabel(tree, span)),
      ]),
    ).toEqual([["南市放火", ["第6章 对质"]]]);
  });

  it("names the grandchild that holds the ref, not the child it sits under", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", textRefs: [ref("own", "c1")] }),
        node({ id: "child", parentId: "parent", title: "名册第三十七行", textRefs: [ref("child-ref", "c1")] }),
        node({ id: "grandchild", parentId: "child", title: "墨点是谁点的", textRefs: [ref("gc-ref", "c2:b3")] }),
      ],
    });

    expect(
      subtreeOutsideOwn(tree, "parent").map((entry) => [
        entry.node.title,
        entry.spans.map((span) => spanLabel(tree, span)),
      ]),
    ).toEqual([["墨点是谁点的", ["第2章 名册 · 旧档"]]]);
  });

  it("keeps every outside span of one descendant on that descendant", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", textRefs: [ref("own", "c1")] }),
        node({
          id: "kid",
          parentId: "parent",
          title: "南市放火",
          textRefs: [ref("in", "c1"), ref("out1", "c4"), ref("out2", "c6")],
        }),
      ],
    });

    expect(
      subtreeOutsideOwn(tree, "parent").map((entry) => [
        entry.node.title,
        entry.spans.map((span) => spanLabel(tree, span)),
      ]),
    ).toEqual([["南市放火", ["第4章 南市", "第6章 对质"]]]);
  });

  it("returns the ordinal of the precise ref covering a point", () => {
    const nodeWithRefs = node({
      id: "multi",
      textRefs: [ref("r1", "c1"), ref("r2", "c3"), ref("r3", "c6")],
    });
    expect(refOrdinalAt(work, nodeWithRefs, { chapterId: "c3", beatId: null })).toEqual({ index: 2, total: 3 });
    expect(refOrdinalAt(work, nodeWithRefs, { chapterId: "c5", beatId: null })).toBeNull();
  });
});

describe("planNodesForChapter", () => {
  it("finds nodes attached at whole-chapter and at beat granularity", () => {
    const found = planNodesForChapter(work, "c3").map((item) => item.id);
    expect(found).toContain("n3");
    expect(found).toContain("n5");
  });

  it("finds a node whose span merely passes through the chapter", () => {
    expect(planNodesForChapter(work, "c4").map((item) => item.id)).toContain("n8");
  });

  it("returns an empty list for a chapter nothing points at", () => {
    expect(planNodesForChapter(work, "c-gone")).toEqual([]);
    expect(planNodesForChapter(work, "c7")).toEqual([]);
  });
});

// --- tensed projection ------------------------------------------------------

// --- the shared projection contract -----------------------------------------

// `contracts/projection-golden.json` 是投影语义的黄金用例表。后端
// `backend/tests/test_projection.py` 逐条读同一份文件——两侧共用一份用例、各跑
// 一遍，是「投影语义以 model.ts 为准、后端照抄」这句话唯一挡得住分叉的地方。
// 只有一个读者的合同挡不住任何东西。
//
// 用例表自带 `timeNodes` 与 `cards`，是自包含的，不跑在 fixture 的世界里：
// fixture 的时间线里没有 t7，而 t7 正是「树序先于 id 序」那条用例的全部内容。
// 拿 fixture 去跑它，跑的就是另一条时间线。

type GoldenExpected =
  | { state: "not-yet" | "ended" }
  | { state: "active"; text: string; as_of: string | null };

type GoldenContract = {
  /** 合同只钉住排序需要的字段；title / description 与投影无关。 */
  timeNodes: (Pick<TimeNode, "id" | "parentId" | "position" | "kind"> &
    Partial<Pick<TimeNode, "title" | "description">>)[];
  cards: Record<string, Tensed>;
  cases: {
    name: string;
    card: string;
    time: string | null;
    expected: GoldenExpected;
  }[];
  version_cases: {
    name: string;
    card: string;
    time: string | null;
    expected: { text: string; as_of: string | null };
  }[];
  /** 卡上的字段值（C2）：每个字段各自按那一刻取，同描述快照一套判法。 */
  field_cards: Record<string, Tensed & Fielded>;
  field_defs: Pick<FieldDef, "id" | "type">[];
  field_cases: { name: string; card: string; time: string | null; expected: Record<string, FieldValue> }[];
};

const golden = JSON.parse(goldenRaw) as GoldenContract;

/** 用例表描述的那条时间线，其余一律为空——投影只读 timeNodes。 */
const goldenWork: Work = {
  title: "projection-golden",
  packageName: "projection-golden",
  revision: 0,
  volumes: [],
  chapters: [],
  timeNodes: golden.timeNodes.map((node) => ({
    title: node.id,
    description: "",
    ...node,
  })),
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  cardCategories: [],
  materials: [],
  notes: [],
  noteFolders: [],
  writingRules: [],
  locks: [],
  revisions: [],
  context: [],
  candidates: [],
  analysis: [],
  thread: [],
};

/** 合同写 `as_of`（后端的词），TS 读 `asOf`。整份合同只有这一个词要翻译。 */
function asProjection(expected: GoldenExpected): Projection {
  return expected.state === "active"
    ? { state: "active", text: expected.text, asOf: expected.as_of }
    : { state: expected.state };
}

describe("projection golden contract", () => {
  it("carries cases for both projection shapes", () => {
    // 用例表清空之后，下面两组 it.each 会一起消失，而「一条测试都没有」和
    // 「测试全过」在报告里长得一模一样——这一条就是那个区别。
    // 下界钉在实际条数上，所以删掉一条也红，不是只有清空才红。
    expect(golden.cases.length).toBeGreaterThan(0);
    expect(golden.version_cases.length).toBeGreaterThan(0);
    expect(golden.cases.length).toBeGreaterThanOrEqual(20);
    expect(golden.version_cases.length).toBeGreaterThanOrEqual(2);
  });

  it("names only cards the contract defines", () => {
    // 用例点名一张不存在的卡时，失败信息该说「卡没了」，而不是让 project()
    // 拿着 undefined 去抛一句读不懂的话。
    const defined = Object.keys(golden.cards);
    [...golden.cases, ...golden.version_cases].forEach((entry) => {
      expect(defined, entry.name).toContain(entry.card);
    });
  });

  it.each(golden.cases)("project · $name", (entry) => {
    expect(project(goldenWork, golden.cards[entry.card], entry.time)).toEqual(
      asProjection(entry.expected),
    );
  });

  it.each(golden.version_cases)("versionAt · $name", (entry) => {
    expect(versionAt(goldenWork, golden.cards[entry.card], entry.time)).toEqual({
      text: entry.expected.text,
      asOf: entry.expected.as_of,
    });
  });

  it("carries the field value cases", () => {
    expect(golden.field_cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(golden.field_cases)("fieldValuesAt · $name", (entry) => {
    expect(fieldValuesAt(goldenWork, golden.field_cards[entry.card], golden.field_defs, entry.time)).toEqual(entry.expected);
  });
});

// 逐条投影语义已经在上面的黄金合同里跑过了。留在这里的只有合同够不到的两条：
// 一条钉的是「初始早于最早的那个时间点」——合同里的 range_from 从 t3 起，
// 不是最早的点，把 null 当成 rank 0 的实现照样能过；另一条走的是 fixture 里
// 真正的 Relation 对象，合同的 relation 卡没有 not-yet 那一半。
describe("project", () => {
  it("treats 初始 as earlier than every named time point", () => {
    const card = tensed({ existsFrom: "t0" });
    expect(project(work, card, null)).toEqual({ state: "not-yet" });
  });

  it("works the same for a relation as for a concept", () => {
    const relation = work.relations.find((item) => item.id === "rel1")!;
    expect(project(work, relation, "t1")).toEqual({ state: "not-yet" });
    expect(project(work, relation, "t4")).toMatchObject({
      text: relation.snapshots.t3,
      asOf: "t3",
    });
  });
});

describe("projectCard", () => {
  it("tells 找不到这张卡 apart from 此刻不成立", () => {
    expect(projectCard(work, "no-such-card", "t5")).toEqual({
      state: "missing",
      id: "no-such-card",
    });
    expect(projectCard(work, "k5", "t1")).toMatchObject({
      state: "not-yet",
      id: "k5",
      label: "程录事",
      kind: "concept",
    });
  });

  it("hands back the version in force, not the newest one", () => {
    const concept = work.concepts.find((item) => item.id === "k1")!;
    expect(projectCard(work, "k1", "t5")).toMatchObject({
      state: "active",
      text: concept.snapshots.t3,
      asOf: "t3",
    });
  });

  it("says nothing at all about a card that has not appeared", () => {
    // The absence *is* the spoiler guard: 查设定「程录事」 in 第一章 must not
    // come back with what he turns out to be.
    const answer = projectCard(work, "k5", "t1");
    expect(answer).not.toHaveProperty("text");
  });

  it("finds relations by id too, under the name the author reads", () => {
    expect(projectCard(work, "rel1", "t5")).toMatchObject({
      state: "active",
      kind: "relation",
      label: relationLabel(work, work.relations.find((r) => r.id === "rel1")!),
      // 作者 10-06：关系的 `type` 是分类（样例书里 rel1 未分类），线上的字「怀疑」在 `value`、进了 label。~~`type: "怀疑"`~~。
      type: "",
      asOf: "t5",
    });
  });

  it("agrees with project() exactly, since it is project() plus a lookup", () => {
    const concept = work.concepts.find((item) => item.id === "k3")!;
    ["t1", "t3", "t5", null].forEach((at) => {
      const direct = project(work, concept, at);
      const byId = projectCard(work, "k3", at);
      expect(byId).toMatchObject(direct);
    });
  });
});

describe("conceptText", () => {
  it("reads the 初始 description when no time point is selected", () => {
    const concept = work.concepts.find((item) => item.id === "k1")!;
    expect(conceptText(work, concept, null)).toBe(concept.description);
  });

  it("reads the snapshot saved at that time point", () => {
    const concept = work.concepts.find((item) => item.id === "k1")!;
    expect(conceptText(work, concept, "t3")).toBe(concept.snapshots.t3);
  });

  it("shows the 初始 description rather than nothing for a not-yet concept", () => {
    const concept = work.concepts.find((item) => item.id === "k5")!;
    expect(project(work, concept, "t1")).toEqual({ state: "not-yet" });
    expect(conceptText(work, concept, "t1")).toBe(concept.description);
  });
});

describe("relations", () => {
  it("finds a concept's relations from either end", () => {
    // rel1 是「沈砚 →怀疑→ 程录事」，两头都该找得到它。
    expect(relationsOf(work, "k1").map((card) => card.id)).toContain("rel1");
    expect(relationsOf(work, "k5").map((card) => card.id)).toContain("rel1");
  });

  it("finds both when a concept takes part in more than one", () => {
    // 沈砚 既怀疑程录事,又供职于巡夜司。
    expect(relationsOf(work, "k1")).toHaveLength(2);
  });

  it("finds nothing for a concept nobody is connected to", () => {
    // 北衙 是地点,fixture 里没有关系连着它。
    expect(relationsOf(work, "k4")).toEqual([]);
  });

  it("names a relation with its type, not just its two ends", () => {
    const relation = work.relations.find((card) => card.id === "rel1")!;
    // 「谁连着谁」没有信息量,「谁对谁怎么样」才有。
    expect(relationLabel(work, relation)).toBe("沈砚 →怀疑→ 程录事");
  });

  it("turns the arrow around when read from the other end", () => {
    const relation = work.relations.find((card) => card.id === "rel1")!;
    expect(relationFacing(work, relation, "k1")).toMatchObject({
      arrow: "→",
      otherTitle: "程录事",
    });
    expect(relationFacing(work, relation, "k5")).toMatchObject({
      arrow: "←",
      otherTitle: "沈砚",
    });
  });

  it("says so rather than throwing when one end has been deleted", () => {
    const orphaned = { ...work, concepts: work.concepts.filter((c) => c.id !== "k5") };
    const relation = work.relations.find((card) => card.id === "rel1")!;
    expect(relationLabel(orphaned, relation)).toContain("已失效的概念");
  });
});

describe("timeTitle", () => {
  it("calls the unbound layer 初始", () => {
    expect(timeTitle(work, null)).toBe("初始");
  });

  it("does not silently fall back for an unknown id", () => {
    expect(timeTitle(work, "t-gone")).toBe("未知时点");
  });
});

describe("timeline ordering", () => {
  it("reads story order straight off the tree, top to bottom", () => {
    expect(timePointsOf(work).map((point) => point.id)).toEqual([
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
    ]);
  });

  it("has exactly one ordering — no stored rank to fall out of sync", () => {
    const ranks = timePointsOf(work).map((point) => pointRank(work, point.id));
    expect(ranks).toEqual([0, 1, 2, 3, 4, 5]);
    expect(work.timeNodes.every((node) => !("sequence" in node))).toBe(true);
  });

  it("puts 初始 before every named point", () => {
    expect(pointRank(work, null)).toBe(Number.NEGATIVE_INFINITY);
    expect(pointRank(work, null)).toBeLessThan(pointRank(work, "t0"));
  });

  it("treats a point that no longer resolves as earliest rather than guessing", () => {
    expect(pointRank(work, "t-gone")).toBe(Number.NEGATIVE_INFINITY);
  });

  it("cannot express a group that skips over a point", () => {
    // 结构自带的不变式：文件夹装的就是它的子项，摊平后必然挨着。
    work.timeNodes
      .filter((node) => node.kind === "folder")
      .forEach((folder) => {
        const held = timeNodesInFolder(work, folder.id)
          .filter((node) => node.kind === "point")
          .map((node) => pointRank(work, node.id));
        if (held.length === 0) return;
        expect(held).toEqual(
          Array.from({ length: held.length }, (_, i) => held[0] + i),
        );
      });
  });

  it("allows an empty folder to sit in the tree as a placeholder", () => {
    const empty = work.timeNodes.find((node) => node.id === "sf4")!;
    expect(empty.kind).toBe("folder");
    expect(timeNodesInFolder(work, "sf4")).toEqual([]);
  });

  it("keeps nested folders and points interleaved in one order", () => {
    const flat = timeOrder(work).flat.map((row) => `${row.depth}:${row.node.id}`);
    expect(flat).toEqual([
      "0:sf1",
      "1:t0",
      "0:sf2",
      "1:t1",
      "1:t2",
      "1:sf3",
      "2:t3",
      "2:t4",
      "2:t5",
      "0:sf4",
    ]);
  });

  it("appends an orphaned node instead of dropping it from the order", () => {
    const orphaned = scoped({
      timeNodes: [
        ...work.timeNodes,
        {
          id: "t-orphan",
          parentId: "sf-gone",
          position: 0,
          kind: "point" as const,
          title: "孤儿",
          description: "",
        },
      ],
    });
    const ids = timePointsOf(orphaned).map((point) => point.id);
    expect(ids).toContain("t-orphan");
    expect(ids.at(-1)).toBe("t-orphan");
  });

  it("reorders story time when the author moves a folder", () => {
    // 把「入司之前」挪到最后，三年前就成了最晚的时刻——顺序完全由树给出。
    const moved = scoped({
      timeNodes: work.timeNodes.map((node) =>
        node.id === "sf1" ? { ...node, position: 9 } : node,
      ),
    });
    expect(timePointsOf(moved).map((point) => point.id)).toEqual([
      "t1",
      "t2",
      "t3",
      "t4",
      "t5",
      "t0",
    ]);
  });

  it("places the fixture's flashback earlier in story time than in narration", () => {
    const flashback = work.nodes.find((item) => item.id === "n5")!;
    const opening = work.nodes.find((item) => item.id === "n1")!;
    expect(seq(flashback.timePointId!)).toBeLessThan(seq(opening.timePointId!));
    expect(
      narrativeIndex(work, flashback.textRefs[0].from),
    ).toBeGreaterThan(narrativeIndex(work, opening.textRefs[0].from));
  });
});

// --- current story time -----------------------------------------------------

const at = (chapterId: string, beatId: string | null = null) => ({
  chapterId,
  beatId,
});

/** A minimal book so a tier can be exercised without fixture noise. */
function book(chapters: Chapter[], nodes: PlanNode[]): Work {
  return scoped({ volumes: [volume("v1")], chapters, nodes });
}

describe("currentStoryTime · explicit", () => {
  it("takes the time marked on a covering 对应正文", () => {
    const result = currentStoryTime(work, at("c3"));
    expect(result).toMatchObject({ id: "t3", tier: "explicit" });
    expect(result.source).toContain("计划节点");
  });

  it("lets a beat-level mark win over the chapter-level one", () => {
    // 第三章整体发生在「青绫抵司」，但「未拆的信」这一节拍是三年前的回忆。
    expect(currentStoryTime(work, at("c3")).id).toBe("t3");
    expect(currentStoryTime(work, at("c3", "b5"))).toMatchObject({
      id: "t0",
      tier: "explicit",
    });
  });

  it("does not treat beat-vs-chapter disagreement as a conflict", () => {
    expect(currentStoryTime(work, at("c3", "b5")).conflicts).toBeUndefined();
  });

  it("falls back to the chapter's own pin when no covering ref is marked", () => {
    const result = currentStoryTime(work, at("c2"));
    expect(result).toMatchObject({ id: "t2", tier: "explicit" });
    expect(result.source).toBe("本章钉住的时间点");
  });
});

describe("spanMention", () => {
  // 整个标签进一对括号。只测带节拍的那种不够——同一句话里两种 span 会长相
  // 不一致，所以「只到章的」单写一条。
  it("brackets the whole label, beat and all", () => {
    expect(spanMention(work, { from: at("c2", "b3"), to: at("c2", "b3") })).toBe(
      "「第2章 名册 · 旧档」",
    );
  });

  it("brackets a span that stops at the chapter", () => {
    expect(spanMention(work, { from: at("c1"), to: at("c1") })).toBe(
      "「第1章 入司」",
    );
  });

  // 一处地方点一次名，所以跨段的区间也是一对括号，不是两对。
  it("keeps a range inside one pair of brackets, not two", () => {
    expect(spanMention(work, { from: at("c2"), to: at("c4") })).toBe(
      "「第2章 名册 – 第4章 南市」",
    );
  });

  // 标签自己占一个元素，边界是版面给的；句子里没有版面，才需要「」。这条守的
  // 是那一半没有跟着动——包括它 · 两边的空格。
  it("leaves spanLabel bare, spaces and all", () => {
    expect(spanLabel(work, { from: at("c2", "b3"), to: at("c2", "b3") })).toBe(
      "第2章 名册 · 旧档",
    );
  });
});

describe("nodeMention", () => {
  // 两条各守一件事：删掉编号只有前一条红，删掉「」只有后一条红。并成一句
  // 「整串相等」的话，两种改法红在同一处，就说不清守住的是哪一件。
  it("opens with the outline number the tree shows", () => {
    expect(nodeMention(work, "n4")).toMatch(/^2\.1/);
  });

  it("brackets the author's own title", () => {
    expect(nodeMention(work, "n4")).toContain("「南市放火」");
  });

  // 标签自己占一个元素，边界是版面给的；句子里没有版面，才需要「」。
  it("stays out of nodeLabel, which is a label and not a sentence", () => {
    expect(nodeLabel(work, "n4")).toBe("2.1 南市放火");
  });
});

describe("currentStoryTime · inherited", () => {
  it("uses the owning node when the place itself is unmarked", () => {
    const scene = book(
      [chapter({ id: "cx", timePointId: null })],
      [node({ id: "nx", timePointId: "t2", textRefs: [ref("rx", "cx")] })],
    );
    const result = currentStoryTime(scene, at("cx"));
    expect(result).toMatchObject({ id: "t2", tier: "inherited" });
    // 这句是给作者读的，所以点名走 nodeMention：编号在外，名字加「」。
    expect(result.source).toBe("继承自计划节点 1「节点 nx」");
  });

  it("walks up to the nearest marked ancestor", () => {
    const scene = book(
      [chapter({ id: "cx", timePointId: null })],
      [
        node({ id: "root", timePointId: "t4" }),
        node({ id: "mid", parentId: "root", timePointId: null }),
        node({
          id: "leaf",
          parentId: "mid",
          timePointId: null,
          textRefs: [ref("rx", "cx")],
        }),
      ],
    );
    expect(currentStoryTime(scene, at("cx"))).toMatchObject({
      id: "t4",
      tier: "inherited",
    });
  });
});

describe("正文关联索引", () => {
  it("整章、节拍、反向跨章和失效引用都按原来的节点次序，与逐条判定一致", () => {
    const chapters = Array.from({ length: 9 }, (_, i) =>
      chapter({ id: "x" + i, beats: [beat({ id: "a" + i }), beat({ id: "b" + i, position: 1 })] }),
    );
    const nodes = [
      node({ id: "later", textRefs: [ref("r1", "x7:b7", "x3:b3"), ref("r2", "x5")] }),
      node({ id: "whole", textRefs: [ref("r3", "x0", "x8")] }),
      node({ id: "earlier", textRefs: [ref("r4", "x1", "x4:a4"), ref("r5", "x6:b6")] }),
      node({ id: "missing", textRefs: [ref("r6", "x2", "gone")] }),
    ];
    for (const scene of [book(chapters, nodes), book([...chapters].reverse(), nodes)]) {
      for (const ch of chapters) {
        const points = [at(ch.id), ...ch.beats.map((b) => at(ch.id, b.id))];
        const matching = (point: ReturnType<typeof at>) =>
          nodes.filter((n) => n.textRefs.some((r) => spanCovers(scene, r, point)));
        for (const point of points) expect(planNodesAt(scene, point)).toEqual(matching(point));
        expect(planNodesForChapter(scene, ch.id)).toEqual(nodes.filter((n) => points.some((point) => matching(point).includes(n))));
      }
      expect(planNodesAt(scene, at("gone"))).toEqual([]);
    }
  });

  it("末章沿用上一章的时间，解析时不会在每个节拍重新读取所有节点的关联", () => {
    const chapters = Array.from({ length: 48 }, (_, i) => chapter({ id: "c" + i, beats: [beat({ id: "b" + i })] }));
    let reads = 0;
    const nodes = chapters.slice(0, -1).map((ch) => {
      const entry = node({ id: "n" + ch.id, textRefs: [ref("r" + ch.id, ch.id, ch.id, "t3")] });
      return { ...entry, get textRefs() { reads++; return entry.textRefs; } };
    });
    const scene = book(chapters, nodes);
    expect(currentStoryTime(scene, at("c47"))).toMatchObject({ tier: "carried", id: "t3" });
    expect(reads).toBeLessThanOrEqual(nodes.length * 2);
  });
});

describe("currentStoryTime · carried", () => {
  it("carries the previous position's time forward in narrative order", () => {
    // 第五章没有任何标注，沿叙述顺序继承第四章。
    const result = currentStoryTime(work, at("c5"));
    expect(result).toMatchObject({ id: "t3", tier: "carried" });
    expect(result.source).toContain("沿用");
  });

  it("names the position it carried from", () => {
    // 「沿用X」是屏幕上一整句话，旁边没有号可借，所以 X 自己带号
    // （`buildCarriedTable` 走 `chapterLabel`）。写死「第4章 南市」不写
    // `` `沿用${fourth.title}` ``：拿被测代码同一个字段去拼期望值，等于两边一起
    // 错也不会红。
    expect(currentStoryTime(work, at("c5")).source).toBe("沿用第4章 南市");
  });

  it("keeps carrying across several unmarked chapters", () => {
    expect(currentStoryTime(work, at("c7")).tier).toBe("carried");
  });

  it("does not carry backwards into positions before the first mark", () => {
    const scene = book(
      [
        chapter({ id: "c-early", timePointId: null }),
        chapter({ id: "c-late", timePointId: null }),
      ],
      [node({ id: "nx", timePointId: "t3", textRefs: [ref("rx", "c-late")] })],
    );
    expect(currentStoryTime(scene, at("c-early")).tier).toBe("initial");
    expect(currentStoryTime(scene, at("c-late")).id).toBe("t3");
  });
});

describe("currentStoryTime · initial", () => {
  it("reports that nothing is marked rather than inventing a time", () => {
    const scene = book([chapter({ id: "cx", timePointId: null })], []);
    expect(currentStoryTime(scene, at("cx"))).toMatchObject({
      id: null,
      tier: "initial",
      source: "全书尚未标注时间",
    });
  });

  it("stays at initial for a position that no longer resolves", () => {
    expect(currentStoryTime(work, at("c-gone")).tier).toBe("initial");
  });
});

describe("currentStoryTime · conflict", () => {
  const clashing = () =>
    book(
      [chapter({ id: "cx", timePointId: null })],
      [
        node({
          id: "main",
          lineId: "l1",
          textRefs: [ref("r1", "cx", "cx", "t2")],
        }),
        node({
          id: "side",
          lineId: "l2",
          textRefs: [ref("r2", "cx", "cx", "t4")],
        }),
      ],
    );

  it("skips the explicit tier instead of picking a winner", () => {
    expect(currentStoryTime(clashing(), at("cx")).tier).not.toBe("explicit");
  });

  it("hands back every competing mark with its source", () => {
    const conflicts = currentStoryTime(clashing(), at("cx")).conflicts!;
    expect(conflicts.map((item) => item.timePointId).sort()).toEqual([
      "t2",
      "t4",
    ]);
    expect(conflicts.map((item) => item.nodeId).sort()).toEqual([
      "main",
      "side",
    ]);
  });

  it("says the marks disagree rather than that nothing is marked", () => {
    expect(currentStoryTime(clashing(), at("cx")).source).toBe(
      "此处标注互相矛盾",
    );
  });
});

describe("currentStoryTime · override", () => {
  it("wins over every derived tier and says it does not persist", () => {
    const result = currentStoryTime(work, at("c3"), "t1");
    expect(result).toMatchObject({ id: "t1", tier: "override" });
    expect(result.source).toContain("不写回作品");
  });

  it("treats null as an explicit choice of 初始, not as absence", () => {
    expect(currentStoryTime(work, at("c3"), null)).toMatchObject({
      id: null,
      title: "初始",
      tier: "override",
    });
    expect(currentStoryTime(work, at("c3"), undefined).tier).toBe("explicit");
  });
});

// --- timeline tree edits ----------------------------------------------------

function tnode(overrides: Partial<TimeNode> & { id: string }): TimeNode {
  return {
    parentId: null,
    position: 0,
    kind: "point",
    title: `时刻 ${overrides.id}`,
    description: "",
    ...overrides,
  };
}

const treeOf = (nodes: TimeNode[]) =>
  timeOrder(scoped({ timeNodes: nodes })).flat.map(
    (row) => `${row.depth}:${row.node.id}`,
  );

describe("moveTimeNode", () => {
  const base = () => [
    tnode({ id: "f1", kind: "folder", position: 0 }),
    tnode({ id: "a", parentId: "f1", position: 0 }),
    tnode({ id: "b", position: 1 }),
  ];

  it("moves a point into a folder and story order follows", () => {
    const moved = moveTimeNode(base(), "b", "f1", 1);
    expect(treeOf(moved)).toEqual(["0:f1", "1:a", "1:b"]);
  });

  it("moves a point back out of a folder", () => {
    const inside = moveTimeNode(base(), "b", "f1", 1);
    const out = moveTimeNode(inside, "b", null, 1);
    expect(treeOf(out)).toEqual(["0:f1", "1:a", "0:b"]);
  });

  it("carries the whole subtree when a folder moves", () => {
    const nodes = [
      ...base(),
      tnode({ id: "f2", kind: "folder", position: 2 }),
    ];
    const moved = moveTimeNode(nodes, "f1", "f2", 0);
    expect(treeOf(moved)).toEqual(["0:b", "0:f2", "1:f1", "2:a"]);
  });

  it("refuses to drop a folder inside its own subtree", () => {
    const nodes = [
      tnode({ id: "outer", kind: "folder", position: 0 }),
      tnode({ id: "inner", kind: "folder", parentId: "outer", position: 0 }),
    ];
    expect(treeOf(moveTimeNode(nodes, "outer", "inner", 0))).toEqual(
      treeOf(nodes),
    );
  });

  it("refuses to nest anything under a point", () => {
    const nodes = base();
    expect(treeOf(moveTimeNode(nodes, "b", "a", 0))).toEqual(treeOf(nodes));
  });

  it("leaves sibling positions contiguous from zero", () => {
    const moved = moveTimeNode(base(), "b", "f1", 0);
    const inside = moved
      .filter((node) => node.parentId === "f1")
      .sort((a, b) => a.position - b.position);
    expect(inside.map((node) => node.position)).toEqual([0, 1]);
  });
});

describe("dissolveTimeFolder", () => {
  it("keeps the contents in place and only drops the grouping", () => {
    const nodes = [
      tnode({ id: "before", position: 0 }),
      tnode({ id: "f1", kind: "folder", position: 1 }),
      tnode({ id: "a", parentId: "f1", position: 0 }),
      tnode({ id: "b", parentId: "f1", position: 1 }),
      tnode({ id: "after", position: 2 }),
    ];
    expect(treeOf(dissolveTimeFolder(nodes, "f1"))).toEqual([
      "0:before",
      "0:a",
      "0:b",
      "0:after",
    ]);
  });

  it("does not touch a point", () => {
    const nodes = [tnode({ id: "a" })];
    expect(dissolveTimeFolder(nodes, "a")).toEqual(nodes);
  });
});

/*
  H 单：撤回「时间分组解散」。解散再放回，层级、先后、名字和说明都和解散之前一样（后端 `POST /time-nodes/{id}/regroup` 同一件事）；前提不满足
  原样交回，会话那一层就不发请求。
*/
describe("regroupTimeFolder", () => {
  const nested = () => [
    tnode({ id: "before", position: 0 }),
    tnode({ id: "outer", kind: "folder", position: 1 }),
    tnode({ id: "x", parentId: "outer", position: 0 }),
    tnode({ id: "f1", kind: "folder", parentId: "outer", position: 1, title: "卷一", description: "夜试那几天。" }),
    tnode({ id: "a", parentId: "f1", position: 0 }),
    tnode({ id: "b", parentId: "f1", position: 1 }),
    tnode({ id: "y", parentId: "outer", position: 2 }),
    tnode({ id: "after", position: 2 }),
  ];
  const spec = { folderId: "f1", parentId: "outer", position: 1, title: "卷一", description: "夜试那几天。", childIds: ["a", "b"] };
  const sorted = (nodes: readonly TimeNode[]) => [...nodes].sort((p, q) => p.id.localeCompare(q.id));

  it("puts the folder back where it was, with its children in order (dissolve, then regroup = before)", () => {
    const dissolved = dissolveTimeFolder(nested(), "f1");
    expect(treeOf(dissolved)).toEqual(["0:before", "0:outer", "1:x", "1:a", "1:b", "1:y", "0:after"]);
    const back = regroupTimeFolder(dissolved, spec);
    expect(treeOf(back)).toEqual(["0:before", "0:outer", "1:x", "1:f1", "2:a", "2:b", "1:y", "0:after"]);
    expect(sorted(back)).toEqual(sorted(nested()));
  });

  it("at the top level too", () => {
    const top = [
      tnode({ id: "f1", kind: "folder", position: 0, title: "卷一" }),
      tnode({ id: "a", parentId: "f1", position: 0 }),
      tnode({ id: "b", position: 1 }),
    ];
    const back = regroupTimeFolder(dissolveTimeFolder(top, "f1"), { ...spec, parentId: null, position: 0, description: "", childIds: ["a"] });
    expect(sorted(back)).toEqual(sorted(top));
  });

  it("hands the nodes back untouched when the children moved on or the id is taken", () => {
    const dissolved = dissolveTimeFolder(nested(), "f1");
    // 先后变了（b 挪到 a 前面）。
    const swapped = dissolved.map((item) =>
      item.id === "a" ? { ...item, position: 2 } : item.id === "b" ? { ...item, position: 1 } : item,
    );
    expect(regroupTimeFolder(swapped, spec)).toEqual(swapped);
    // 不从那一格起（前面又插了一个）。
    expect(regroupTimeFolder(dissolved, { ...spec, position: 0 })).toEqual(dissolved);
    // 那个 id 已经有了。
    expect(regroupTimeFolder(nested(), spec)).toEqual(nested());
  });
});

describe("removeTimeSubtree", () => {
  it("takes the whole subtree when a folder goes", () => {
    const nodes = [
      tnode({ id: "f1", kind: "folder", position: 0 }),
      tnode({ id: "a", parentId: "f1", position: 0 }),
      tnode({ id: "b", position: 1 }),
    ];
    expect(treeOf(removeTimeSubtree(nodes, "f1"))).toEqual(["0:b"]);
  });
});

describe("timePointUsage", () => {
  it("counts every kind of reference the author would lose", () => {
    // t3 在 fixture 里被计划节点、对应正文、章节钉住和设定快照同时引用。
    const usage = timePointUsage(work, "t3");
    expect(usage.nodes).toBeGreaterThan(0);
    expect(usage.textRefs).toBeGreaterThan(0);
    expect(usage.chapters).toBeGreaterThan(0);
    expect(usage.snapshots).toBeGreaterThan(0);
  });

  it("reports zero for a point nothing points at", () => {
    expect(timePointUsage(work, "t-gone")).toEqual({
      nodes: 0,
      textRefs: 0,
      chapters: 0,
      snapshots: 0,
      // 卡在这一刻写的字段值（EXP-BATCH4 B1）：几张卡、几格。
      valueCards: 0,
      values: 0,
      bounds: 0,
    });
  });

  /**
   * 确认框（`timePointUsage`）和删除之后的对账（`session.tsx` 的 `clearedAccount`）数的是同一份：
   * `timeDeleteAccount`。青绫抵司上：快照 k1 / k3 / rel1，登场 k5 / rel1——rel1 两样都占，并起来就是
   * 删除真正清掉的那 4 张卡（服务端 `cleared.cards` 的形状）。
   */
  it("counts the cards a deletion clears the way the reconciliation does: snapshots and 登场 / 退场 ends", () => {
    const account = timeDeleteAccount(work, new Set(["t3"]));
    expect(account.snapshotCards).toEqual(["concept:k1", "concept:k3", "relation:rel1"]);
    expect(account.boundCards).toEqual(["concept:k5", "relation:rel1"]);
    expect(account.cards).toEqual([
      "concept:k1",
      "concept:k3",
      "concept:k5",
      "relation:rel1",
    ]);
    expect(timePointUsage(work, "t3")).toMatchObject({ snapshots: 3, bounds: 2 });
  });
});

// --- what happens to a card at a moment -------------------------------------

describe("cards at a moment", () => {
  const cards = (
    parts: Partial<Pick<Work, "concepts" | "relations">>,
  ): Work => scoped({ concepts: [], relations: [], ...parts });

  const concept = (id: string, overrides: Partial<Tensed>) => ({
    aliases: [],
    fieldValues: {},
    ...tensed(overrides),
    id,
    title: `设定 ${id}`,
    type: "人物",
  });

  it("lists a card at its 登场时间 and nowhere else", () => {
    const scene = cards({
      concepts: [concept("k", { existsFrom: "t3" })],
    });
    expect(cardsAppearingAt(scene, "t3").map((card) => card.id)).toEqual(["k"]);
    expect(cardsAppearingAt(scene, "t4")).toEqual([]);
  });

  it("lists a card at its 退场时间, the last moment it still stands", () => {
    const scene = cards({
      concepts: [concept("k", { existsUntil: "t4" })],
    });
    expect(project(scene, scene.concepts[0], "t4")).toMatchObject({
      state: "active",
    });
    expect(cardsEndingAt(scene, "t4").map((card) => card.id)).toEqual(["k"]);
    expect(cardsEndingAt(scene, "t5")).toEqual([]);
  });

  it("says nothing came before a card that appears here", () => {
    const scene = cards({
      concepts: [concept("k", { existsFrom: "t3", snapshots: { t3: "开场" } })],
    });
    expect(cardsAppearingAt(scene, "t3")[0]).toMatchObject({
      before: null,
      after: "开场",
    });
  });

  it("hands an ending card the words it ends on, inherited or its own", () => {
    const scene = cards({
      concepts: [
        concept("inherit", { existsUntil: "t4", snapshots: { t1: "旧话" } }),
        concept("own", { existsUntil: "t4", snapshots: { t4: "末话" } }),
      ],
    });
    const ending = cardsEndingAt(scene, "t4");
    expect(ending.map((card) => card.after)).toEqual(["旧话", "末话"]);
  });

  it("keeps the three queries the same shape, relations included", () => {
    const relation = {
      aliases: [],
      fieldValues: {},
      ...tensed({ existsFrom: "t3", existsUntil: "t4", snapshots: { t4: "改" } }),
      id: "rel",
      aId: "k1",
      bId: "k5",
      type: "",
      value: "怀疑",
      directed: true,
    };
    const scene = cards({ relations: [relation] });

    const shape = (card: { id: string; label: string; kind: string }) => ({
      id: card.id,
      label: card.label,
      kind: card.kind,
    });
    const expected = {
      id: "rel",
      label: relationLabel(scene, relation),
      kind: "relation",
    };
    expect(shape(cardsAppearingAt(scene, "t3")[0])).toEqual(expected);
    expect(shape(cardsChangingAt(scene, "t4")[0])).toEqual(expected);
    expect(shape(cardsEndingAt(scene, "t4")[0])).toEqual(expected);
  });

  it("does not call a card changing at a moment it cannot be read at", () => {
    // t1 上有一份版本，但卡从 t3 才登场：那一版此刻读不到，就不算「此刻在变」。
    const scene = cards({
      concepts: [concept("k", { existsFrom: "t3", snapshots: { t1: "早写的" } })],
    });
    expect(cardsChangingAt(scene, "t1")).toEqual([]);

    // 放宽登场时间，同一份数据立刻又算在变了。
    const widened = cards({
      concepts: [concept("k", { existsFrom: "t1", snapshots: { t1: "早写的" } })],
    });
    expect(cardsChangingAt(widened, "t1").map((card) => card.id)).toEqual(["k"]);
  });

  it("still reports what a change replaces", () => {
    // 既有行为不能因为拆出共用遍历而变样。
    const changing = cardsChangingAt(work, "t3");
    expect(changing.find((card) => card.id === "k1")).toMatchObject({
      kind: "concept",
      before: work.concepts.find((card) => card.id === "k1")!.description,
      after: work.concepts.find((card) => card.id === "k1")!.snapshots.t3,
    });
  });
});

// --- versions outside the existence range -----------------------------------

describe("narrowing the existence range", () => {
  // 作者把卡从 t0-t3 收成 t1-t2：落在两端外的版本读不到，但一个字都没删。
  const wide = tensed({
    description: "初始描述",
    snapshots: { t0: "最早", t1: "登场那一刻", t2: "退场那一刻", t3: "最晚" },
    existsFrom: "t0",
    existsUntil: "t3",
  });
  const narrow = { ...wide, existsFrom: "t1", existsUntil: "t2" };

  it("silences the versions that fall outside, and gives them back on widening", () => {
    // 收窄前：两端的版本都读得到。
    expect(project(work, wide, "t0")).toMatchObject({ text: "最早", asOf: "t0" });
    expect(project(work, wide, "t3")).toMatchObject({ text: "最晚", asOf: "t3" });

    // 收窄后：t0 那一版不再是任何时刻的答案，t3 那一版也是。
    expect(versionAt(work, narrow, "t0")).toEqual({
      text: "初始描述",
      asOf: null,
    });
    expect(versionAt(work, narrow, "t1")).toEqual({
      text: "登场那一刻",
      asOf: "t1",
    });
    expect(versionAt(work, narrow, "t3")).toEqual({
      text: "退场那一刻",
      asOf: "t2",
    });

    // 但没被删：数据原样在卡上，这正是「放宽就回来」能成立的原因。
    expect(narrow.snapshots).toEqual(wide.snapshots);

    // 放宽回去：不用做任何恢复动作，它们自己回来。
    const widened = { ...narrow, existsFrom: "t0", existsUntil: "t3" };
    expect(project(work, widened, "t0")).toMatchObject({
      text: "最早",
      asOf: "t0",
    });
    expect(project(work, widened, "t3")).toMatchObject({
      text: "最晚",
      asOf: "t3",
    });
  });

  // 端点在内、版本全被压住时回落初始、初始本身不受区间影响——这三条已经
  // 是黄金合同的 narrow / only_outside / initial_only。这里只剩合同没有的：
  // wide 那一侧的读数、放宽之后自己回来，以及 standingAt 与 project 同源。

  it("asks the same range question `project` asks", () => {
    // ⑫ 的判据就是 project 的状态，不是另一套区间比较。
    ["t0", "t1", "t2", "t3", "t4", "t5"].forEach((id) => {
      expect(standingAt(work, narrow, id)).toBe(project(work, narrow, id).state);
    });
  });
});

// --- which plan node the caret belongs to -----------------------------------

describe("planNodeAtCaret", () => {
  it("names the node the time was taken from", () => {
    // 第三章由 n8 的 ref-n8-3 标着，推导时记下的来源就是它。
    expect(currentStoryTime(work, at("c3")).sourceNodeId).toBe("n8");
    expect(planNodeAtCaret(work, at("c3"))).toEqual({
      kind: "one",
      nodeId: "n8",
    });
  });

  it("hands back every competing node when the marks disagree", () => {
    const scene = book(
      [chapter({ id: "cx", timePointId: null })],
      [
        node({ id: "main", lineId: "l1", textRefs: [ref("r1", "cx", "cx", "t2")] }),
        node({ id: "side", lineId: "l2", textRefs: [ref("r2", "cx", "cx", "t4")] }),
      ],
    );
    expect(planNodeAtCaret(scene, at("cx"))).toEqual({
      kind: "several",
      choices: [
        { nodeId: "main", timePointId: "t2" },
        { nodeId: "side", timePointId: "t4" },
      ],
    });
  });

  it("does not ask when one node contradicts only itself", () => {
    // 同一个节点标了两处不同的时间：矛盾的是时间，不是「归哪个节点」。
    const scene = book(
      [chapter({ id: "cx", timePointId: null })],
      [
        node({
          id: "solo",
          textRefs: [ref("r1", "cx", "cx", "t2"), ref("r2", "cx", "cx", "t4")],
        }),
      ],
    );
    expect(planNodeAtCaret(scene, at("cx"))).toEqual({
      kind: "one",
      nodeId: "solo",
    });
  });

  it("answers nothing rather than guessing when no node covers the caret", () => {
    const scene = book([chapter({ id: "cx", timePointId: "t1" })], []);
    expect(planNodeAtCaret(scene, at("cx"))).toEqual({ kind: "none" });
  });

  it("ignores a time carried forward, which names no node of its own", () => {
    // 沿用上一处的时间说明「这里」本身没有节点覆盖。
    const scene = book(
      [chapter({ id: "c-first" }), chapter({ id: "c-later" })],
      [node({ id: "only", textRefs: [ref("r1", "c-first", "c-first", "t1")] })],
    );
    expect(currentStoryTime(scene, at("c-later")).tier).toBe("carried");
    expect(planNodeAtCaret(scene, at("c-later"))).toEqual({ kind: "none" });
  });
});

// ---------------------------------------------------------------------------
// normalizeChapterTitle
// ---------------------------------------------------------------------------

/**
 * 章名进系统之前先把「第X章/回/节/话/篇/部/集」那一截剥掉。作者 2026-09-10 的
 * 裁决是号归系统按位置算，章名里再写一个就是两个号。
 * 剥是**不出声**的：不提示、不拦，作者照写，系统照剥。
 *
 * 这些条不是随手挑的，一条挡一件事：
 *
 *  - 中文数字和阿拉伯数字都得认，编号单位则有 `章回节话篇部集` 七种。
 *  - 单位后必须有空白、标点或行尾；「第三节课」里的「节」是名字，不能静默吃掉。
 *  - 号和名字之间那一截分隔符不止空格：全角空格、`·`、`：`、`.`、全角横杠 `－` 都
 *    出现过。
 *  - **本来就没写号的章名，一个字都不能动。** 这一条是反着来的闸：剥的规则一旦写宽
 *    （比如 `^第.+?章`），「第一个不重要的章节」这种名字会被吃掉半句，而且不出声。
 *  - 剥完是空串是**合法结果**，不在这一层兜底成「未命名」：这里只负责剥，空的怎么办
 *    由调用方定（`session.tsx` 的 `renameChapter` 是直接 `return`，一个请求都不发）。
 *
 * 后面六条是 2026-09-10 和后端对跑出来的分歧，一条一个字符：
 *
 *  - 「万」不在数字集里，「第一万章」整条留在名字里。长篇写得到这个号。
 *  - 号里面允许有空白（`第\s*…\s*章`），作者敲「第 三 章」也得剥。
 *  - 分隔符集缺全角横杠 `－`（U+FF0D），「第三章－南市」会剩下「－南市」。
 *  - 另三条（TAB、`tavern`、`t恤`）反过来：**这边本来就对**，红的是后端——它把分隔
 *    符集里的 `\t` 写成了字面的反斜杠加字母 t，于是真 TAB 漏掉、`t恤` 被剥成「恤」。
 *    钉在这里是为了后端修好之后，两边确实落在同一个答案上。
 *
 * 同一份规则在 `backend/` 还有一份，两边的用例表是 `contracts/chapter-title-cases.json`。
 * 上面这些条和那张表**不是同一份**：~~那张表手工核过一遍，两边对得上。~~ 那张表照不
 * 出分歧——十三条输入对跑岔了六条，而表里那九条两边都过。那轮扩到十五条；七种
 * 单位与词内边界这一轮再扩到三十二条，
 * ~~但仍然**没有任何测试在读它**，真正照着表跑是后面另一单的事。在那之前，两边对得上
 * 靠的是人核过一次：改这里不会惊动后端，改那张表也不会惊动这里。~~
 *
 * **表现在有人读了**：底下那个「合同用例表」describe 遍历它跑，一条不落（下面这一族
 * 手写的十一条只覆盖「章」单位的代表形状；三十二条合同表才覆盖七种单位、词内边界、
 * 全角字符与首尾空白。两族并存不是重复：
 * **手写这一族每条带一句为什么，是给人读的；读表那一族是闸门**，be 往表里加一行，
 * 这边自动跟着跑。
 */
describe("normalizeChapterTitle", () => {
  it("中文数字写的号，连它后面那个空格一起剥掉", () => {
    expect(normalizeChapterTitle("第三章 青绫纸")).toBe("青绫纸");
  });

  it("阿拉伯数字写的号一样剥，分隔符是间隔号也认得", () => {
    expect(normalizeChapterTitle("第3章·南市")).toBe("南市");
  });

  it("两位数的号 + 全角空格", () => {
    expect(normalizeChapterTitle("第十一章　火班")).toBe("火班");
  });

  it("本来就没写号的章名，一个字都不动", () => {
    expect(normalizeChapterTitle("青绫纸")).toBe("青绫纸");
  });

  it("整条标题就是一个号，剥完是空串——空串是合法结果，不在这一层兜底", () => {
    expect(normalizeChapterTitle("第三章")).toBe("");
  });

  it("号里有「万」——长篇写得到，数字集里少一个字它就整条留下", () => {
    expect(normalizeChapterTitle("第一万章 名册")).toBe("名册");
  });

  it("号里面自己带空格：「第 三 章」照剥", () => {
    expect(normalizeChapterTitle("第 三 章 青绫纸")).toBe("青绫纸");
  });

  it("分隔符是全角横杠 －（U+FF0D），不是半角那个", () => {
    expect(normalizeChapterTitle("第三章－南市")).toBe("南市");
  });

  it("分隔符是真 TAB", () => {
    expect(normalizeChapterTitle("第三章\t火班")).toBe("火班");
  });

  // 下面两条守的是**不该剥的**：分隔符集里有 `t` 的话，「tavern」会被剥成
  // 「avern」、「t恤」会被剥成「恤」——名字被吃掉一个字，而且不出声。
  it("名字以字母 t 开头，一个字母都不能少", () => {
    expect(normalizeChapterTitle("第3章 tavern")).toBe("tavern");
  });

  it("名字是「t恤」这种字母打头的短名，同样一个字都不动", () => {
    expect(normalizeChapterTitle("第3章 t恤")).toBe("t恤");
  });
});

/**
 * 剥系统编号这条规则**有两份实现**：这边 `model.ts` 的 `normalizeChapterTitle`，后端
 * `backend/` 里的 `normalize_chapter_title`。上面那一族手写的十一条只钉住这一份。
 *
 * 这一族钉的是**两份实现之间那条缝**：两边读同一个文件、断同一批期望，任一边跑不过
 * 表就红。在这之前那张表只有后端在读（`backend/tests/test_manuscript.py:27`），前端
 * 这边只在注释里提了一句——于是「两边一致」靠的是人核过一次，不是闸门。2026-09-10
 * 对跑过一次，十三条输入岔了六条，而当时表里那九条两边都过：**表照不出分歧，是因为
 * 只有一边在照着它跑。**
 *
 * 表是**读进来的，不是抄进来的**。抄一份到这里就等于又多了第三份真相，改表不会惊动
 * 它，它改了也不会惊动表。`?raw` 而非 JSON import：照文件头 `projection-golden.json`
 * 那条既有做法（tsconfig 没开 `resolveJsonModule`）。
 *
 * 表是 be 的地盘，这边**只读**。表里某条的 `expected` 看着不对，是去找 be 谈，不是
 * 改表让这边变绿——那是把合同倒过来写。
 */
type ChapterTitleCase = { input: string; expected: string };

const chapterTitleCases = JSON.parse(chapterTitleCasesRaw) as {
  cases: ChapterTitleCase[];
};

/**
 * 真跑过的那些**行号**。底下「一条不落」那句断言拿它和表里的条数对。
 *
 * 记行号不记输入：表里万一有两行输入撞了（撞不撞是 be 那边的事），按输入去重会让
 * 这个集合比表短一条，「一条不落」于是红在一件和它无关的事情上——闸门指错地方比
 * 没有闸门更费人。
 */
const ranChapterTitleCases = new Set<number>();

describe("normalizeChapterTitle · 合同用例表", () => {
  /**
   * 表读不进来、被清空、或者结构变了（`cases` 那个键没了），`it.each([])` 会一条都
   * 不跑，而整个文件仍然是绿的——什么都没跑和全都跑过了，在退出码上长得一模一样。
   */
  it("用例表不是空的", () => {
    expect(chapterTitleCases.cases.length).toBeGreaterThan(0);
  });

  it.each(
    chapterTitleCases.cases.map((one, index) => [one.input, index, one] as const),
  )("%j", (_input, index, one) => {
    // 先记再断：这一条断言红了也算「跑过」，否则一条用例答错会连带把下面那句
    // 「一条不落」也拖红，一处坏两处响，读的人分不清是漏跑了还是答错了。
    ranChapterTitleCases.add(index);
    expect(normalizeChapterTitle(one.input)).toBe(one.expected);
  });

  /**
   * 上面那一句 `it.each` 今天遍历的是整张表，但**它不必永远是**：中间插一道
   * `.filter(…)`、`.slice(…)`，或者把表拆成「前端管的」和「后端管的」两半，被跳过的
   * 那些用例不会喊一声——测试照绿，而两边实际上已经不再对着同一批输入跑了。这一句
   * 就是那道闸：跑过的条数和表里的条数必须相等。
   */
  it("表里一条都不落，跑过的条数和表里的条数相等", () => {
    expect(ranChapterTitleCases.size).toBe(chapterTitleCases.cases.length);
  });
});

/**
 * 空章名那一支的兜底。
 *
 * **作者 2026-09-10 亲口点的**：导入一本抬头只写「第一章」「第二章」的 txt，那些章
 * 剥完号就没有名字了，屏幕上要读成「第1章 未命名」，不是「第1章」后面跟一段空白。
 * 库里存的仍是空串——空名不是坏数据，是还没起名，兜底只在**显示这一层**。
 *
 * 钉在 `chapterLabel` 上，不是钉在某个画面上：这句话怎么拼只有这一份（`model.ts`
 * 的注释写着「否则这两条规矩要在四个地方各写一遍」），钉住这一份就等于钉住四处。
 * 另一条边界（号是空的就整段省掉，不印「第章」）已经有别的测试在守，不重复。
 */
describe("chapterLabel · 空名兜底", () => {
  const nameless: Work = {
    ...work,
    chapters: work.chapters.map((item) =>
      item.id === "c1" ? { ...item, title: "" } : item,
    ),
  };

  it("章名是空的，印「未命名」，不留一段空白", () => {
    expect(chapterLabel(nameless, "c1")).toBe("第1章 未命名");
  });

  it("有名字的章不受影响，印的还是它自己的名字", () => {
    expect(chapterLabel(nameless, "c3")).toBe("第3章 青绫纸");
  });
});

describe("挪一章（relocateChapterIn，提议卡 S5）", () => {
  /** 某一卷里的章，按**数组先后**读，连同号——全书先后与侧栏都按数组先后画。 */
  const layout = (chapters: readonly Chapter[], volumeId: string | null) =>
    chapters.filter((one) => one.volumeId === volumeId).map((one) => [one.id, one.position]);

  it("跨卷：目标组照那一份顺序编号，原来那一组压实，数组先后跟着挪；别的章不碰", () => {
    // 夹具：卷一 [c1…c6]、卷二 [c7, c8]。
    const moved = relocateChapterIn(work.chapters, "c3", "v2", ["c7", "c3", "c8"]);

    expect(layout(moved, "v2")).toEqual([
      ["c7", 0],
      ["c3", 1],
      ["c8", 2],
    ]);
    expect(layout(moved, "v1")).toEqual([
      ["c1", 0],
      ["c2", 1],
      ["c4", 2],
      ["c5", 3],
      ["c6", 4],
    ]);
    // 全书先后（`buildNarrativeOrder` 按数组读）：「青绫纸」落在「旧档重启」与「认纸」之间。
    expect(moved.map((one) => one.id)).toEqual(["c1", "c2", "c4", "c5", "c6", "c7", "c3", "c8"]);
  });

  it("同一卷里挪：只动那一组", () => {
    const moved = relocateChapterIn(work.chapters, "c1", "v1", ["c2", "c3", "c1", "c4", "c5", "c6"]);

    expect(layout(moved, "v1")).toEqual([
      ["c2", 0],
      ["c3", 1],
      ["c1", 2],
      ["c4", 3],
      ["c5", 4],
      ["c6", 5],
    ]);
    expect(layout(moved, "v2")).toEqual([
      ["c7", 0],
      ["c8", 1],
    ]);
  });

  it("那一份顺序里组内别的章也换了先后：号和数组先后都照它排", () => {
    // 写入链确认时拿的是**发出去的那一份**去摆已确认值，而那一份可能和链手上的先后不一样
    // （中间有一笔回滚过）。只改号、不挪数组里那几格，侧栏上那一组就按旧先后画。
    const moved = relocateChapterIn(work.chapters, "c3", "v2", ["c8", "c3", "c7"]);

    expect(layout(moved, "v2")).toEqual([
      ["c8", 0],
      ["c3", 1],
      ["c7", 2],
    ]);
  });
});
