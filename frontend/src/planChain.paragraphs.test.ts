import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { assess, failedProposals, type WorkText } from "./changeList";
import { isUnlocatable, liveChainTargetOf } from "./liveTarget";
import { manuscriptParagraphRanges } from "./manuscript";
import { planChains, type PlanChain } from "./planChain";

/**
 * 一章分几块写，第二块接在第一块后面（单子 order-be-chained-paragraph-ui 第 1 条）：第一块还待处理时，第二块是「接在上一步后面」、
 * 能连同第一块一起采纳；连同采纳以后两块都落对。场景照叠段号那一单报告第十节的探针（章末接着写、中间接着写）。
 *
 * 两把刀（单子判据）：不叠前面那几块 → 「章末」「中间」那两条红；真漂了的也当成接得上 → 「真漂了」那一条红。
 */

const para = (number: number) => `第${number}段，雨落在巷口的青石上，沈砚停了一停。`;
const BOOK = [1, 2, 3, 4, 5, 6].map(para).join("\n");

/** 判定只问 `chapters` 那一格（同 `changeList.test.ts` 的 `work()`）。 */
function workOf(text: string): WorkText {
  return {
    chapters: { c1: text, c2: "别的一章。" },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: { c1: text }, nodes: [] },
  };
}

type Status = ChangeItemView["status"];

function insert(
  id: string,
  position: number,
  after: number,
  head: string,
  text: string,
  { status = "pending", setId = "s1", chapter = "c1" }: { status?: Status; setId?: string; chapter?: string } = {},
): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.insert",
    target: { chapter_id: chapter, anchor: "", after_paragraph: after, head },
    payload: { text },
    rationale: "接着写",
    base: { exists: true, chapter_id: chapter, text: BOOK },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

const paragraphs = (text: string) => manuscriptParagraphRanges(text).map((one) => text.slice(one.from, one.to));

/** 「连同它依赖的那几条一起采纳」的样子：链上那几条、最后是它自己，照次序一条一条对着那一刻的作品判、写（同 `adoptTogether`）。 */
function adoptInOrder(ids: readonly string[], items: readonly ChangeItemView[], start: string): string {
  let text = start;
  for (const id of ids) {
    const one = items.find((entry) => entry.id === id) as ChangeItemView;
    const verdict = assess(one, workOf(text));
    expect(verdict.outcome, id).toBe("ready");
    if (verdict.outcome === "ready" && verdict.apply.to === "chapter") text = verdict.apply.text;
  }
  return text;
}

function needs(chain: PlanChain | undefined): Extract<PlanChain, { of: "needs" }> {
  expect(chain?.of).toBe("needs");
  return chain as Extract<PlanChain, { of: "needs" }>;
}

