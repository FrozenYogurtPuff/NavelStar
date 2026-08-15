import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  conceptText,
  derivedTextRefs,
  derivedTimeRange,
  insertNodeAt,
  moveSiblingNode,
  narrativeIndex,
  nodeNumber,
  planNodesForChapter,
  project,
  refOrdinalAt,
  removeNodeSubtree,
  spanCovers,
  spanRange,
  subtreeOutsideOwn,
  subtreeTimeDiffersFromOwn,
  subtreeTimeRange,
  timeAt,
  timeTitle,
} from "./model";
import type {
  Chapter,
  NarrativeSpan,
  PlanNode,
  Tensed,
  TextRef,
  TimePoint,
  Work,
} from "./types";

// --- builders ---------------------------------------------------------------

function chapter(overrides: Partial<Chapter> & { id: string }): Chapter {
  return {
    volumeId: "v1",
    title: `章 ${overrides.id}`,
    wordCount: 0,
    timePointId: null,
    beats: [],
    text: "",
    ...overrides,
  };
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
  return { id, from: point(from), to: point(to), timePointId };
}

function node(overrides: Partial<PlanNode> & { id: string }): PlanNode {
  return {
    lineId: "l1",
    parentId: null,
    position: 0,
    title: `节点 ${overrides.id}`,
    body: "",
    textRefs: [],
    timePointId: null,
    ...overrides,
  };
}

function scoped(parts: Partial<Work>): Work {
  return { ...work, ...parts };
}

const points = work.timePoints;
const seq = (id: string) => points.find((p) => p.id === id)!.sequence;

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

  it("orders beats by their position in the text, not by array order", () => {
    const shuffled = scoped({
      chapters: [
        chapter({
          id: "cx",
          beats: [
            { id: "late", title: "后", start: 90, end: 120 },
            { id: "early", title: "先", start: 0, end: 90 },
          ],
        }),
      ],
      volumes: [{ id: "v1", title: "卷一" }],
    });
    expect(
      narrativeIndex(shuffled, { chapterId: "cx", beatId: "early" }),
    ).toBeLessThan(narrativeIndex(shuffled, { chapterId: "cx", beatId: "late" }));
  });

  it("appends chapters with no known volume instead of dropping them", () => {
    const orphaned = scoped({
      volumes: [{ id: "v1", title: "卷一" }],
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
    expect(subtreeTimeDiffersFromOwn(tree, "parent")).toBe(true);
    expect(subtreeTimeDiffersFromOwn(tree, "kid1")).toBe(false);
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
  it("finds descendant spans that extend outside a node's own span", () => {
    const tree = scoped({
      nodes: [
        node({ id: "parent", textRefs: [ref("own", "c2", "c3")] }),
        node({ id: "inside", parentId: "parent", textRefs: [ref("inside-ref", "c2")] }),
        node({ id: "outside", parentId: "parent", position: 1, textRefs: [ref("outside-ref", "c6")] }),
      ],
    });
    expect(subtreeOutsideOwn(tree, "parent").map((span) => span.from.chapterId)).toEqual(["c6"]);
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
    expect(project(card, "t1", points)).toEqual({ state: "not-yet" });
  });

  it("treats 初始 as earlier than every named time point", () => {
    const card = tensed({ existsFrom: "t0" });
    expect(project(card, null, points)).toEqual({ state: "not-yet" });
  });

  it("becomes active exactly at existsFrom", () => {
    const card = tensed({ existsFrom: "t3" });
    expect(project(card, "t3", points)).toMatchObject({ state: "active" });
  });

  it("reports a card as ended after its existsUntil", () => {
    const card = tensed({ existsUntil: "t2" });
    expect(project(card, "t2", points)).toMatchObject({ state: "active" });
    expect(project(card, "t3", points)).toEqual({ state: "ended" });
  });

  it("carries the most recent earlier snapshot forward", () => {
    const card = tensed({ snapshots: { t1: "早", t4: "晚" } });
    expect(project(card, "t3", points)).toMatchObject({ text: "早", asOf: "t1" });
    expect(project(card, "t5", points)).toMatchObject({ text: "晚", asOf: "t4" });
  });

  it("falls back to the 初始 description before the first snapshot", () => {
    const card = tensed({ snapshots: { t4: "晚" } });
    expect(project(card, "t1", points)).toMatchObject({
      text: "初始描述",
      asOf: null,
    });
  });

  it("ignores snapshots pinned to a time point that no longer exists", () => {
    const card = tensed({ snapshots: { "t-gone": "孤儿" } });
    expect(project(card, "t5", points)).toMatchObject({
      text: "初始描述",
      asOf: null,
    });
  });

  it("works the same for a relation as for a concept", () => {
    const relation = work.relations.find((item) => item.id === "rel1")!;
    expect(project(relation, "t1", points)).toEqual({ state: "not-yet" });
    expect(project(relation, "t4", points)).toMatchObject({
      text: relation.snapshots.t3,
      asOf: "t3",
    });
  });
});

describe("conceptText", () => {
  it("reads the 初始 description when no time point is selected", () => {
    const concept = work.concepts.find((item) => item.id === "k1")!;
    expect(conceptText(concept, null, points)).toBe(concept.description);
  });

  it("reads the snapshot saved at that time point", () => {
    const concept = work.concepts.find((item) => item.id === "k1")!;
    expect(conceptText(concept, "t3", points)).toBe(concept.snapshots.t3);
  });

  it("shows the 初始 description rather than nothing for a not-yet concept", () => {
    const concept = work.concepts.find((item) => item.id === "k5")!;
    expect(project(concept, "t1", points)).toEqual({ state: "not-yet" });
    expect(conceptText(concept, "t1", points)).toBe(concept.description);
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
  it("has exactly one ordering: sequence is unique and total", () => {
    const sequences = points.map((point: TimePoint) => point.sequence);
    expect(new Set(sequences).size).toBe(sequences.length);
  });

  it("keeps every segment a contiguous run inside its parent", () => {
    work.timeSegments.forEach((segment) => {
      expect(segment.fromSequence).toBeLessThanOrEqual(segment.toSequence);
      if (!segment.parentId) return;
      const parent = work.timeSegments.find((item) => item.id === segment.parentId)!;
      expect(segment.fromSequence).toBeGreaterThanOrEqual(parent.fromSequence);
      expect(segment.toSequence).toBeLessThanOrEqual(parent.toSequence);
    });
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
