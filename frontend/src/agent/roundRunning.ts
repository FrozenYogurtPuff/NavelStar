import { useSyncExternalStore } from "react";
import { AUTO_RUNNING_TITLE, isAutoRunning, useAutoRunning } from "./autoMode";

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

const owners = new Set<object>();
const listeners = new Set<() => void>();

/** 协作栏那一格说一声：这一格（`owner`）手上有没有一轮还在回答。一次只有一格在说（协作栏只挂一份），卸掉那一下划掉。 */
export function markRoundRunning(owner: object, running: boolean): void {
  const was = owners.size > 0;
  if (running) owners.add(owner);
  else owners.delete(owner);
  if (was === owners.size > 0) return;
  for (const listener of listeners) listener();
}

export function isRoundRunning(): boolean {
  return owners.size > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 有一轮还在回答。 */
export function useRoundRunning(): boolean {
  return useSyncExternalStore(subscribe, isRoundRunning, isRoundRunning);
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

/** 同 `useAskBlocked`，不在渲染里的那几处（发请求那一刻）照此刻那两份判。 */
export function askBlockedNow(act: string): string | null {
  return askBlockedTitle(isAutoRunning(), isRoundRunning(), act);
}

function askBlockedTitle(auto: boolean, running: boolean, act: string): string | null {
  if (auto) return AUTO_RUNNING_TITLE;
  return running ? roundRunningTitle(act) : null;
}
