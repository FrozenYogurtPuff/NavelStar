import { useSyncExternalStore } from "react";
import type { HistoryKind } from "./itemTakeBack";

/**
 * 从那一样自己身上打开「这一样的历史」（单 31 第二步 ③：入口放在那一样自己的详情里——设定卡、关系卡那一栏「这张卡的历史」）：
 * 那一处记一笔请求，挂历史面板的那一层（`VariantA`）看到就打开面板、右边直接摆那一样的历史（`HistoryPanel` 的 `initialItem`）。
 * 面板关掉时清掉。
 */
export type ItemHistoryRequest = { readonly kind: HistoryKind; readonly id: string; readonly at: number };

let pending: ItemHistoryRequest | null = null;
let clock = 0;
const listeners = new Set<() => void>();

function set(next: ItemHistoryRequest | null): void {
  pending = next;
  for (const listener of listeners) listener();
}

export function requestItemHistory(kind: HistoryKind, id: string): void {
  clock += 1;
  set({ kind, id, at: clock });
}

export function clearItemHistoryRequest(): void {
  if (pending !== null) set(null);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const read = () => pending;

export function useItemHistoryRequest(): ItemHistoryRequest | null {
  return useSyncExternalStore(subscribe, read, read);
}

export const CARD_HISTORY = "这张卡的历史";
