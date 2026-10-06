import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import type { PlanNode } from "../types";
import * as model from "./outlineModel";

/**
 * 大纲那几下在树上的效果（`outlineModel.ts`）。界面那一半（按键接没接到、光标落在哪）在 `OutlineWorkbench.test.tsx`。
 *
 * 种子里主线是：1 沈砚入巡夜司（n1）> 1.1 名册第三十七行（n2）> 1.1.1 墨点是谁点的（n7）；2 青绫私信（n3）> 2.1 南市放火（n4）；
 * 3 当众揭穿（n6）。北衙旧案两个顶层节点 n5、n8。
 */
const seed: model.OutlineDraft = { lines: work.lines, nodes: work.nodes };

function draftOf(step: model.OutlineStep): model.OutlineDraft {
  if ("refused" in step) throw new Error(`这一步被拒了：${step.refused}`);
  return step.draft;
}

/** 一条线排出来的样子：「编号 标题」，按屏幕上从上到下。 */
function outline(draft: model.OutlineDraft, lineId = "l1"): string[] {
  return model
    .flattenRows(model.outlineRows(draft, lineId, { collapsed: new Set(), query: "" }))
    .map((row) => `${row.number} ${row.node.title || "∅"}`);
}

const node = (draft: model.OutlineDraft, id: string): PlanNode => {
  const found = model.findNode(draft, id);
  if (found === undefined) throw new Error(`没有 ${id}`);
  return found;
};

/** 每一组兄弟的位置都是 0..n-1：不留洞、不撞号。 */
function positionsAreDense(draft: model.OutlineDraft) {
  const groups = new Map<string, number[]>();
  for (const one of draft.nodes) {
    const key = `${one.lineId}/${one.parentId ?? "-"}`;
    groups.set(key, [...(groups.get(key) ?? []), one.position]);
  }
  for (const positions of groups.values()) {
    expect([...positions].sort((a, b) => a - b)).toEqual(positions.map((_, index) => index));
  }
}

describe("大纲 · 回车新建同级", () => {
  it("新节点紧跟在它下面、同一个父节点，后面的兄弟往后让一位", () => {
    const next = draftOf(model.insertSiblingAfter(seed, "n1", "x"));
    expect(outline(next)).toEqual([
      "1 沈砚入巡夜司",
      "1.1 名册第三十七行",
      "1.1.1 墨点是谁点的",
      "2 ∅",
      "3 青绫私信",
      "3.1 南市放火",
      "4 当众揭穿",
    ]);
    expect(node(next, "x")).toMatchObject({ lineId: "l1", parentId: null, title: "", body: "", textRefs: [], timePointId: null });
    positionsAreDense(next);
  });

  it("不碰原来那个节点的标题（不拆字）", () => {
    const next = draftOf(model.insertSiblingAfter(seed, "n2", "x"));
    expect(node(next, "n2").title).toBe("名册第三十七行");
    expect(outline(next).slice(0, 4)).toEqual(["1 沈砚入巡夜司", "1.1 名册第三十七行", "1.1.1 墨点是谁点的", "1.2 ∅"]);
  });
});

describe("大纲 · Tab / Shift+Tab", () => {
  it("Tab：变成上一个同级节点的**最后一个**子节点，整棵子树跟着走", () => {
    // 3 当众揭穿 → 上一个同级是 2 青绫私信，它已有 2.1，挪过去排在 2.1 后面成 2.2。
    const next = draftOf(model.indent(seed, "n6"));
    expect(outline(next)).toEqual([
      "1 沈砚入巡夜司",
      "1.1 名册第三十七行",
      "1.1.1 墨点是谁点的",
      "2 青绫私信",
      "2.1 南市放火",
      "2.2 当众揭穿",
    ]);
    positionsAreDense(next);

    // 带子树的那一种：2 青绫私信（带 2.1）缩到 1 底下，成 1.2，南市放火跟着成 1.2.1。
    const nested = draftOf(model.indent(seed, "n3"));
    expect(outline(nested)).toEqual([
      "1 沈砚入巡夜司",
      "1.1 名册第三十七行",
      "1.1.1 墨点是谁点的",
      "1.2 青绫私信",
      "1.2.1 南市放火",
      "2 当众揭穿",
    ]);
    positionsAreDense(nested);
  });

  it("Tab：这一层的第一个不动，交回为什么", () => {
    expect(model.indent(seed, "n1")).toEqual({ refused: "no-previous-sibling" });
    expect(model.indent(seed, "n2")).toEqual({ refused: "no-previous-sibling" });
  });

  it("Shift+Tab：排到原父节点**后面**；原来排在它后面的兄弟留在原父节点底下", () => {
    // 先在 1.1 后面造一个 1.2，再把 1.1 提级：1.1 去到 1 后面成 2，1.2 留在 1 底下成 1.1。
    const withSibling = draftOf(model.insertSiblingAfter(seed, "n2", "x"));
    const next = draftOf(model.outdent(withSibling, "n2"));
    expect(outline(next)).toEqual([
      "1 沈砚入巡夜司",
      "1.1 ∅",
      "2 名册第三十七行",
      "2.1 墨点是谁点的",
      "3 青绫私信",
      "3.1 南市放火",
      "4 当众揭穿",
    ]);
    expect(node(next, "x").parentId).toBe("n1");
    positionsAreDense(next);
  });

  it("Shift+Tab：已经在最外层不动", () => {
    expect(model.outdent(seed, "n1")).toEqual({ refused: "at-root" });
  });

  it("Tab 再 Shift+Tab 回到原处", () => {
    const back = draftOf(model.outdent(draftOf(model.indent(seed, "n6")), "n6"));
    expect(outline(back)).toEqual(outline(seed));
  });
});