describe("段号链 · 第二块接在第一块后面", () => {
  it("章末接着写：第一块待处理时第二块是「接在上一步后面」，连同采纳以后两块都落对", () => {
    const items = [insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 8, "块一乙。", "块二甲。")];
    const book = workOf(BOOK);
    // 对着作者的作品它判「原文已变」（只有 6 段）——这一条要改掉的就是这件事。
    expect(assess(items[1], book).outcome).toBe("drifted");
    const chains = planChains(items, book);
    const chain = needs(chains.get("b"));
    expect(chain.itemIds).toEqual(["a"]);
    expect(chain.hint).toBe("接在上一步后面");
    expect(chains.has("a")).toBe(false);
    expect(assess(items[1], chain.work).outcome).toBe("ready");
    expect(paragraphs(adoptInOrder([...chain.itemIds, "b"], items, BOOK))).toEqual([...[1, 2, 3, 4, 5, 6].map(para), "块一甲。", "块一乙。", "块二甲。"]);
  });

  it("中间接着写：第一块插在第 2 段后，第二块插在它后面，连同采纳以后都落在第 2 段后面", () => {
    const items = [insert("a", 0, 2, para(2).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 4, "块一乙。", "块二甲。")];
    const chain = needs(planChains(items, workOf(BOOK)).get("b"));
    expect(chain.itemIds).toEqual(["a"]);
    expect(paragraphs(adoptInOrder([...chain.itemIds, "b"], items, BOOK))).toEqual([
      para(1), para(2), "块一甲。", "块一乙。", "块二甲。", para(3), para(4), para(5), para(6),
    ]);
  });

  it("三块：第三块连同前两块一起采纳，说「接在前 2 步后面」", () => {
    const items = [
      insert("a", 0, 6, para(6).slice(0, 12), "块一。"),
      insert("b", 1, 7, "块一。", "块二。"),
      insert("c", 2, 8, "块二。", "块三。"),
    ];
    const chains = planChains(items, workOf(BOOK));
    expect(needs(chains.get("b")).itemIds).toEqual(["a"]);
    const chain = needs(chains.get("c"));
    expect(chain.itemIds).toEqual(["a", "b"]);
    expect(chain.hint).toBe("接在前 2 步后面");
    expect(paragraphs(adoptInOrder([...chain.itemIds, "c"], items, BOOK)).slice(6)).toEqual(["块一。", "块二。", "块三。"]);
  });

  it("三块、第一块已经采纳：第三块只接在第二块后面，已采纳的那一块不再叠一遍", () => {
    // 刀 FC2（CONTROL 10-27）：把已经采纳的也当成待处理的再叠——书里已经有第一块了，再叠一遍就是两份，链也会多出它来。
    const adopted = `${BOOK}\n块一甲。\n块一乙。`;
    const items = [
      insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。", { status: "adopted" }),
      insert("b", 1, 8, "块一乙。", "块二甲。"),
      insert("c", 2, 9, "块二甲。", "块三甲。"),
    ];
    const chains = planChains(items, workOf(adopted));
    // 第二块对着书（已经有第一块）判得成，自己就能应用，不进链。
    expect(assess(items[1], workOf(adopted)).outcome).toBe("ready");
    expect(chains.has("b")).toBe(false);
    const chain = needs(chains.get("c"));
    expect(chain.itemIds).toEqual(["b"]);
    expect(chain.hint).toBe("接在上一步后面");
    expect(paragraphs(adoptInOrder([...chain.itemIds, "c"], items, adopted)).slice(6)).toEqual(["块一甲。", "块一乙。", "块二甲。", "块三甲。"]);
  });

  it("只采纳第二块、不采纳第一块：第二块单独没有「应用」；第一块拒绝了，第二块说接在已拒绝的那一条后面、采纳不了", () => {
    const open = [insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 8, "块一乙。", "块二甲。")];
    // 单独对着作者的作品判：叠不上、没有 apply——只能连同第一块一起采纳。
    const alone = assess(open[1], workOf(BOOK));
    expect(alone.outcome === "drifted" && alone.apply).toBe(null);
    const rejected = [insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。", { status: "rejected" }), open[1]];
    const chain = planChains(rejected, workOf(BOOK)).get("b");
    expect(chain?.of).toBe("blocked");
    expect(chain?.of === "blocked" && chain.why).toBe("接在已拒绝的「在第 6 段后插入」那一条后面：那一条没有落下，这一条的段号对不上，采纳不了");
  });

  it("真漂了的不进链：head 对着书、对着叠上第一块的样子都对不上，照旧「原文已变」", () => {
    const items = [insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 8, "谁也不是的开头", "块二甲。")];
    expect(planChains(items, workOf(BOOK)).has("b")).toBe(false);
    expect(assess(items[1], workOf(BOOK)).outcome).toBe("drifted");
  });

  it("先后看提议的次序：同一轮按 position（卡上次序反着也认），几轮之间照传进来的先后", () => {
    const first = insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。");
    const second = insert("b", 1, 8, "块一乙。", "块二甲。");
    expect(needs(planChains([second, first], workOf(BOOK)).get("b")).itemIds).toEqual(["a"]);
    const later = insert("b", 0, 8, "块一乙。", "块二甲。", { setId: "s2" });
    expect(needs(planChains([first, later], workOf(BOOK)).get("b")).itemIds).toEqual(["a"]);
  });

  it("只看同一章、说段号的：别的章的待定提议、老写法（没有段号）不进链", () => {
    const elsewhere = insert("x", 0, 1, "别的一章。", "别处的字。", { chapter: "c2" });
    const legacy: ChangeItemView = { ...insert("y", 1, 0, "", ""), target: { chapter_id: "c1", anchor: "" }, payload: { text: "追加的。" } };
    const items = [elsewhere, legacy, insert("a", 2, 6, para(6).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 3, 8, "块一乙。", "块二甲。")];
    expect(needs(planChains(items, workOf(BOOK)).get("b")).itemIds).toEqual(["a"]);
  });

  it("接得上链的不算失败（失败那几条不进 live 队列）", () => {
    const items = [insert("a", 0, 6, para(6).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 8, "块一乙。", "块二甲。")];
    expect(failedProposals(items, workOf(BOOK)).has("b")).toBe(false);
  });

  it("正文里的提议标记：接在前面那一块后面的不画，话照实说（不说「被改过」）", () => {
    const items = [insert("a", 0, 2, para(2).slice(0, 12), "块一甲。\n块一乙。"), insert("b", 1, 4, "块一乙。", "块二甲。")];
    const chain = needs(planChains(items, workOf(BOOK)).get("b"));
    const located = liveChainTargetOf(items[1], chain, (id) => items.find((one) => one.id === id), workOf(BOOK));
    expect(isUnlocatable(located) && located.unlocatable).toBe("接在清单上前面那一块后面：前面那一块采纳了才落得下");
  });
});
