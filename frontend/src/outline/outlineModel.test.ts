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

describe("大纲 · 搜索", () => {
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

  it("编号按真实位置编：收起、搜索都不改号", () => {
    const rows = model.flattenRows(model.outlineRows(seed, "l1", { collapsed: new Set(), query: "当众" }));
    expect(rows.map((row) => row.number)).toEqual(["3"]);
  });
});

/** 主线摆出来的行（全摊开），按屏幕上从上到下。 */
const shownRows = (draft: model.OutlineDraft = seed, lineId = "l1") =>
  model.flattenRows(model.outlineRows(draft, lineId, { collapsed: new Set(), query: "" }));

/** 拖 `dragId` 到第 gap 个缝、想要 `want` 层深，松手之后这条线的样子。 */
function dropped(dragId: string, gap: number, want: number, lineId = "l1", draft: model.OutlineDraft = seed) {
  const rows = model.rowsWithout(shownRows(draft, lineId), dragId);
  const plan = model.planDrop(draft, lineId, rows, gap, want, dragId);
  return { plan, after: draftOf(model.moveTo(draft, dragId, plan)) };
}

describe("大纲 · 拖动的落点（第二版）", () => {
  it("被拖的那一棵从行里扣掉：拖「1」时 1.1、1.1.1 一起不在，没法落进自己的子孙", () => {
    expect(model.rowsWithout(shownRows(), "n1").map((row) => row.node.title)).toEqual(["青绫私信", "南市放火", "当众揭穿"]);
    expect(model.rowsWithout(shownRows(), "n2").map((row) => row.node.title)).toEqual(["沈砚入巡夜司", "青绫私信", "南市放火", "当众揭穿"]);
  });

  it("深度夹在「下一行的深度」到「上一行的深度 + 1」之间", () => {
    // 拖「3 当众揭穿」到 1.1.1 和 2 之间（扣掉它自己之后是第 3 个缝）：上一行 1.1.1 深 2，下一行 2 深 0 → 能落 0..3。
    const rows = model.rowsWithout(shownRows(), "n6");
    const between = (want: number) => model.planDrop(seed, "l1", rows, 3, want, "n6");
    expect([between(0).minDepth, between(0).maxDepth]).toEqual([0, 3]);
    expect(between(-5).depth).toBe(0);
    expect(between(9).depth).toBe(3);
    // 1.1 和 1.1.1 之间：上一行 1.1 深 1、下一行 1.1.1 深 2 → 只能落 2（成 1.1 的第一个子节点）。
    const tight = model.planDrop(seed, "l1", rows, 2, 0, "n6");
    expect([tight.minDepth, tight.maxDepth, tight.depth]).toEqual([2, 2, 2]);
    // 最上面那个缝：只能是最外层。
    const top = model.planDrop(seed, "l1", rows, 0, 3, "n6");
    expect([top.minDepth, top.maxDepth, top.depth]).toEqual([0, 0, 0]);
  });

  it("同级移动：「3」拖到 1 那一棵和 2 之间、不左右挪 → 排成第 2 个", () => {
    const { plan, after } = dropped("n6", 3, 0);
    expect(plan.relation).toMatchObject({ kind: "sibling", of: { id: "n1" } });
    expect(model.dropLabel(plan, "主线")).toBe("和「沈砚入巡夜司」同级，排在它后面");
    expect(outline(after)).toEqual(["1 沈砚入巡夜司", "1.1 名册第三十七行", "1.1.1 墨点是谁点的", "2 当众揭穿", "3 青绫私信", "3.1 南市放火"]);
    positionsAreDense(after);
  });

  it("移动 + 缩进：同一个缝往右两格 → 成 1.1.1 的同级（1.1.2）", () => {
    const { plan, after } = dropped("n6", 3, 2);
    expect(model.dropLabel(plan, "主线")).toBe("和「墨点是谁点的」同级，排在它后面");
    expect(outline(after)).toEqual(["1 沈砚入巡夜司", "1.1 名册第三十七行", "1.1.1 墨点是谁点的", "1.1.2 当众揭穿", "2 青绫私信", "2.1 南市放火"]);
  });

  it("挂到上一行下面：往右一格比上一行深 → 成它的第一个子节点", () => {
    // 「3」拖到「2.1 南市放火」下面、深 2（比 2.1 深一层）。
    const { plan, after } = dropped("n6", 5, 2);
    expect(plan.relation).toMatchObject({ kind: "child", of: { id: "n4" } });
    expect(model.dropLabel(plan, "主线")).toBe("挂到「南市放火」下面，排第一个");
    expect(outline(after).slice(3)).toEqual(["2 青绫私信", "2.1 南市放火", "2.1.1 当众揭穿"]);
  });

  it("移动 + 提级：「1.1」带着 1.1.1 拖到最下面、往左一格 → 成最外层最后一个，子树跟着走", () => {
    const { after } = dropped("n2", 4, 0);
    expect(outline(after)).toEqual(["1 沈砚入巡夜司", "2 青绫私信", "2.1 南市放火", "3 当众揭穿", "4 名册第三十七行", "4.1 墨点是谁点的"]);
    expect(node(after, "n7").parentId).toBe("n2");
    positionsAreDense(after);
  });

  it("原地放下是同一个位置（界面上就不记一步）", () => {
    const rows = model.rowsWithout(shownRows(), "n3");
    const plan = model.planDrop(seed, "l1", rows, 3, 0, "n3");
    expect(model.samePlacement(model.placementOf(seed, "n3")!, plan)).toBe(true);
  });

  it("跨线：整棵子树换到那条线上（子孙的 lineId 跟着换）", () => {
    const rows = model.rowsWithout(shownRows(seed, "l2"), "n3");
    const plan = model.planDrop(seed, "l2", rows, 1, 0, "n3");
    const after = draftOf(model.moveTo(seed, "n3", plan));
    expect(outline(after, "l2")).toEqual(["1 北衙抄档旧事", "2 青绫私信", "2.1 南市放火", "3 核心诡计 · 青绫辨伪"]);
    expect(node(after, "n4").lineId).toBe("l2");
    expect(outline(after)).toEqual(["1 沈砚入巡夜司", "1.1 名册第三十七行", "1.1.1 墨点是谁点的", "2 当众揭穿"]);
  });

  it("挪进自己的子孙：拒", () => {
    expect(model.moveTo(seed, "n1", { lineId: "l1", parentId: "n7", position: 0 })).toEqual({ refused: "into-own-subtree" });
  });
});

