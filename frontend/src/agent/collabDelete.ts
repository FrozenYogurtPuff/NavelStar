import type { ChangeItemView } from "../api/writes";

/**
 * 删一轮 / 删整条对话之前那一问（作者 10-07：「历史协作可以删除单轮，或删除整个thread」）。
 *
 * EXP-BATCH15 单 35（作者 11-10）起删了不再真删：挪进「已删除」，在「协作对话管理」里找得回、撤回删除，里面已采纳的那几条照旧能在卡上撤回。话就是：
 * - 删一轮：「删除这一轮？可以在「协作对话管理」里找回。」
 * - 删整条：「删除这条对话？可以在「协作对话管理」里找回。」
 *
 * ~~CONTROL 定「删了找不回来，要问一句」，话说清会一起没的东西：「这一轮的对话和它提的 N 条改动提议会一起删掉。」「其中 K 条还没处理。」
 * 「已经采纳进书里的改动不会撤回。」~~——那时删是真删、卡和墓碑一起没了；最后那半句读起来是「改动留着」，没说「以后在卡上撤不回」（R13）。现在什么都
 * 不会一起没，数也不必报了。`counts` 那一格调用方照旧算、照旧递（不动调用点），这几句不读它。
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

export const DELETE_ROUND_MESSAGE = "删除这一轮？可以在「协作对话管理」里找回。";
export const DELETE_THREAD_MESSAGE = "删除这条对话？可以在「协作对话管理」里找回。";

export function deleteRoundMessage(_counts: DeleteCounts): string {
  return DELETE_ROUND_MESSAGE;
}

export function deleteThreadMessage(_counts: DeleteCounts): string {
  return DELETE_THREAD_MESSAGE;
}

/** 全书提议没读回来时删整条：同一句（不报数，本来也不必报了）。 */
export function deleteThreadMessageUncounted(_rounds: number): string {
  return DELETE_THREAD_MESSAGE;
}
