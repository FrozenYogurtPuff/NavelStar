import type { DeletionItem } from "../deleteMany";
import { nextUndoStamp } from "../variants/worldUndo";
import type { FieldValue, PlanNode } from "../types";
import type { Placement } from "./outlineModel";

/**
 * 大纲的撤回（⌘Z / ⇧⌘Z，作者 10-06 定的正式版）：每一步记下**怎么反着写回去**，撤回就是发一笔反向的真写入——不是留着一份旧树
 * 往回换（原型那样只在内存里撤，正式版改的是书）。
 *
 * - `create`：撤 = 删掉它；重做 = 原 id、原位置、原标题再建。
 * - `fields`：标题 / 摘要 / 对应时间，和详情栏里改的字段值（C2 B 步，`fieldValues`）。撤 = PATCH 回 `before`；重做 = PATCH 成
 *   `after`。连着打字算一步（`typing` 一样就并进上一步，只换 `after`），离开那个框（`endTyping`）就断开。
 * - `move`：缩进、提级、上下移、拖动。撤 = 挪回 `before`；重做 = 挪到 `after`。
 * - `delete`：删的时候要了墓碑（`tombstone`，删除落定时由写入链交回）。撤 = 照墓碑原样复原整棵子树连对应正文、时间点；重做 = 再删
 *   一次、换一张新墓碑。
 * - `deleteBatch`：多选一次删的那一批（BATCHDELETE 第 4 步 4c，PLAN 8.2 故事线那一行「撤回进大纲撤回栈，**一步**撤回整批」）。`batch` 是删完后端交回的
 *   批号（`POST /deletions`）。撤 = 整批拿回（`POST /deletions/{batchId}/restore`）；重做 = 同一批再删一次（不再问，同单个删除的重做）、换一个新批号。
 *
 * 详情栏里对应正文的加 / 删 / 改不进这一套（报告里写了为什么）。
 */
export type FocusTarget = {
  id: string;
  field: "title" | "body";
  /** 光标落在第几个字后面；`"end"` 是末尾。 */
  caret: number | "end";
};

/**
 * `fieldValues`：只放改到的那几格 `{字段 id: 值}`（`before` 里没填的格子是那一类的空值，撤回发它就是清掉）。它不走 `updateNode`，走
 * `setNodeFieldValues`（按线的模板校验），撤回 / 重做时分开发（`OutlineWorkbench` 的 `replay`）。
 */
export type FieldPatch = Partial<Pick<PlanNode, "title" | "body" | "timePointId">> & { fieldValues?: Record<string, FieldValue> };

/** 删除那一刻的墓碑：`undefined` 是删除还没落定（id 还没交回来），`null` 是落定了但没拿到。 */
export type TombstoneHold = { id: string | null | undefined };

export type UndoStep = (
  | { kind: "create"; node: PlanNode; focus: FocusTarget | null }
  | { kind: "fields"; id: string; before: FieldPatch; after: FieldPatch; focus: FocusTarget | null }
  | { kind: "move"; id: string; before: Placement; after: Placement; focus: FocusTarget | null }
  | { kind: "delete"; root: PlanNode; removed: PlanNode[]; tombstone: TombstoneHold; focus: FocusTarget | null }
  | { kind: "deleteBatch"; items: readonly DeletionItem[]; label: string; batch: TombstoneHold; focus: FocusTarget | null }
) & {
  /**
   * 这一步是第几下（`worldUndo.ts` 的 `nextUndoStamp`，同底下那一行「撤回删除 / 撤销」那一叠领的是同一个号）：⌘Z 拿它和那一叠比谁更近（UIPOLISH 返修 1）。
   * 记下、并进上一步（连着打字）、重做回来的那一刻领；`record` / `takeRedo` 写，别处不写。
   */
  at?: number;
};

export type UndoState = {
  past: UndoStep[];
  future: UndoStep[];
  /** 上一步是不是一段还没断开的打字；是的话记着是哪个节点的哪一格。 */
  typing: string | null;
};

export const EMPTY_UNDO: UndoState = { past: [], future: [], typing: null };

/**
 * 记一步。`typing` 给了、而且和上一步是同一段打字：并进上一步（`before` 留最早那一份，`after` 换成这一次），不另压一层——撤一下回到
 * 开始打字之前，而不是撤掉一个字。做了新的一步，重做那一叠就作废。
 */
export function record(state: UndoState, step: UndoStep, typing: string | null = null): UndoState {
  const top = state.past[state.past.length - 1];
  if (typing !== null && typing === state.typing && top?.kind === "fields" && step.kind === "fields" && top.id === step.id) {
    const merged: UndoStep = { ...top, after: { ...top.after, ...step.after }, at: nextUndoStamp() };
    return { past: [...state.past.slice(0, -1), merged], future: [], typing };
  }
  return { past: [...state.past, { ...step, at: nextUndoStamp() }], future: [], typing };
}

/** 这一段打字到此为止（离开了那个框）：下一次再打，哪怕还是同一格，也另起一步。 */
export function endTyping(state: UndoState): UndoState {
  return state.typing === null ? state : { ...state, typing: null };
}

/** 取出要撤的那一步（栈顶），它挪进重做那一叠。没得撤是 `null`。 */
export function takeUndo(state: UndoState): { state: UndoState; step: UndoStep } | null {
  const step = state.past[state.past.length - 1];
  if (step === undefined) return null;
  return { state: { past: state.past.slice(0, -1), future: [step, ...state.future], typing: null }, step };
}

export function takeRedo(state: UndoState): { state: UndoState; step: UndoStep } | null {
  const [step, ...rest] = state.future;
  if (step === undefined) return null;
  // 重做回来就是最近的那一下：换一个新号（就地写，撤回那一路靠这一步的身份认它）。
  step.at = nextUndoStamp();
  return { state: { past: [...state.past, step], future: rest, typing: null }, step };
}
