import type { ChangeItemView } from "../api/writes";

/**
 * 删一轮 / 删整条对话之前那一问（作者 10-07：「历史协作可以删除单轮，或删除整个thread」；CONTROL 定：删了找不回来，要问一句）。
 *
 * 话照 CONTROL 给的那几句，**说清会一起没的东西**，用作者看得懂的词：
 * - 删一轮：「删除这一轮？这一轮的对话和它提的 N 条改动提议会一起删掉。」
 * - 删整条：「删除这条对话？里面 M 轮对话和 N 条改动提议会一起删掉。」
 * - 有还没处理的：「其中 K 条还没处理。」
 * - 有已采纳的：「已经采纳进书里的改动不会撤回。」
 *
 * 一条提议都没有时不说「0 条改动提议」——那半句换成只说对话（「这一轮的对话会一起删掉。」）。
 */
export type DeleteCounts = {
  /** 几轮（删一轮时是 1）。 */
  rounds: number;
  /** 这几轮提的改动提议，每一条都算（同一处的几个版本各算一条：删的是记录，一条一行）。 */
  items: number;
  /** 其中还没处理的（`pending`）。 */
  pending: number;
  /** 其中已经采纳进书里的（`adopted`）。 */
  adopted: number;
};

/** `status` 读不到（还没进清单、清单没读回来）的那几条只算进总数。 */
export function countItems(items: readonly { status: ChangeItemView["status"] | null }[], rounds: number): DeleteCounts {
  return {
    rounds,
    items: items.length,
    pending: items.filter((one) => one.status === "pending").length,
    adopted: items.filter((one) => one.status === "adopted").length,
  };
}

function tail(counts: DeleteCounts): string {
  return [
    counts.pending > 0 ? `其中 ${counts.pending} 条还没处理。` : "",
    counts.adopted > 0 ? "已经采纳进书里的改动不会撤回。" : "",
  ].join("");
}

export function deleteRoundMessage(counts: DeleteCounts): string {
  const what = counts.items > 0 ? `这一轮的对话和它提的 ${counts.items} 条改动提议会一起删掉。` : "这一轮的对话会一起删掉。";
  return `删除这一轮？${what}${tail(counts)}`;
}

export function deleteThreadMessage(counts: DeleteCounts): string {
  const what =
    counts.items > 0
      ? `里面 ${counts.rounds} 轮对话和 ${counts.items} 条改动提议会一起删掉。`
      : `里面 ${counts.rounds} 轮对话会一起删掉。`;
  return `删除这条对话？${what}${tail(counts)}`;
}

/** 全书提议没读回来时删整条：不报数（不猜），只说它们提的改动提议会一起删掉、已采纳的不撤回。 */
export function deleteThreadMessageUncounted(rounds: number): string {
  return `删除这条对话？里面 ${rounds} 轮对话和它们提的改动提议会一起删掉。已经采纳进书里的改动不会撤回。`;
}
