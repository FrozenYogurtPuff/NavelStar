import { useEffect, useState } from "react";
import type { ChangeStatus } from "../api/writes";
import { readChangeList } from "./changeListReads";

/**
 * 这一条对话里每一条提议现在是什么状态（`条目 id → status`）。导航条拿它画琥珀色小点、写小卡上那一行结果（B4，
 * design §5.4；D25、D26）。
 *
 * **读的是服务端的事实**：列出这一根的变更集，再逐个列出条目——和提议卡（`ChangeListPanel`）读的是同一份东西。
 * 工具返回里嵌着的那一份永远停在 `pending`，照它画的话琥珀点永远不灭（见 `rounds.ts` 的 `proposedItemIdOf`）。
 *
 * **`version` 一涨就重读**：调用方传「协作活动计数 + 做了决定的计数」（`session.collabActivity +
 * session.changeDecisionCount`）——agent 刚提了一笔（热刷新那根线），或作者刚在卡上做了决定（应用、放弃、一起采纳
 * 的每一步；BU-F 起还有撤回）。没有轮询。
 *
 * `enabled` 为假就一条请求都不发：导航条不挂的时候（不到两轮、历史开着、「协作」折着），或者这条对话里压根没提过
 * 东西（结果只会是「只讨论」），读回来也用不上。
 *
 * 读不回来就**留着上一份**，不清成 `null`：一次网络抖动不该让所有琥珀点一起灭掉又亮起来。
 */
export function useThreadProposals(
  threadId: string,
  version: number,
  enabled: boolean,
): ReadonlyMap<string, ChangeStatus> | null {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, ChangeStatus> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void readThreadProposals(threadId, version).then((read) => {
      if (alive && read !== null) setStatuses(read);
    });
    return () => {
      alive = false;
    };
  }, [threadId, version, enabled]);
  return statuses;
}

/**
 * 读一遍。任何一步没读回来就是 `null`，不拿半份当整份。
 *
 * 和提议卡共用同一趟读（`changeListReads.ts`）：`version` 就是卡上那个 `activity`（同一个数：协作活动 + 做了决定），作者点一下
 * 「应用」，卡和导航条搭的是同一趟。
 */
export async function readThreadProposals(
  threadId: string,
  version: number,
): Promise<ReadonlyMap<string, ChangeStatus> | null> {
  const read = await readChangeList(threadId, { since: version });
  if (!read.ok || read.detail !== null) return null;
  const statuses = new Map<string, ChangeStatus>();
  for (const items of Object.values(read.items)) {
    for (const item of items) statuses.set(item.id, item.status);
  }
  return statuses;
}
