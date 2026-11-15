import { describe, expect, it } from "vitest";
import { work } from "./fixture";
import { chapterPlanNodeLabel, chapterPlanNodes } from "./model";
import type { PlanNode, Work } from "./types";

/**
 * 章节抬头那一枚「这一章对应的故事线节点」的反查（作者 11-14 批，单子 order-collab-layout-abcf · C；`model.ts` 的 `chapterPlanNodes`）。从节点自己的
 * 对应正文（`textRefs`）反查，不加新数据；口径：碰到这一章就算（整章、只到某个节拍、跨几章的一段）；只认节点自己写的；按线的先后、同线按大纲先后。
 * 夹具同后端样书：第 1 章挂着主线 n1（整章）和北衙旧案 n8（只到节拍 b2），n8 另有一处跨第 3–4 章。
 */
const ids = (nodes: readonly PlanNode[]) => nodes.map((node) => node.id);

describe("chapterPlanNodes：这一章对应哪几个故事线节点", () => {
  it("第 1 章：主线 · 1 沈砚入巡夜司（整章）、北衙旧案 · 2 核心诡计 · 青绫辨伪（只到节拍那一处也算），按线的先后", () => {
    const nodes = chapterPlanNodes(work, "c1");
    expect(ids(nodes)).toEqual(["n1", "n8"]);
    expect(nodes.map((node) => chapterPlanNodeLabel(work, node.id))).toEqual(["主线 · 1 沈砚入巡夜司", "北衙旧案 · 2 核心诡计 · 青绫辨伪"]);
  });

  it("跨几章的一段：这一章在那一段里（不在两头）也算", () => {
    // n8 的第 3 处是第 3 章到第 4 章一整段：第 4 章是那一段的尾巴，照样算。
    expect(chapterPlanNodes(work, "c4")).toContainEqual(expect.objectContaining({ id: "n8" }));
  });

  it("一处都没碰到这一章：空（抬头上整枚不画）", () => {
    const bare: Work = { ...work, nodes: work.nodes.map((node) => ({ ...node, textRefs: node.textRefs.filter((ref) => ref.from.chapterId !== "c1" && ref.to.chapterId !== "c1") })) };
    expect(chapterPlanNodes(bare, "c1")).toEqual([]);
  });

  it("只认节点自己写的那几处：父节点没写、子节点写了，列子节点、不列父节点", () => {
    const child: PlanNode = {
      id: "n-child",
      lineId: "l1",
      parentId: "n1",
      position: 99,
      title: "夜试那一夜",
      body: "",
      textRefs: [{ id: "ref-child", position: 0, from: { chapterId: "c6", beatId: null }, to: { chapterId: "c6", beatId: null }, timePointId: null }],
      timePointId: null,
      fieldValues: {},
    };
    const withChild: Work = { ...work, nodes: [...work.nodes, child] };
    const nodes = chapterPlanNodes(withChild, "c6");
    expect(ids(nodes)).toContain("n-child");
    // n1 自己只写了第 1 章：第 6 章不列它（`derivedTextRefs` 那种从子树并上来的不算）。
    expect(ids(nodes)).not.toContain("n1");
  });

  it("先后按线：把两条线的先后换一下，列出来的先后跟着换", () => {
    const swapped: Work = { ...work, lines: work.lines.map((line) => ({ ...line, position: line.id === "l1" ? 1 : line.id === "l2" ? 0 : line.position })) };
    expect(ids(chapterPlanNodes(swapped, "c1"))).toEqual(["n8", "n1"]);
  });

  it("名字空着的节点写「未命名节点」，不摆空串", () => {
    const blank: Work = { ...work, nodes: work.nodes.map((node) => (node.id === "n1" ? { ...node, title: "  " } : node)) };
    expect(chapterPlanNodeLabel(blank, "n1")).toBe("主线 · 1 未命名节点");
  });
});
