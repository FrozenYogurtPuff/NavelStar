import { describe, expect, it } from "vitest";
import { work as sample } from "../fixture";
import { derivedTextRefs, derivedTimeRange } from "../model";
import type { PlanNode, StoryLine, Work } from "../types";
import * as model from "./outlineModel";

/**
 * 故事线大纲每打一个字的模型开销（EXP-BATCH4 单 20 · B3）。大纲照 exp 那个探针（`exp-batch4-evidence/h/p4/outline-cost.ts`，`per = 12`）：三条线，每条 12 幕 ×
 * 10 场 × 3 拍，一共 1,476 个节点。~~一次渲染光模型 100–150 ms~~（exp `outline-cost.out`）。
 *
 * 量的是大纲每画一次算的那一份（`model.outlineView`：每条线的树、摊平的那一串、「收起一层」「展开一层」），**每一次都是新的一份 `nodes`**——作者每打一个字
 * 大纲就换一份（改了那一个节点的标题），索引、行都得照新的这一份来。取几次里最快的那一次：满负载时（门槛并行跑）哪一次被挤一下不说明算法，最快那一次说明。
 */

const PER = 12;

function bigOutline(): model.OutlineDraft {
  const lines: StoryLine[] = ["L1", "L2", "L3"].map((id, position) => ({ id, position, title: id, color: "#888", description: "", fields: [] }));
  const nodes: PlanNode[] = [];
  let n = 0;
  const node = (lineId: string, parentId: string | null, position: number, title: string, body = ""): string => {
    const id = `n${n++}`;
    nodes.push({ id, lineId, parentId, position, title, body, textRefs: [], timePointId: null, fieldValues: {} });
    return id;
  };
  for (const line of lines) {
    for (let a = 0; a < PER; a += 1) {
      const act = node(line.id, null, a, `第${a}幕`);
      for (let b = 0; b < 10; b += 1) {
        const scene = node(line.id, act, b, `场${b}`, "摘要");
        for (let c = 0; c < 3; c += 1) node(line.id, scene, c, `拍${c}`);
      }
    }
  }
  return { lines, nodes };
}

const NO_FOLD: model.FoldState = { nodes: new Set(), lines: new Set() };

function view(draft: model.OutlineDraft) {
  return model.outlineView(
    draft,
    draft.lines.map((line) => line.id),
    { collapsed: NO_FOLD.nodes, query: "", grouped: true, fold: NO_FOLD, collapsedLines: NO_FOLD.lines },
  );
}

/** 作者在 `id` 那一行的标题末尾打一个字：换一份 `nodes`，只那一个节点是新对象（同 `patchNode`）。 */
function typed(draft: model.OutlineDraft, id: string, char: string): model.OutlineDraft {
  return { ...draft, nodes: draft.nodes.map((one) => (one.id === id ? { ...one, title: `${one.title}${char}` } : one)) };
}

describe("故事线大纲每打一个字：模型那一部分（EXP-BATCH4 单 20 · B3）", () => {
  it("1,476 个节点：每打一个字算一次大纲（新的一份 nodes、全摊开、全部线分组），最快那一次 < 10 ms", () => {
    let draft = bigOutline();
    expect(draft.nodes).toHaveLength(1476);
    view(draft);
    const costs: number[] = [];
    for (const char of "开场的雨夜下着") {
      draft = typed(draft, "n0", char);
      const started = performance.now();
      const result = view(draft);
      costs.push(performance.now() - started);
      expect(result.flat).toHaveLength(1476);
      expect(result.foldOne).not.toBeNull();
      expect(result.unfoldOne).toBeNull();
    }
    expect(Math.min(...costs), `每一次（ms）：${costs.map((one) => one.toFixed(1)).join(" / ")}`).toBeLessThan(10);
  });

  it("打一个字只换那一行和它的祖先：别的行还是同一个行对象（界面那一行照它 memo），那一行和它的上级是新的", () => {
    const before = bigOutline();
    const was = view(before);
    // n2 是 L1 第 0 幕第 0 场（n1）底下的第 0 拍；n1 在 n0 底下。
    const after = typed(before, "n2", "雨");
    const now = view(after);
    const rowOf = (result: ReturnType<typeof view>, id: string) => result.flat.find((row) => row.node.id === id);
    expect(rowOf(now, "n2")).not.toBe(rowOf(was, "n2"));
    expect(rowOf(now, "n2")?.node.title).toBe("拍0雨");
    expect(rowOf(now, "n1")).not.toBe(rowOf(was, "n1"));
    expect(rowOf(now, "n0")).not.toBe(rowOf(was, "n0"));
    // 同一组里的兄弟、别的幕、别的线：原样。
    for (const id of ["n3", "n5", "n41", "n492", "n1000"]) expect(rowOf(now, id), id).toBe(rowOf(was, id));
    expect(now.flat.filter((row, at) => row !== was.flat[at]).map((row) => row.node.id)).toEqual(["n0", "n1", "n2"]);
  });

  /**
   * 每一行上那两枚小签（对应时间、对应正文）走的是全书那一层（`model.ts` 的 `derivedTimeRange` / `derivedTextRefs` → `subtreeOf` → `childrenOf`）。
   * ~~`childrenOf` / `nodeById` 每问一次扫一遍全部节点~~：一行扫一遍全体，真浏览器采样里打 5 个字 `subtreeOf` 一项 1.1 秒。照每一份 `nodes` 建一次的索引问。
   */
  it("每一行的时间、对应正文小签：1,476 个节点各问一次（新的一份 nodes），最快那一次 < 10 ms", () => {
    let nodes = bigOutline().nodes;
    const costs: number[] = [];
    for (const char of "开场的雨夜下着") {
      nodes = nodes.map((one) => (one.id === "n0" ? { ...one, title: `${one.title}${char}` } : one));
      const book: Work = { ...sample, nodes };
      const started = performance.now();
      for (const node of nodes) {
        derivedTimeRange(book, node.id);
        derivedTextRefs(book, node.id);
      }
      costs.push(performance.now() - started);
    }
    expect(Math.min(...costs), `每一次（ms）：${costs.map((one) => one.toFixed(1)).join(" / ")}`).toBeLessThan(10);
  });

  it("收起一层 / 展开一层照旧：全摊开时能收不能展；收起一层以后能展；展开一层回到原样", () => {
    const draft = bigOutline();
    const lineIds = draft.lines.map((line) => line.id);
    const first = view(draft);
    const folded = first.foldOne;
    if (folded === null) throw new Error("全摊开时本该收得了一层");
    // 收的是最深那一层带子节点的（场）。
    expect(folded.nodes.size).toBe(3 * PER * 10);
    const next = model.outlineView(draft, lineIds, { collapsed: folded.nodes, query: "", grouped: true, fold: folded, collapsedLines: folded.lines });
    expect(next.flat).toHaveLength(3 * PER * 11);
    const back = next.unfoldOne;
    if (back === null) throw new Error("收起一层以后本该展得开");
    expect(back.nodes.size).toBe(0);
  });
});