describe("大纲 · 上下挪", () => {
  it("和同一层相邻那一个换位置，到头了不动", () => {
    const up = draftOf(model.moveWithinSiblings(seed, "n3", -1));
    expect(outline(up).map((row) => row.split(" ")[1])).toEqual(["青绫私信", "南市放火", "沈砚入巡夜司", "名册第三十七行", "墨点是谁点的", "当众揭穿"]);
    expect(model.moveWithinSiblings(seed, "n1", -1)).toEqual({ refused: "at-top" });
    expect(model.moveWithinSiblings(seed, "n6", 1)).toEqual({ refused: "at-bottom" });
    positionsAreDense(up);
  });
});

describe("大纲 · 退格删节点的条件", () => {
  const blank = draftOf(model.insertSiblingAfter(seed, "n6", "x"));

  it("标题空、没有子节点、没挂对应正文、没写摘要：删", () => {
    expect(model.backspaceRefusal(blank, "x")).toBeNull();
    const next = draftOf(model.removeByBackspace(blank, "x"));
    expect(outline(next)).toEqual(outline(seed));
  });

  it("标题还有字：不删", () => {
    expect(model.removeByBackspace(seed, "n6")).toEqual({ refused: "not-empty" });
  });

  it("有子节点：不删（哪怕标题清空了）", () => {
    const cleared = model.patchNode(seed, "n3", { title: "" });
    expect(model.removeByBackspace(cleared, "n3")).toEqual({ refused: "has-children" });
  });

  it("挂着对应正文：不删", () => {
    const cleared = model.patchNode(seed, "n4", { title: "" });
    expect(model.removeByBackspace(cleared, "n4")).toEqual({ refused: "has-refs" });
  });

  it("写着摘要：不删", () => {
    const cleared = model.patchNode(blank, "x", { body: "还有一句" });
    expect(model.removeByBackspace(cleared, "x")).toEqual({ refused: "has-summary" });
  });
});

describe("大纲 · 搜索、展开到第 N 层", () => {
  it("搜索按标题和摘要筛，命中的保留祖先链（祖先标成没命中）", () => {
    const rows = model.flattenRows(model.outlineRows(seed, "l1", { collapsed: new Set(), query: "墨点" }));
    expect(rows.map((row) => [row.number, row.node.title, row.matched])).toEqual([
      ["1", "沈砚入巡夜司", false],
      // 1.1 自己的摘要里有「墨点」，所以它也算命中。
      ["1.1", "名册第三十七行", true],
      ["1.1.1", "墨点是谁点的", true],
    ]);
    const bySummary = model.flattenRows(model.outlineRows(seed, "l1", { collapsed: new Set(), query: "越界" }));
    expect(bySummary.map((row) => row.node.title)).toEqual(["青绫私信", "南市放火"]);
  });

  it("搜索时新建的空节点照样摆出来（keep）", () => {
    const next = draftOf(model.insertSiblingAfter(seed, "n7", "x"));
    const rows = model.flattenRows(model.outlineRows(next, "l1", { collapsed: new Set(), query: "墨点", keep: new Set(["x"]) }));
    expect(rows.map((row) => row.number)).toEqual(["1", "1.1", "1.1.1", "1.1.2"]);
  });

  it("展开到第 N 层：第 N 层及更深、有子节点的收起", () => {
    const rows = (level: number | null) =>
      model
        .flattenRows(model.outlineRows(seed, "l1", { collapsed: model.collapsedForLevel(seed, level), query: "" }))
        .map((row) => row.number);
    expect(rows(1)).toEqual(["1", "2", "3"]);
    expect(rows(2)).toEqual(["1", "1.1", "2", "2.1", "3"]);
    expect(rows(null)).toEqual(["1", "1.1", "1.1.1", "2", "2.1", "3"]);
  });

  it("编号按真实位置编：收起、搜索都不改号", () => {
    const rows = model.flattenRows(model.outlineRows(seed, "l1", { collapsed: new Set(), query: "当众" }));
    expect(rows.map((row) => row.number)).toEqual(["3"]);
  });
});
