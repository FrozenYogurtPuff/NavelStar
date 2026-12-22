import { useSyncExternalStore } from "react";
import type { BatchRestoreFailed } from "../api/writes";
import type { TombstoneWrite } from "../session";
import { nextUndoStamp } from "../variants/worldUndo";
import { actionFailedLine } from "./versions";

/**
 * 删完当场能撤回（单 31 第一步「删完当场能 ⌘Z / 撤回删除」；单子 `orders/order-fe-history-tm.md`）：作者从界面删的那几种（章、卷、节拍、时间点、
 * 时间段解散、关系卡、对应正文、卡的某一刻、分类、故事线、资料、笔记、笔记文件夹、守则）删的时候带墓碑（`?tombstone=1`），在这里记一笔；
 * 底下那一行「撤回删除「X」」和 ⌘Z（`DeleteUndoBar`，⌘Z 走设定页那一张登记表 `worldUndo.ts`，同时挂着时只撤最近那一下）撤最近那一笔：
 * `POST /tombstones/{id}/restore`，再整份重读。
 *
 * - 设定卡、计划节点不记在这里：那两处各有自己那一套（设定页那一列的「撤回删除」、大纲的撤回栈），照旧。
 * - 一叠：后删的先撤。整页换书（`resetDeleteUndo`）清空。
 * - 墓碑 id 在删除那一笔落定时才回来（`onTombstone`）；还没回来就按撤回，`DeleteUndoBar` 先冲写入链等它落定。
 */

export type DeleteUndoEntry = {
  readonly at: number;
  /** 删了什么（给人看的名字，「撤回删除「X」」那个 X）。 */
  readonly label: string;
  /** 删除那一笔落定时交回来的墓碑 id；`undefined` = 还没落定，`null` = 没成（或回包里没有）。一批（`batch`）装的是批号。 */
  readonly tombstone: { id: string | null | undefined };
  /**
   * 作者自己多选删的一批（BATCHDELETE 第 4 步，PLAN 5.1「整批一次撤回」，作者 11-22「整批一起回来就够」）：`tombstone.id` 是 `POST /deletions` 回的批号，
   * 撤回是整批拿回（`POST /deletions/{batchId}/restore`），一下回来；`label` 是数（「108 章」「108 章、2 个时间点」，`batchLabel`），那几句不加书名号。
   */
  readonly batch?: true;
  /**
   * 不是删除、是一下能原样反着写回去的改动（卷改名、卷上移 / 下移、故事线改名，单子 UIPOLISH 1「能撤销」）：没有墓碑，撤回 = 调 `revert`（反着再写一笔，
   * 走写入链、进历史，同那一下本身）。三句话各自给：做完那一句、撤回那一颗、撤回成了那一句。`revert` 回 `false` 是没撤成（那一样已经不在了、被拦了），
   * 回一句原因的话就说那一句。
   */
  readonly change?: {
    readonly done: string;
    readonly undoLabel: string;
    readonly undone: string;
    readonly revert: () => true | string;
  };
};

let stack: readonly DeleteUndoEntry[] = [];
const listeners = new Set<() => void>();

function set(next: readonly DeleteUndoEntry[]): void {
  stack = next;
  for (const listener of listeners) listener();
}

function begin(label: string): { entry: DeleteUndoEntry; option: TombstoneWrite } {
  const entry: DeleteUndoEntry = { at: nextUndoStamp(), label, tombstone: { id: undefined } };
  return {
    entry,
    option: {
      tombstone: true,
      onTombstone: (got) => {
        entry.tombstone.id = got;
      },
    },
  };
}

/**
 * 删一样、记一笔：`run` 拿着带墓碑的那几格去调 session 那只手，回 `false` 是没删（作者在确认框里取消了、被拦下了）——那就不记。
 */
export function deleteWithUndo(label: string, run: (option: TombstoneWrite) => boolean): boolean {
  const { entry, option } = begin(label);
  if (!run(option)) return false;
  set([...stack, entry]);
  return true;
}

/** 同 `deleteWithUndo`，那只手是异步的（删故事线先问后端会连带删掉什么）。 */
export async function deleteWithUndoAsync(label: string, run: (option: TombstoneWrite) => Promise<boolean>): Promise<boolean> {
  const { entry, option } = begin(label);
  if (!(await run(option))) return false;
  set([...stack, entry]);
  return true;
}

/**
 * 删一批、记**一笔**（作者自己多选删除，BATCHDELETE 第 4 步）：`run` 一次删完那一批，回批号；回 `null` 是没删（取消了、被拦了、没存上）——那就不记。
 * 批号是删完才有的（一个事务、不走写入链），记下这一笔时手上已经有了，撤回不用等。
 */
export async function deleteBatchWithUndo(label: string, run: () => Promise<string | null>): Promise<boolean> {
  const batchId = await run();
  if (batchId === null) return false;
  set([...stack, { at: nextUndoStamp(), label, tombstone: { id: batchId }, batch: true }]);
  return true;
}

/**
 * 记一下能反着写回去的改动（`DeleteUndoEntry.change`）：底下那一行说 `done`，「撤销」那一颗 / ⌘Z 调 `revert`。同删除那一叠，后做的先撤。
 */
