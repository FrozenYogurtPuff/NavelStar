import { useSyncExternalStore } from "react";
import type { HistoryKind } from "./itemTakeBack";
import { noteOpenRequest } from "../tabs/lastGesture";

/**
 * 从别处跳到历史页的那一下（作者 11-15 批，单子 order-history-settings-pages：「别处跳过来的（此卡历史、此节点历史、此时间点历史、▤……）= 切到那一页，
 * 并把那一页改成这个状态」）：那一处记一笔请求，`Workbench` 看到就换到历史页，历史页照它摆一次（认 `at`：每来一个新号摆一次，摆过的不再摆）。
 *
 * - `item`：单项、选中那一样（设定卡、关系卡「此卡历史」，时间轴「此时间点历史 / 此时间文件夹历史」，大纲节点「此节点历史」，正文按钮条「本章历史」）。
 *   ~~章走历史面板原来的「本章」那一档~~——「本章」那一档拿掉了，章也走单项。
 * - `book`：全书（还原回执横幅上那颗「打开历史版本」；`versionId` 给了就选中那一份，`null` 照旧停在作者上次选的那一份）。
 *
 * ~~挂历史面板的那一层看到就打开面板、右边直接摆那一样的历史（`HistoryPanel` 的 `initialItem`），面板关掉时清掉~~——历史是一页，不清：
 * 历史页挂上时读最后一笔，`at` 没摆过就摆（从别处跳过来时历史页正好是刚挂上的那一下）。
 */
export type ItemHistoryRequest = { readonly kind: HistoryKind; readonly id: string; readonly at: number };
export type HistoryRequest =
  | ({ readonly mode: "item" } & ItemHistoryRequest)
  | { readonly mode: "book"; readonly versionId: string | null; readonly at: number };

let pending: HistoryRequest | null = null;
let clock = 0;
const listeners = new Set<() => void>();

function set(next: HistoryRequest | null): void {
  pending = next;
  for (const listener of listeners) listener();
}

export function requestItemHistory(kind: HistoryKind, id: string): void {
  // 此卡历史、本章历史……那一项的历史已经开着：贴着点的那一颗弹小列表（作者 11-19，单子 order-1119-layout-text D 第 2 条；`tabs/lastGesture.ts`）。
  noteOpenRequest();
  clock += 1;
  set({ mode: "item", kind, id, at: clock });
}

/** 换到全书（`versionId` 给了就选中那一份）。 */
export function requestBookHistory(versionId: string | null = null): void {
  clock += 1;
  set({ mode: "book", versionId, at: clock });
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

/** 最后一笔跳转请求（全书 / 单项都在这里）；`useItemHistoryRequest` 只交单项那几笔，给原来只认单项的地方。 */
export function useHistoryRequest(): HistoryRequest | null {
  return useSyncExternalStore(subscribe, read, read);
}

export function useItemHistoryRequest(): ItemHistoryRequest | null {
  const request = useHistoryRequest();
  return request !== null && request.mode === "item" ? request : null;
}

// 单 copy-pass B 段：同「此项历史」（`itemTakeBack.ts` 的 `ITEM_HISTORY`）一个说法；时间轴上的文件夹叫「时间文件夹」。~~这张卡的历史 / 这个…的历史~~
export const CARD_HISTORY = "此卡历史";
/** 时间轴详情那一栏抬头（`TimelineWorkbench`）：时间点 / 文件夹（都是 `timeNode`）。 */
export const TIME_POINT_HISTORY = "此时间点历史";
export const FOLDER_HISTORY = "此时间文件夹历史";
/** 大纲节点详情抬头（`OutlineDetails`）。 */
export const PLAN_NODE_HISTORY = "此节点历史";
/** 正文按钮条上那颗（~~▤「查看历史版本」~~，作者 11-15「改成历史时间的icon，点击变成打开本章的历史」）。 */
export const CHAPTER_HISTORY = "本章历史";
