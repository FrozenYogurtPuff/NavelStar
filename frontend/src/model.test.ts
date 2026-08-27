import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  cardsAppearingAt,
  cardsChangingAt,
  cardsEndingAt,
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
  planNodesForChapter,
  projectCard,
  relationFacing,
  relationLabel,
  relationsOf,
  timePointUsage,
  removeTimeSubtree,
  moveTimeNode,
  dissolveTimeFolder,
  timeNodesInFolder,
  timePointsOf,
  timeOrder,
  pointRank,
  project,
  refOrdinalAt,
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
  timeUncoveredByChildren,
  versionAt,
} from "./model";
import type {
  Beat,
  Chapter,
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
    timePointId: null,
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
  return { id, position, title: `卷 ${id}` };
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

  it("orders beats by their own position, not by array order", () => {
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

describe("timeUncoveredByChildren", () => {
  it("names which place, and the moment nobody took over", () => {
    const tree = scoped({
      nodes: [
        node({
          id: "parent",
          title: "青绫私信",
          timePointId: "t1",
          // 第 1 处不带时间，继承节点自己的入司夜；第 2 处自己写着南市火后。
          textRefs: [ref("p1", "c1"), ref("p2", "c6", "c6", "t4")],
        }),
        node({ id: "kid", parentId: "parent", title: "南市放火", timePointId: "t4" }),
      ],
    });

    expect(
      timeUncoveredByChildren(tree, "parent").map((entry) => [
        entry.place,
        timeTitle(tree, entry.timePointId),
      ]),
    ).toEqual([[1, "入司夜"]]);
  });

  // 跨度包含会说「子树从三年前跨到结案前夜，名册被点在中间，所以有人接手了」，
  // 而那一刻其实一个子节点都没站上去。判定的是集合成员，不是跨度。
  it("does not call a moment taken over just because the breakdown spans across it", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t2", textRefs: [ref("p1", "c2", "c2", "t2")] }),
        node({ id: "early", parentId: "parent", title: "北衙抄档旧事", timePointId: "t0" }),
        node({ id: "late", parentId: "parent", position: 1, title: "当众揭穿", timePointId: "t5" }),
      ],
    });

    expect(subtreeTimeRange(tree, "parent")).toEqual({
      derived: true,
      from: "t0",
      to: "t5",
    });
    expect(
      timeUncoveredByChildren(tree, "parent").map((entry) => [
        entry.place,
        timeTitle(tree, entry.timePointId),
      ]),
    ).toEqual([[1, "名册被点"]]);
  });

  it("lets a grandchild take the moment over, not just a direct child", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", timePointId: "t4", textRefs: [ref("p1", "c6", "c6", "t4")] }),
        node({ id: "child", parentId: "parent", title: "名册第三十七行", timePointId: "t2" }),
        node({ id: "grandchild", parentId: "child", title: "墨点是谁点的", timePointId: "t4" }),
      ],
    });

    // 只看直接子节点的话，南市火后就没人接手了——这条空断言守的正是递归。
    expect(timeUncoveredByChildren(tree, "parent")).toEqual([]);
    expect(
      timeUncoveredByChildren(
        scoped({
          nodes: [
            tree.nodes[0],
            tree.nodes[1],
            { ...tree.nodes[2], timePointId: "t0" },
          ],
        }),
        "parent",
      ).map((entry) => [entry.place, timeTitle(tree, entry.timePointId)]),
    ).toEqual([[1, "南市火后"]]);
  });

  // 子节点那一边也走 timeAt：n7 自己一个时间都没写，靠继承坐在名册被点上，
  // 它确实是 n2 那一刻的分解。只认写死的 id 的话，n2 会被误报。
  it("counts a child that inherits the moment instead of naming one", () => {
    const grandchild = nodeById(work, "n7")!;
    expect(grandchild.timePointId).toBeNull();
    expect(grandchild.textRefs.every((item) => item.timePointId === null)).toBe(true);
    expect(timeTitle(work, timeAt(work, grandchild, grandchild.textRefs[0]))).toBe(
      "名册被点",
    );

    expect(timeUncoveredByChildren(work, "n2")).toEqual([]);
  });

  // 「子节点中未覆盖」预设了有子节点。核心诡计是作者刻意没往下拆的，
  // 五处各落一刻，一条都不该报。
  it("stays quiet on a leaf, however many moments its places land on", () => {
    const trick = nodeById(work, "n8")!;
    expect(childrenOf(work, trick)).toEqual([]);
    expect(
      trick.textRefs.map((item) => timeTitle(work, timeAt(work, trick, item))),
    ).toEqual(["入司夜", "名册被点", "青绫抵司", "南市火后", "结案前夜"]);

    expect(timeUncoveredByChildren(work, "n8")).toEqual([]);
  });

  // 排不进故事顺序的 id（时间文件夹、已删掉的时刻）不是一刻，没有「谁接手」可谈；
  // 报出来只会让作者看见「落在「未知时点」」。旧的 subtreeTimeOutsideOwn 滤在同一处。
  it("skips a place whose time cannot be placed in story order at all", () => {
    const tree = scoped({
      nodes: [
        node({
          id: "parent",
          textRefs: [
            ref("p1", "c2", "c2", "sf3"),
            ref("p2", "c2", "c2", "已删掉的时刻"),
            ref("p3", "c6", "c6", "t4"),
          ],
        }),
        node({ id: "kid", parentId: "parent", title: "当众揭穿", timePointId: "t5" }),
      ],
    });

    expect(timeTitle(tree, "sf3")).toBe("未知时点");
    expect(
      timeUncoveredByChildren(tree, "parent").map((entry) => [
        entry.place,
        timeTitle(tree, entry.timePointId),
      ]),
    ).toEqual([[3, "南市火后"]]);
  });

  it("names the node and the moment, and fires nowhere else in the fixture", () => {
    expect(
      work.nodes.flatMap((item) =>
        timeUncoveredByChildren(work, item.id).map((entry) => [
          item.title,
          entry.place,
          timeTitle(work, entry.timePointId),
        ]),
      ),
    ).toEqual([
      ["沈砚入巡夜司", 1, "入司夜"],
      ["青绫私信", 1, "青绫抵司"],
    ]);
  });

  // 和 subtreeTimeOutsideOwn 并存，不替换：两者问的不是一件事，
  // 所以谁都盖不住谁——一边只有旧的响，另一边只有新的响。
  it("neither subsumes subtreeTimeOutsideOwn nor is subsumed by it", () => {
    // 叶节点：旧的照报四处对不上，新的整个豁免。
    expect(subtreeTimeOutsideOwn(work, "n8")).toHaveLength(4);
    expect(timeUncoveredByChildren(work, "n8")).toEqual([]);

    // 没声明节点级对应时间：旧的整个不问，新的照样问「南市火后谁接手」。
    const tree = scoped({
      nodes: [
        node({ id: "parent", textRefs: [ref("p1", "c6", "c6", "t4")] }),
        node({ id: "kid", parentId: "parent", title: "当众揭穿", timePointId: "t5" }),
      ],
    });
    expect(tree.nodes[0].timePointId).toBeNull();
    expect(subtreeTimeOutsideOwn(tree, "parent")).toEqual([]);
    expect(
      timeUncoveredByChildren(tree, "parent").map((entry) => [
        entry.place,
        timeTitle(tree, entry.timePointId),
      ]),
    ).toEqual([[1, "南市火后"]]);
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
    ).toEqual([["南市放火", ["第六章 对质"]]]);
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
    ).toEqual([["墨点是谁点的", ["第二章 名册 · 旧档"]]]);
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
    ).toEqual([["南市放火", ["第四章 南市", "第六章 对质"]]]);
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

