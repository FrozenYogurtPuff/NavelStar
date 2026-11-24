import type { BatchDeletionImpact } from "./api/writes";
import { relationLabel } from "./model";
import type { Work } from "./types";

/**
 * 设定卡页、参考资料页「删除 N 项」那一个框里的字（BATCHDELETE 第 4 步 4b，单子 `orders/order-batch-delete-4.md`，PLAN 4.3 / 8.2）。版式照删章那一个
 * （`batchDeleteAsk.ts` 的 `batchDeleteMessage`）：标题、空行、删的是哪几张、「会受影响：」、缩进两格的数、空行、收尾一句；混着两类分两段，每段一个小标题
 * 「概念卡（3）」「关系卡（2）」，类的先后同 PLAN（概念卡在关系卡前面）。
 *
 * - 数是后端批量影响面那一份（`POST /deletions/impact`）：概念卡那一段只有一个数——连带删掉几张关系卡（一端连着被删的卡；后端去重、本身勾了的那几张不算）；
 *   没读回来明说这次没能算出来，不印 0（同删章那一个框）。关系卡、资料没有连带（后端那两类的 `impact` 是空的），不写「会受影响：」。
 * - 收尾一句只写一次（不是每段各一句）：两段说的是同一件事——卡上写的内容一起没了；删章那一个框两段各一句，是因为章和时间点各丢各的东西。
 * - 批里已经不在的（别处刚删过）说一声，这一次只删其余的（`session.deleteMany` 照 `missing` 挑掉它们）。
 */

/** 列名字：五个以内全列，多了列前五个、后面「等 N 张」（同删章那个框的「等 108 章」、时间点的「等 N 个」）。 */
const NAMES_LISTED = 5;

function listNames(names: readonly string[], unit: string): string {
  const quoted = names.map((name) => `「${name}」`);
  return quoted.length <= NAMES_LISTED ? quoted.join("、") : `${quoted.slice(0, NAMES_LISTED).join("、")} 等 ${quoted.length} ${unit}`;
}

function missingLine(impact: BatchDeletionImpact | null): string[] {
  return impact !== null && impact.missing.length > 0 ? ["", `其中 ${impact.missing.length} 项已经不在了，这次只删其余的。`] : [];
}

/** 卡上写的内容（描述、各时刻的样子、字段值）跟着卡一起没了。 */
export const CARD_BATCH_CLOSING = "卡上写的内容会一起删掉。";

/**
 * 删一批设定卡的那一个框。`concepts` / `relations` 是勾上的那几张（照屏幕上的先后）；书里已经没有的不列名字（数照算在标题里：作者勾的就是这么多）。
 */
export function cardBatchMessage(work: Work, picked: { concepts: readonly string[]; relations: readonly string[] }, impact: BatchDeletionImpact | null): string {
  const conceptNames = picked.concepts.flatMap((id) => {
    const card = work.concepts.find((one) => one.id === id);
    return card === undefined ? [] : [card.title];
  });
  const relationNames = picked.relations.flatMap((id) => {
    const card = work.relations.find((one) => one.id === id);
    return card === undefined ? [] : [relationLabel(work, card)];
  });
  const cascade = impact?.sections.find((one) => one.kind === "concept")?.impact.relations ?? 0;
  const conceptPart = [
    listNames(conceptNames, "张"),
    "",
    "会受影响：",
    impact === null ? "  有几张关系卡会跟着删掉（一端连着这几张卡的），这次没能算出来" : `  ${cascade} 张关系卡会跟着删掉（一端连着这几张卡的）`,
  ];
  const relationPart = [listNames(relationNames, "张")];
  const concepts = picked.concepts.length;
  const relations = picked.relations.length;
  const lines =
    relations === 0
      ? [`删除这 ${concepts} 张概念卡？`, "", ...conceptPart]
      : concepts === 0
        ? [`删除这 ${relations} 张关系卡？`, "", ...relationPart]
        : [`删除这 ${concepts + relations} 项？`, "", `概念卡（${concepts}）`, ...conceptPart, "", `关系卡（${relations}）`, ...relationPart];
  return [...lines, "", CARD_BATCH_CLOSING, ...missingLine(impact)].join("\n");
}

/** 资料的正文跟着一起没了。 */
export const MATERIAL_BATCH_CLOSING = "这些资料的内容会一起删掉。";

/** 删一批参考资料的那一个框：资料没有连带，只列名字。 */
export function materialBatchMessage(work: Work, ids: readonly string[], impact: BatchDeletionImpact | null): string {
  const names = ids.flatMap((id) => {
    const item = work.materials.find((one) => one.id === id);
    return item === undefined ? [] : [item.title];
  });
  return [`删除这 ${ids.length} 份资料？`, "", listNames(names, "份"), "", MATERIAL_BATCH_CLOSING, ...missingLine(impact)].join("\n");
}
