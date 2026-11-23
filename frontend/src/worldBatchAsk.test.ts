import { describe, expect, it } from "vitest";
import type { BatchDeletionImpact } from "./api/writes";
import { work } from "./fixture";
import { relationLabel } from "./model";
import type { Material } from "./types";
import { CARD_BATCH_CLOSING, cardBatchMessage, MATERIAL_BATCH_CLOSING, materialBatchMessage } from "./worldBatchAsk";

/** 设定卡、参考资料「删除 N 项」那一个框里的字（BATCHDELETE 4b）。版式照删章那一个；连带几张关系卡印后端那一份。 */

const impact = (relations: number, missing = 0): BatchDeletionImpact => ({
  sections: [{ kind: "concept", count: 1, impact: { relations } }],
  missing: Array.from({ length: missing }, (_, at) => ({ kind: "concept" as const, id: `x${at}` })),
});
const REL1 = relationLabel(work, work.relations.find((one) => one.id === "rel1")!);

describe("cardBatchMessage", () => {
  it("只有概念卡：标题说几张概念卡，列名字，「会受影响：」底下是后端说的连带几张关系卡，收尾一句", () => {
    expect(cardBatchMessage(work, { concepts: ["k4", "k5"], relations: [] }, impact(3))).toBe(
      ["删除这 2 张概念卡？", "", "「北衙」、「程录事」", "", "会受影响：", "  3 张关系卡会跟着删掉（一端连着这几张卡的）", "", CARD_BATCH_CLOSING].join("\n"),
    );
  });

  it("连带的是 0 也印（同删章那个框：0 的那一行照样印）", () => {
    expect(cardBatchMessage(work, { concepts: ["k4"], relations: [] }, impact(0))).toContain("  0 张关系卡会跟着删掉");
  });

  it("只有关系卡：没有连带，不写「会受影响：」", () => {
    const said = cardBatchMessage(work, { concepts: [], relations: ["rel1"] }, { sections: [{ kind: "relation", count: 1, impact: {} }], missing: [] });
    expect(said).toBe(["删除这 1 张关系卡？", "", `「${REL1}」`, "", CARD_BATCH_CLOSING].join("\n"));
  });

  it("混着两类：标题说几项，两段各一个小标题（概念卡在前），收尾只写一次", () => {
    const said = cardBatchMessage(work, { concepts: ["k3"], relations: ["rel1"] }, impact(1));
    expect(said).toBe(
      [
        "删除这 2 项？",
        "",
        "概念卡（1）",
        "「青绫纸」",
        "",
        "会受影响：",
        "  1 张关系卡会跟着删掉（一端连着这几张卡的）",
        "",
        "关系卡（1）",
        `「${REL1}」`,
        "",
        CARD_BATCH_CLOSING,
      ].join("\n"),
    );
    expect(said.split(CARD_BATCH_CLOSING)).toHaveLength(2);
  });

  it("影响面没读回来：明说没能算出来，不印 0", () => {
    const said = cardBatchMessage(work, { concepts: ["k4"], relations: [] }, null);
    expect(said).toContain("  有几张关系卡会跟着删掉（一端连着这几张卡的），这次没能算出来");
    expect(said).not.toContain("0 张关系卡");
  });

  it("五张以内全列，多了列前五张、后面「等 N 张」", () => {
    const said = cardBatchMessage(work, { concepts: ["k1", "k2", "k3", "k4", "k5"], relations: ["rel1"] }, impact(0));
    expect(said).toContain("「沈砚」、「巡夜司」、「青绫纸」、「北衙」、「程录事」\n");
    const many = { ...work, concepts: Array.from({ length: 8 }, (_, at) => ({ ...work.concepts[0], id: `n${at}`, title: `卡${at + 1}` })) };
    expect(cardBatchMessage(many, { concepts: many.concepts.map((one) => one.id), relations: [] }, impact(0))).toContain(
      "「卡1」、「卡2」、「卡3」、「卡4」、「卡5」 等 8 张",
    );
  });

  it("批里有已经不在的：末尾说一声这次只删其余的", () => {
    expect(cardBatchMessage(work, { concepts: ["k4", "k5"], relations: [] }, impact(0, 1)).endsWith("\n\n其中 1 项已经不在了，这次只删其余的。")).toBe(true);
  });
});

describe("materialBatchMessage", () => {
  it("标题说几份资料，列名字，收尾一句；资料没有连带", () => {
    expect(materialBatchMessage(work, ["m1", "m2"], { sections: [{ kind: "material", count: 2, impact: {} }], missing: [] })).toBe(
      ["删除这 2 份资料？", "", "「唐代巡夜职掌摘录」、「青绫与笺纸笔记」", "", MATERIAL_BATCH_CLOSING].join("\n"),
    );
  });

  it("多了列前五份、后面「等 N 份」", () => {
    const materials: Material[] = Array.from({ length: 7 }, (_, at) => ({ ...work.materials[0], id: `p${at}`, title: `资料${at + 1}`, position: at }));
    expect(materialBatchMessage({ ...work, materials }, materials.map((one) => one.id), null)).toContain(
      "「资料1」、「资料2」、「资料3」、「资料4」、「资料5」 等 7 份",
    );
  });
});