describe("大纲 · 收起全部 / 收起一层 / 展开一层 / 展开全部（第二版）", () => {
  const lines = ["l1", "l2"];
  const open: model.FoldState = { nodes: new Set(), lines: new Set() };
  /** 「全部」视图里看得见的：收着的线只剩线名。 */
  const visible = (fold: model.FoldState, grouped = true, lineIds = lines) =>
    lineIds.flatMap((lineId) =>
      grouped && fold.lines.has(lineId)
        ? [`[${lineId}]`]
        : model.flattenRows(model.outlineRows(seed, lineId, { collapsed: fold.nodes, query: "" })).map((row) => row.number),
    );

  it("「全部」视图：收起全部 = 只剩线名；展开一层先摊线、再一层一层摊节点；展开全部回到全摊开", () => {
    const shut = model.foldAll(seed, lines, true, open);
    expect(visible(shut)).toEqual(["[l1]", "[l2]"]);
    expect(model.foldOneLevel(seed, lines, true, shut)).toBeNull();

    const one = model.unfoldOneLevel(seed, lines, true, shut)!;
    expect(visible(one)).toEqual(["1", "2", "3", "1", "2"]);
    const two = model.unfoldOneLevel(seed, lines, true, one)!;
    expect(visible(two)).toEqual(["1", "1.1", "2", "2.1", "3", "1", "2"]);
    const three = model.unfoldOneLevel(seed, lines, true, two)!;
    expect(visible(three)).toEqual(["1", "1.1", "1.1.1", "2", "2.1", "3", "1", "2"]);
    expect(model.unfoldOneLevel(seed, lines, true, three)).toBeNull();

    expect(visible(model.unfoldAll(seed, lines, true, shut))).toEqual(visible(open));
  });

  it("收起一层：收看得见的、摊开着的最深那一层；节点收完了再收线", () => {
    const a = model.foldOneLevel(seed, lines, true, open)!;
    expect(visible(a)).toEqual(["1", "1.1", "2", "2.1", "3", "1", "2"]);
    const b = model.foldOneLevel(seed, lines, true, a)!;
    expect(visible(b)).toEqual(["1", "2", "3", "1", "2"]);
    const c = model.foldOneLevel(seed, lines, true, b)!;
    expect(visible(c)).toEqual(["[l1]", "[l2]"]);
    expect(model.foldOneLevel(seed, lines, true, c)).toBeNull();
  });

  it("只看一条线：没有线那一层，收起全部 = 只剩最外层", () => {
    const shut = model.foldAll(seed, ["l1"], false, open);
    expect(visible(shut, false, ["l1"])).toEqual(["1", "2", "3"]);
    expect(model.foldOneLevel(seed, ["l1"], false, shut)).toBeNull();
    expect(visible(model.unfoldOneLevel(seed, ["l1"], false, shut)!, false, ["l1"])).toEqual(["1", "1.1", "2", "2.1", "3"]);
  });
});

describe("大纲 · 删除前问不问（第二版）", () => {
  const blank = draftOf(model.insertSiblingAfter(seed, "n6", "x"));
  const impact = (draft: model.OutlineDraft, id = "x") => model.deleteImpact(draft, id)!;

  it("空节点不问；标题、摘要、子节点、对应正文、对应时间，有任何一样就问", () => {
    expect(impact(blank).nonEmpty).toBe(false);
    expect(impact(model.patchNode(blank, "x", { title: "有名字" })).nonEmpty).toBe(true);
    expect(impact(model.patchNode(blank, "x", { body: "有摘要" })).nonEmpty).toBe(true);
    expect(impact(model.patchNode(blank, "x", { timePointId: "t1" })).nonEmpty).toBe(true);
    expect(impact(model.addTextRef(blank, "x", { from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null } }, "r")).nonEmpty).toBe(true);
    const withChild = draftOf(model.indent(draftOf(model.insertSiblingAfter(blank, "x", "y")), "y"));
    expect(impact(withChild)).toEqual({ nonEmpty: true, descendants: 1 });
  });

  it("问的那一句只说「连同 N 个子节点」（N 算全部子孙），不提对应正文、时间点；没有子节点就不提", () => {
    const n1 = node(seed, "n1");
    expect(model.deletePrompt(n1, impact(seed, "n1").descendants)).toBe("删除「沈砚入巡夜司」，连同 2 个子节点？");
    expect(model.deletePrompt(node(seed, "n6"), impact(seed, "n6").descendants)).toBe("删除「当众揭穿」？");
    expect(model.deletePrompt(n1, 2)).not.toMatch(/对应正文|时间/);
  });
});
