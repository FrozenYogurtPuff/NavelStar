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
 * `ChangeListTab onlyItemId`）。`ChangeListPanel` 在这一路上**不做合并显示**——它自己的注释：
 * 「合并显示（`merged`）在这一路上不参与……把一处合并整个搬到一次调用底下，作者会看见几条
 * 他这一次并没有提的东西」。把几条合成一行「这一处被连着改了 N 次」的是**整份清单**那一路
 * （`foldRows` / `SetRows`），而那一路自从 2026-09-09 右栏「变更清单」撤掉之后就没有调用方了
 * （`ChangeListTab` 的 `onlyItemId` 是必填）。同一段被连着改两次，作者在页边看到的是**两张**卡。
 *
 * 所以这里**不**拿 `foldChanges` 去合：合了，红点就比作者点进去看到的卡少一张，而他会
 * 以为少掉的那一张丢了。哪天整份清单那一路回来、页边改成合卡，这里要跟着改——改的是
 * 「一张卡对应几条」这一处，不是另写一把尺。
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
): Map<string, number> {
  const threadOfSet = new Map(sets.map((set) => [set.id, set.threadId]));
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!awaitsDecision(item.status)) continue;
    const threadId = threadOfSet.get(item.setId);
    if (threadId === undefined) continue;
    counts.set(threadId, (counts.get(threadId) ?? 0) + 1);
  }
  return counts;
}
