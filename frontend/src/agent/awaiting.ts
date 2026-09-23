import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { awaitsDecision } from "../changeList";

/**
 * 每一条对话还有几张没处理的提议卡。
 *
 * 作者 2026-09-12：「如果有提议没处理，对话折叠和展开时右上角都有小红点+数字未处理条数就完了」。
 * 数字挂在历史那一行、以及点开之后只读展开的那一格上（`CollabHistory` 的 `AwaitingBadge`）。
 *
 * ## 数的是作者会看到的卡——而今天一张卡就是一条条目
 *
 * 页边提议卡是每一次 `propose_*` 调用底下一张（`renderProposedItem(itemId)` →
 * `ChangeListTab onlyItemId`）。「回复」里同类几条、同一处连改几次会合成一行（`CollabRound` 的 `FoldedRow`，CONTROL
 * 2026-09-23），但展开之后仍是一条一张卡、每张卡还是一条能单独拿主意的条目——合的是显示，不是条目。
 * ~~把几条合成一行的是整份清单那一路（`foldRows` / `SetRows`），而那一路没有调用方~~：整格那一路 2026-09-23 删了。
 *
 * 所以这里**不**拿 `foldChanges` 去合：一条待处理的条目就是作者要点一下的一张卡，合了，红点就比作者要拿的主意少，而他会
 * 以为少掉的那一张丢了。
 *
 * ## 「还没处理」读的是卡自己那一句
 *
 * `awaitsDecision`（`changeList.ts`）：页边那张卡画成能点的按钮还是只剩一行结论，就是它。
 * 原料要的是全书**所有**条目、不让服务端先筛（见 `writes.ts` 的 `listAllChangeItems`），判定
 * 只在这一句上。
 *
 * ## 条目归哪一条对话
 *
 * 条目只带 `setId`，对话归属拿全书变更集的 `threadId` 对过去。对不上的（变更集已经不在）
 * 不算：找不到归属，就没有哪一行该替它亮。数是 `0` 的对话不进这张表——「没有红点」和
 * 「红点是 0」在这一层就不是两件事。
 */
export function awaitingByThread(
  sets: readonly ChangeSetView[],
  items: readonly ChangeItemView[],
  /**
   * 待处理里判成「失败」的那几条（`changeList.ts` 的 `failedProposals`，要作品才判得出，由画历史的那一层递进来）。**不算没处理**：
   * 卡上写「失败」、没有能点的按钮，红点替它亮就是让作者去找一张他什么都做不了的卡（作者 2026-09-23）。
   */
  failed: ReadonlySet<string> = new Set(),
): Map<string, number> {
  const threadOfSet = new Map(sets.map((set) => [set.id, set.threadId]));
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!awaitsDecision(item.status) || failed.has(item.id)) continue;
    const threadId = threadOfSet.get(item.setId);
    if (threadId === undefined) continue;
    counts.set(threadId, (counts.get(threadId) ?? 0) + 1);
  }
  return counts;
}
