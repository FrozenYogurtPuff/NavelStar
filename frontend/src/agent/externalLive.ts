import { useSyncExternalStore } from "react";

/**
 * 外部对话此刻有没有一轮开着（MCP 第一步 1b，单子第 3 条「进行中的样子」）：照后台推过来的 `rounds` 事件记（`remoteEvents.ts`；`state` 是 `open` / `call`
 * 就是开着，`closed` 就是收了），按对话 id。
 *
 * 推送是唯一准的那一份：库里不单记「这一轮收没收尾」（`externalThread.ts` 的 `externalRoundOpen` 是读回来那一份上的推断，刚打开页面、还没收到事件时用）。
 * 没收到过这条对话的事件就是 `undefined`（不知道），目录那一行不标「进行中」、对话里退回去推断。换书时整份清空（`clearExternalLive`）。
 */

const open = new Map<string, boolean>();
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** 记一条 `rounds` 事件。 */
export function noteExternalRound(threadId: string, state: "open" | "call" | "closed" | undefined): void {
  if (state === undefined) return;
  const next = state !== "closed";
  if (open.get(threadId) === next) return;
  open.set(threadId, next);
  notify();
}

/** 这条对话此刻开没开着；没收到过事件是 `undefined`。 */
export function externalRoundLive(threadId: string): boolean | undefined {
  return open.get(threadId);
}

export function clearExternalLive(): void {
  if (open.size === 0) return;
  open.clear();
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 订阅着读（目录那一行、对话里那一行）。 */
export function useExternalRoundLive(threadId: string | null): boolean | undefined {
  useSyncExternalStore(subscribe, () => version);
  return threadId === null ? undefined : open.get(threadId);
}
