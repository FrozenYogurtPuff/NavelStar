import { useCallback, useSyncExternalStore } from "react";
import { AUTO_RUNNING_TITLE, isAutoRunning, useAutoRunning } from "./autoMode";
import { useThreadScope } from "./threadScope";

/*
  协作栏里有一轮还在回答（EXP-BATCH3 单 13 · U1，单子 order-fe-collab-running）。会往对话里再发一轮的那几颗按钮散在侧栏的卡上（「继续抽卡」
  「使用新版重做」）、顶上的胶囊里（「继续抽卡」、多选「继续抽卡选中的 N 条」）、回复里的方向块（方向、「其他：我自己说」）、卡组那一页
  （「再抽一次」），中间隔着好几层不相干的组件，所以同全自动那一份（`autoMode.ts` 的 `setAutoRunning`）放一份模块里的小仓：协作栏那一格
  （`CollabThread`）发出去那一下记上、这一轮收尾那一下划掉。

  为什么要挡（exp 复现，`exp-batch3-evidence/d/review-collab-ui.md` 第 1 节）：回答中再发一轮，`@assistant-ui/react-ag-ui` 照开第二个 run
  不拒——两轮并行；第一轮一收尾「停止回复」就没了、第二轮还在流；按停止只停新的那一个，老的那一轮停不了；被停的那一轮说「连不上本机后端」；
  「版本 2 · 正在生成」那一页显示上一轮的话。~~只挡了「开始撰写」「＋ 新对话」~~。挡法照 exp 建议（作者 11-03「可以，按你说的来」）：这几颗
  回答中灰掉、说「这一轮还没说完」那一句（同「开始撰写」的 `APPROVE_BLOCKED_BY_RUNNING`）；`send` 自己在回答中也拒（兜底，不靠按钮）。
*/

/** 在回答的那几格 → 各自手上那一条（`null`：没说是哪一条，算每一条都在答）。 */
const owners = new Map<object, string | null>();
const listeners = new Set<() => void>();

/**
 * 协作栏那一格说一声：这一格（`owner`）手上那一条（`threadId`）有没有一轮还在回答，卸掉那一下划掉。~~一次只有一格在说（协作栏只挂一份）~~：每个协作标签一份协作格
 * （不同对话同时回答，作者 11-16，单子 order-dual-run），几格同时在答；读的那一头按 `ThreadScope` 只看自己那一条（`threadScope.ts`）。
 */
export function markRoundRunning(owner: object, running: boolean, threadId: string | null = null): void {
  const had = owners.has(owner) ? owners.get(owner) : undefined;
  if (running) {
    if (had === threadId) return;
    owners.set(owner, threadId);
  } else {
    if (!owners.has(owner)) return;
    owners.delete(owner);
  }
  for (const listener of listeners) listener();
}

/** `threadId` 那一条有一轮还在回答；`null`：有没有任何一条在答。 */
export function isRoundRunning(threadId: string | null = null): boolean {
  if (threadId === null) return owners.size > 0;
  for (const held of owners.values()) if (held === null || held === threadId) return true;
  return false;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 有一轮还在回答：认这一片是哪条对话（`ThreadScope`），外面没递就是任何一条。 */
export function useRoundRunning(): boolean {
  const scope = useThreadScope();
  const read = useCallback(() => isRoundRunning(scope), [scope]);
  return useSyncExternalStore(subscribe, read, read);
}

/** 回答中那几颗悬停说的那一句：`act` 是这一颗要做的事（「继续抽卡」「选方向」……），同「开始撰写」那一句（`APPROVE_BLOCKED_BY_RUNNING`）的说法。 */
// 单 copy-pass B 段（常见软件说法）：~~这一轮还没说完，等它说完再{act}。~~
export const roundRunningTitle = (act: string): string => `AI 正在回复，回复完成后才能${act}。`;

/**
 * 会往对话里再发一轮的那一颗此刻按不按得下去：全自动模式在跑（`AUTO_RUNNING_TITLE`，单 23 那几处的说法）、有一轮还在回答（`roundRunningTitle`）
 * 时回那一句，按得下去回 `null`。灰掉就照它：`disabled={blocked !== null}`、`title={blocked ?? …}`。
 */
export function useAskBlocked(act: string): string | null {
  const auto = useAutoRunning();
  const running = useRoundRunning();
  return askBlockedTitle(auto, running, act);
}

/** 同 `useAskBlocked`，不在渲染里的那几处（发请求那一刻）照此刻那两份判。`threadId`：只看那一条（不给是任何一条——页面那一层动整本书的那几样）。 */
export function askBlockedNow(act: string, threadId: string | null = null): string | null {
  return askBlockedTitle(isAutoRunning(threadId), isRoundRunning(threadId), act);
}

function askBlockedTitle(auto: boolean, running: boolean, act: string): string | null {
  if (auto) return AUTO_RUNNING_TITLE;
  return running ? roundRunningTitle(act) : null;
}