describe("project", () => {
  it("reports a card as not yet present before its existsFrom", () => {
    const card = tensed({ existsFrom: "t3" });
    expect(project(work, card, "t1")).toEqual({ state: "not-yet" });
  });

  it("treats 初始 as earlier than every named time point", () => {
    const card = tensed({ existsFrom: "t0" });
    expect(project(work, card, null)).toEqual({ state: "not-yet" });
  });

  it("becomes active exactly at existsFrom", () => {
    const card = tensed({ existsFrom: "t3" });
    expect(project(work, card, "t3")).toMatchObject({ state: "active" });
  });

  it("reports a card as ended after its existsUntil", () => {
    const card = tensed({ existsUntil: "t2" });
    expect(project(work, card, "t2")).toMatchObject({ state: "active" });
    expect(project(work, card, "t3")).toEqual({ state: "ended" });
  });

  it("carries the most recent earlier snapshot forward", () => {
    const card = tensed({ snapshots: { t1: "早", t4: "晚" } });
    expect(project(work, card, "t3")).toMatchObject({ text: "早", asOf: "t1" });
    expect(project(work, card, "t5")).toMatchObject({ text: "晚", asOf: "t4" });
  });

  it("falls back to the 初始 description before the first snapshot", () => {
    const card = tensed({ snapshots: { t4: "晚" } });
    expect(project(work, card, "t1")).toMatchObject({
      text: "初始描述",
      asOf: null,
    });
  });

  it("ignores snapshots pinned to a time point that no longer exists", () => {
    const card = tensed({ snapshots: { "t-gone": "孤儿" } });
    expect(project(work, card, "t5")).toMatchObject({
      text: "初始描述",
      asOf: null,
    });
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
      type: "怀疑",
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
  // 章号不是字段：chapter.title 是作者敲的一整串「第二章 名册」，只能按第一个
  // 空格劈。三种形状各写一条——只测带节拍的那种，同一句话里两种 span 会长相
  // 不一致，而那正是这条要防的。
  it("keeps the chapter number outside and hangs the beat inside", () => {
    expect(spanMention(work, { from: at("c2", "b3"), to: at("c2", "b3") })).toBe(
      "第二章「名册·旧档」",
    );
  });

  it("brackets the chapter name alone when the span stops at the chapter", () => {
    expect(spanMention(work, { from: at("c1"), to: at("c1") })).toBe(
      "第一章「入司」",
    );
  });

  it("brackets a title it cannot split instead of leaving the brackets empty", () => {
    const scene = scoped({ chapters: [chapter({ id: "cw", title: "楔子" })] });
    expect(spanMention(scene, { from: at("cw"), to: at("cw") })).toBe("「楔子」");
  });

  it("splits at the first space only, so a two-part name stays whole", () => {
    const scene = scoped({ chapters: [chapter({ id: "cw", title: "第二章 名册 补遗" })] });
    expect(spanMention(scene, { from: at("cw"), to: at("cw") })).toBe(
      "第二章「名册 补遗」",
    );
  });

  // 标签自己占一个元素，边界是版面给的；句子里没有版面，才需要「」。这条守的
  // 是那一半没有跟着动——包括它 · 两边的空格。
  it("leaves spanLabel bare, spaces and all", () => {
    expect(spanLabel(work, { from: at("c2", "b3"), to: at("c2", "b3") })).toBe(
      "第二章 名册 · 旧档",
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

describe("currentStoryTime · carried", () => {
  it("carries the previous position's time forward in narrative order", () => {
    // 第五章没有任何标注，沿叙述顺序继承第四章。
    const result = currentStoryTime(work, at("c5"));
    expect(result).toMatchObject({ id: "t3", tier: "carried" });
    expect(result.source).toContain("沿用");
  });

  it("names the position it carried from", () => {
    const fourth = work.chapters.find((item) => item.id === "c4")!;
    expect(currentStoryTime(work, at("c5")).source).toBe(`沿用${fourth.title}`);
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
    });
  });
});

// --- what happens to a card at a moment -------------------------------------

describe("cards at a moment", () => {
  const cards = (
    parts: Partial<Pick<Work, "concepts" | "relations">>,
  ): Work => scoped({ concepts: [], relations: [], ...parts });

  const concept = (id: string, overrides: Partial<Tensed>) => ({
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
      ...tensed({ existsFrom: "t3", existsUntil: "t4", snapshots: { t4: "改" } }),
      id: "rel",
      aId: "k1",
      bId: "k5",
      type: "怀疑",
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

  it("keeps the version written at 登场那一刻 and at 退场那一刻", () => {
    // 闭区间：端点本身在内，端点上写的那一版仍然有效。
    expect(project(work, narrow, "t1")).toMatchObject({ asOf: "t1" });
    expect(project(work, narrow, "t2")).toMatchObject({ asOf: "t2" });
  });

  it("falls back to 初始描述 when every version has been silenced", () => {
    // 区间收成 [t1, t2]，而唯一一份版本在 t0：t1 读到的是初始描述，不是 bug。
    const card = tensed({
      description: "初始描述",
      snapshots: { t0: "只此一版" },
      existsFrom: "t1",
      existsUntil: "t2",
    });
    expect(project(work, card, "t1")).toEqual({
      state: "active",
      text: "初始描述",
      asOf: null,
    });
  });

  it("leaves 初始描述 itself alone — it is bound to no moment", () => {
    // 初始不绑定时间点，谈不上落在区间外，收得再窄也还在。
    const card = tensed({
      description: "初始描述",
      existsFrom: "t5",
      existsUntil: "t5",
    });
    expect(project(work, card, "t5")).toMatchObject({ text: "初始描述" });
  });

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