export function recordChangeUndo(label: string, change: NonNullable<DeleteUndoEntry["change"]>): void {
  set([...stack, { at: nextUndoStamp(), label, tombstone: { id: null }, change }]);
}

/** 撤掉（或放弃）这一笔。 */
export function dropDeleteUndo(entry: DeleteUndoEntry): void {
  set(stack.filter((one) => one !== entry));
}

/** 换了一部书、测试之间：清空。 */
export function resetDeleteUndo(): void {
  set([]);
}

const restoredListeners = new Set<(id: string) => void>();

/**
 * 别处已经把这一笔拿回来了（历史页「撤回删除」/「撤回这一批」，BATCHDELETE 4b，CONTROL 11-24「回来以后底下那一行、历史那一条的状态跟着对」）：`id` 是单个删除的墓碑 id
 * 或一批的批号。底下那一行放下这一笔，设定卡页那一行（`onRestoredElsewhere`）也放下——不然那里还挂着「撤回删除」，再点撞上「已撤回」。
 */
export function noteRestoredElsewhere(id: string): void {
  const kept = stack.filter((entry) => entry.tombstone.id !== id);
  if (kept.length !== stack.length) set(kept);
  for (const listener of restoredListeners) listener(id);
}

/** 别处拿回了哪一笔（设定卡页那一行听它）。交回退订。 */
export function onRestoredElsewhere(listener: (id: string) => void): () => void {
  restoredListeners.add(listener);
  return () => {
    restoredListeners.delete(listener);
  };
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const top = (): DeleteUndoEntry | null => (stack.length === 0 ? null : stack[stack.length - 1]);

/** 最近那一笔（不在渲染里读：测试、撤回那一刻）。 */
export const latestDelete = top;

/** 最近那一笔（没有是 `null`）。 */
export function useLatestDelete(): DeleteUndoEntry | null {
  return useSyncExternalStore(subscribe, top, top);
}

/** 删完那一刻底下那一句：「已删除「X」」（常见软件的说法）。 */
export const deletedLine = (label: string): string => `已删除「${label}」`;
export const undoDeleteLabel = (label: string): string => `撤回删除「${label}」`;
/** 撤回成了（单 copy-pass B 段：「已撤回删除「X」。」，~~「X」已恢复。~~）。 */
export const undoneLine = (label: string): string => `已撤回删除「${label}」。`;
/** 删除那一笔没存上（回滚了）：东西本来就还在。 */
export const notDeletedLine = (label: string): string => `删除「${label}」保存失败，内容仍在。`;

/**
 * 底下那一行的三句，一笔一批时换成数的说法（PLAN 5.1：「已删除 108 章 · 撤回删除 ×」，混类「已删除 108 章、2 个时间点」）：数不加书名号，撤回那一颗只写「撤回删除」
 * （后面再接一遍「108 章」是重复）。单删一样照旧（`deletedLine` / `undoDeleteLabel` / `undoneLine`）。
 */
export const entryDeletedLine = (entry: DeleteUndoEntry): string =>
  entry.change !== undefined ? entry.change.done : entry.batch ? `已删除 ${entry.label}` : deletedLine(entry.label);
export const entryUndoLabel = (entry: DeleteUndoEntry): string =>
  entry.change !== undefined ? entry.change.undoLabel : entry.batch ? "撤回删除" : undoDeleteLabel(entry.label);
export const entryUndoneLine = (entry: DeleteUndoEntry): string =>
  entry.change !== undefined ? entry.change.undone : entry.batch ? `已撤回删除 ${entry.label}。` : undoneLine(entry.label);
/** 撤回失败那一句的前缀（同 `timeline.ts` 的 `RESTORE_FAILED`，后面接 `actionFailedLine` 那一句原因）。 */
export const UNDO_FAILED = "撤回删除失败：";
/** 整批拿不回那一句（底下那一行、设定卡页那一行共用）：带上对不上的是哪一样——「撤回删除失败（「第4章 南市」）：〈原因〉」；认不出是哪一样就照单个那一句。 */
export const batchUndoFailedLine = (failed: Pick<BatchRestoreFailed, "failure" | "itemTitle">): string =>
  actionFailedLine(failed.itemTitle !== null && failed.itemTitle !== "" ? `撤回删除失败（「${failed.itemTitle}」）：` : UNDO_FAILED, failed.failure);

/**
 * 底下那一行出来多久自己收（作者 11-21「最下侧的删除后toast大概5秒后消失」；口径 CONTROL 定，单子 `orders/order-undo-toast.md`）。
 * 收 = 点 ×：这一叠一起放下，⌘Z 不再撤这一笔；要拿回去走「历史」里删除那一栏。
 * - 鼠标停在那一行上、键盘焦点在那一行里：不计时，离开后重新数；
 * - 又删了一样、「已撤回删除「X」」出来：都重新数；撤回进行中不收；
 * - **撤回失败、被拦、删除没存上那几句不自己收**，等作者点 ×（CONTROL 11-21 定，单子「交活回复」；同设置面板 `SAVED_NOTICE_MS` 那条规矩）：
 *   一句自己消失的报错，作者回头看到的是一块空白，会读成撤回成了。~~失败那一句同样 5 秒后收~~。
 */
export const DELETE_UNDO_DISMISS_MS = 5000;
