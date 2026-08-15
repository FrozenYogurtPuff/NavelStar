import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import {
  conceptText,
  effectiveTime,
  planNodesForChapter,
  timeTitle,
} from "./model";
import type { Chapter, PlanNode, Work } from "./types";

function chapter(overrides: Partial<Chapter>): Chapter {
  return {
    id: "cx",
    volumeId: "v1",
    title: "测试章",
    wordCount: 0,
    timePointId: null,
    beats: [],
    text: "",
    ...overrides,
  };
}

function node(overrides: Partial<PlanNode>): PlanNode {
  return {
    id: "nx",
    lineId: "l1",
    parentId: null,
    title: "测试节点",
    body: "",
    chapterIds: [],
    timePointId: null,
    ...overrides,
  };
}

function workWith(chapters: Chapter[], nodes: PlanNode[]): Work {
  return { ...work, chapters, nodes };
}

describe("timeTitle", () => {
  it("treats null as the baseline", () => {
    expect(timeTitle(work, null)).toBe("基线");
  });

  it("resolves a known time point", () => {
    expect(timeTitle(work, "t3")).toBe("青绫抵司");
  });

  it("does not silently fall back for an unknown id", () => {
    expect(timeTitle(work, "t-missing")).toBe("未知时点");
  });
});

describe("planNodesForChapter", () => {
  it("returns every node attached to the chapter", () => {
    const found = planNodesForChapter(work, "c3").map((item) => item.id);
    expect(found).toContain("n3");
    expect(found).toContain("n5");
  });

  it("returns an empty list for a chapter nothing points at", () => {
    expect(planNodesForChapter(work, "c-missing")).toEqual([]);
  });
});

describe("effectiveTime", () => {
  it("prefers the chapter's own default over attached plan nodes", () => {
    const target = chapter({ id: "c9", timePointId: "t1" });
    const scoped = workWith(
      [target],
      [node({ id: "n9", chapterIds: ["c9"], timePointId: "t4" })],
    );
    expect(effectiveTime(scoped, target)).toMatchObject({
      id: "t1",
      source: "章的默认时点",
    });
  });

  it("falls back to the single time point of attached plan nodes", () => {
    const target = chapter({ id: "c9" });
    const scoped = workWith(
      [target],
      [
        node({ id: "n9", chapterIds: ["c9"], timePointId: "t2" }),
        node({ id: "n10", chapterIds: ["c9"], timePointId: "t2" }),
      ],
    );
    expect(effectiveTime(scoped, target)).toMatchObject({
      id: "t2",
      source: "本章所挂计划",
    });
  });

  it("refuses to guess when attached nodes disagree", () => {
    const target = chapter({ id: "c9" });
    const scoped = workWith(
      [target],
      [
        node({ id: "n9", chapterIds: ["c9"], timePointId: "t1" }),
        node({ id: "n10", chapterIds: ["c9"], timePointId: "t4" }),
      ],
    );
    expect(effectiveTime(scoped, target)).toMatchObject({
      id: null,
      source: "没有单一时点",
    });
  });

  it("ignores plan nodes that carry no time point at all", () => {
    const target = chapter({ id: "c9" });
    const scoped = workWith(
      [target],
      [node({ id: "n9", chapterIds: ["c9"], timePointId: null })],
    );
    expect(effectiveTime(scoped, target).id).toBeNull();
  });
});

describe("conceptText", () => {
  const concept = work.concepts.find((item) => item.id === "k1")!;

  it("reads the baseline when no time point is selected", () => {
    expect(conceptText(concept, null)).toBe(concept.baseline);
  });

  it("reads the snapshot saved at that time point", () => {
    expect(conceptText(concept, "t3")).toBe(concept.snapshots.t3);
  });

  it("carries the most recent earlier snapshot forward", () => {
    expect(conceptText(concept, "t4")).toBe(concept.snapshots.t3);
  });

  it("stays on the baseline before the first snapshot", () => {
    expect(conceptText(concept, "t1")).toBe(concept.baseline);
  });

  it("falls back to the baseline for a concept with no snapshots", () => {
    const plain = work.concepts.find((item) => item.id === "k2")!;
    expect(conceptText(plain, "t4")).toBe(plain.baseline);
  });
});
