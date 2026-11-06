import type { ChangeItemView } from "./api/writes";
import { anchorChoices, itemLock, occurrenceLock, textLockAt, textSpans, type LockHow, type LockState, type LockTarget } from "./lockTouches";
import type { PlanChain } from "./planChain";

/**
 * 段号链（一章分几块写，`planChain.ts` 的 `needs`）上那一块此刻锁没锁（单子 order-fe-chain-lock-grey；CONTROL 10-27 合「一章分几块写」时记下的疑点）。
 *
 * ~~直接拿 `itemLock` 对着此刻的书量~~：前面几块还没采纳时，这一块的段号是叠着它们数的（AI 读到的是「书 + 前面几块」）。对着书量，量的是错位的那几段：
 * 第 3 章第一块插在第 1 段后面（两段）、第二块接在它后面（`after_paragraph: 3`），两块真落在书里第 1、2 段之间；对着书量第二块却量到第 3、4 段——
 * 只锁了第 3–5 段那一拍（和两块都不相交）时它错挂小锁、「连同它依赖的那几条一起采纳」被灰掉；锁了第 2 段那一拍（正好盖住）时又不挂，「连同……」
 * 照样能按（e2e `chain-lock.spec.ts` 两组都复现过）。
 *
 * 现在：链上每一块，在叠到它那一步的正文上找它碰到的那几截（同 `textSpans`），再把前面每一步改过的那一截一步一步往回换算，落回书里的位置，对着书里的
 * 节拍范围量（`textLockAt`）。同后端记提议那一刻的口径（`agent_tools.book_lock_target`：换算回原书再量）。
 *
 * 「连同……」会连带采纳前面那几块：**前面任一块锁着，这一块也算锁着**（卡上、胶囊上那颗都灰、说同一句）。不是说段号的那几样（计划节点那几类的链）照旧
 * 拿 `itemLock` 量——它们的 `target` 不说段号，对着书量就对。
 */

type Span = readonly [number, number];
type Edit = { readonly at: number; readonly removed: number; readonly added: number };
type Lock = { ref: LockTarget; how: LockHow; message: string };

/** 一步改了哪一截：前后两份正文的公共前缀、公共后缀之间（一条正文提议只改一处连着的那一截）。 */
function editBetween(before: string, after: string): Edit {
  const max = Math.min(before.length, after.length);
  let at = 0;
  while (at < max && before[at] === after[at]) at += 1;
  let tail = 0;
  while (tail < max - at && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { at, removed: before.length - at - tail, added: after.length - at - tail };
}

/**
 * 改之后那一份里的一截，换算回改之前那一份：改的那一截前面的照旧，后面的挪回去；落在改出来的那一截里的，算碰到被改掉的那一截（插入就是插入的那一点）。
 */
function back([begin, end]: Span, edit: Edit): Span {
  const map = (x: number, side: "begin" | "end"): number => {
    if (x <= edit.at) return x;
    if (x >= edit.at + edit.added) return x - edit.added + edit.removed;
    return side === "begin" ? edit.at : edit.at + edit.removed;
  };
  return [map(begin, "begin"), map(end, "end")];
}

const isText = (item: ChangeItemView): boolean => item.kind === "text.insert" || item.kind === "text.replace";

const chapterOf = (item: ChangeItemView): string | null => {
  const target = item.target as Record<string, unknown> | null;
  const id = target === null ? undefined : target.chapter_id;
  return typeof id === "string" && id !== "" ? id : null;
};

/**
 * 链上这一块（连同它前面那几块）锁没锁。`chain` 不是 `needs`（没有链、链断了）就照旧对着书量这一条自己。回法同 `itemLock`：第一处锁着的那一样和那一句，
 * 都没锁是 `null`。
 */
export function chainedLock(
  state: LockState,
  item: ChangeItemView,
  chain: PlanChain | undefined,
  /** 锚点不止一处时作者指的第几处（「就用这一处」那一颗、采纳兜底那一道，EXP-BATCH4 P4）：这一条自己照那一处量。不给照整张卡量。 */
  occurrence?: number,
): Lock | null {
  const own = (one: ChangeItemView) =>
    one === item && occurrence !== undefined
      ? occurrenceLock(state, one, occurrence)
      : itemLock(state, { kind: one.kind, target: one.target, payload: one.payload });
  if (chain === undefined || chain.of !== "needs") return own(item);
  const members = [...chain.steps.map((step) => ({ item: step.item, work: step.work })), { item, work: chain.work }];
  // 每一步改了哪一截：第 i 步落下之前是 members[i].work，落下之后是 members[i + 1].work。
  for (const [index, member] of members.entries()) {
    const chapterId = chapterOf(member.item);
    if (!isText(member.item) || chapterId === null) {
      const lock = own(member.item);
      if (lock !== null) return lock;
      continue;
    }
    const textAt = (at: number): string => members[at].work.chapters[chapterId] ?? "";
    const target = member.item.target as Record<string, unknown>;
    /*
      锚点不止一处（EXP-BATCH4 P4）：这一条自己、作者指了第几处就量那一处；链上别的那几块（没人指）每一处各量一遍，**每一处都锁着才算锁着**（同
      `lockTouches.ts` 的 `textTouches`）。~~按章末量~~。
    */
    const mine = member.item === item && occurrence !== undefined;
    const choices: Span[][] = mine
      ? [textSpans(textAt(index), target, occurrence)]
      : (anchorChoices(textAt(index), target) ?? [textSpans(textAt(index), target)]);
    const locks = choices.map((choice) => {
      let spans: Span[] = choice;
      for (let step = index - 1; step >= 0; step -= 1) {
        const edit = editBetween(textAt(step), textAt(step + 1));
        spans = spans.map((span) => back(span, edit));
      }
      return textLockAt(state, chapterId, spans);
    });
    if (locks.every((lock) => lock !== null)) return locks[0];
  }
  return null;
}
