import { UNDO_KEYS, keysLabel } from "../shortcuts";
import { useSyncExternalStore } from "react";
import type { BatchDeletionImpact } from "../api/writes";
import type { PlanNode } from "../types";
import type { PickState } from "../variants/listSelection";

/**
 * 故事线中间那棵大纲树的多选删除（BATCHDELETE 第 4 步 4c，作者 11-21「正文、故事线、大纲……都要支持批量删除」；单子 `orders/order-batch-delete-4.md`，
 * PLAN 8.2 故事线那一行）。勾选、Shift 区间、全选、Esc 都用共用件（`variants/listSelection.tsx`，4a，不改）；这里是大纲这一页自己的那几样：
 * - 一行一行的勾怎么画不连累整棵树重画（`PickStore`）：大纲一行是 `memo` 的，1,500 行（`OutlineWorkbench.tsx` 打字卡那一条），勾一下只有那几行跟着变；
 * - 那一个框说什么（`outlineBatchPrompt`）：数读后端的批量影响面（`POST /deletions/impact` 的「计划节点」那一段：子树并集、对应正文），读不回来不印 0；
 * - 删完焦点落到哪（`landingAfterBatch`）：批里最前那一行的上一个还在的节点，同退格删的落点。
 * 撤回进大纲自己的撤回栈、一步回整批（`undo.ts` 的 `deleteBatch`），不进底下那一行——大纲的删除一直是 ⌘Z 撤（PLAN 8.2）。
 */

/** 每一行勾没勾，按节点 id 读；多选没开是 `null`（行前不画勾）。 */
export type PickStore = {
  set: (on: boolean, picked: ReadonlySet<string>) => void;
  subscribe: (listener: () => void) => () => void;
  read: (id: string) => PickState | null;
};

export function createPickStore(): PickStore {
  let on = false;
  let picked: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  return {
    set: (nextOn, nextPicked) => {
      on = nextOn;
      picked = nextPicked;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: (id) => (on ? (picked.has(id) ? "all" : "none") : null),
  };
}

/** 这一行的勾（读的是一个字串：勾了别的行，这一行的值不变，`useSyncExternalStore` 不叫它重画）。 */
export function usePick(store: PickStore, id: string): PickState | null {
  return useSyncExternalStore(store.subscribe, () => store.read(id), () => null);
}

/** 名字：五个以内全列，多了列前五个、后面「等 N 个」（同删章那一个框）。 */
const NAMES_LISTED = 5;
const nameOf = (node: PlanNode): string => `「${node.title.trim() || "未命名节点"}」`;

/**
 * 那一个框（`ConfirmDeleteDialog` 照摆换行，版式同删章那一个）：标题、空行、删了哪几个、「会受影响：」、缩进两格的数（0 的也印）、空行、收尾一句。
 * 数是后端那一份的「计划节点」那一段：`children` 是勾了的那几个底下一起删掉的（子树并集，勾了的本身不算），`textRefs` 是一起没了的对应正文。
 * `impact` 是 `null`（没读回来）：「会受影响：」下面只写一句没能算出来、一个数都不印。批里有已经不在的（`missing`）说一声。
 */
export function outlineBatchPrompt(nodes: readonly PlanNode[], impact: BatchDeletionImpact | null): { title: string; message: string } {
  const names =
    nodes.length <= NAMES_LISTED ? nodes.map(nameOf).join("、") : `${nodes.slice(0, NAMES_LISTED).map(nameOf).join("、")} 等 ${nodes.length} 个`;
  const counts = impact?.sections.find((one) => one.kind === "planNode")?.impact ?? {};
  const lines = [
    `删除这 ${nodes.length} 个节点？`,
    "",
    names,
    "",
    "会受影响：",
    ...(impact === null
      ? ["  会一起删掉几个子节点、少掉几处对应正文，这次没能算出来"]
      : [`  ${counts.children ?? 0} 个子节点会一起删掉`, `  ${counts.textRefs ?? 0} 处对应正文会消失`]),
    "",
    `节点下面的子节点会一起删除。可以用 ${keysLabel(UNDO_KEYS)} 撤回整批。`,
  ];
  if (impact !== null && impact.missing.length > 0) lines.push("", `其中 ${impact.missing.length} 项已经不在了，上面的数不算它们。`);
  return { title: "删除节点", message: lines.join("\n") };
}

/**
 * 删完焦点落到哪（PLAN 8.2「落到批里最前那个节点的上一个还在的节点，同 Backspace 删的落点」）：`flat` 是删之前摊平的那一串（屏幕上的先后），`doomed` 是这一批
 * 连子树一起要没的。从批里最前那一行往上找第一个还在的；上面一个都不剩就往下找；全没了是 `null`。
 */
export function landingAfterBatch(flat: readonly string[], doomed: ReadonlySet<string>): string | null {
  const first = flat.findIndex((id) => doomed.has(id));
  if (first < 0) return null;
  for (let at = first - 1; at >= 0; at -= 1) if (!doomed.has(flat[at])) return flat[at];
  for (let at = first + 1; at < flat.length; at += 1) if (!doomed.has(flat[at])) return flat[at];
  return null;
}
