import type { LiveDeckHandle, TogetherEnd } from "../agent/cardDecisions";

/**
 * live 里「一次采纳好几条」的两处共用的那一点：live 面板多选 ✓（`LiveProgressCard`）和胶囊上的 ✓✓「一次同意到这一条」
 * （`LiveHead`，作者 2026-09-27；~~`LiveCapsule`~~，2026-10-05 胶囊并进 live 卡的抬头）。
 *
 * **两处走的是同一个入口**：头一条那张卡登记上来的「一起采纳」（`adoptTogether`，同一套落定 / 重判 / 冻结 / 停下规矩；会话那一层
 * 包着它，走完切到最后一条写成的那一条的正式页面，见 `session.tsx` 的 `wrapLiveDeck`）。停下时说的也是同一种话——「停在第几条、
 * 第几处、为什么、后面几条没写、写成的不回滚」，只有开头那半句各说各的（「批量采纳停在选中的」「一次同意停在」）。
 */

/** 理由、报错那半句收尾的句号去掉：拼进整句时由这里补。 */
export const clause = (why: string) => why.replace(/[。.]+$/, "");

/**
 * 一趟批量停下那一句。`index` 从 0 数，是这一趟里的第几条；`done` 是停下之前已经做成的几条；`place` 是那一条在队列里第几处
 * （从 1 数，同「第 i / N 处」）。
 */
export function batchStopNote({
  lead,
  verb,
  index,
  total,
  place,
  why,
  done,
}: {
  /** 开头那半句，接「第 k / n 条」：「批量采纳停在选中的」「一次同意停在」。 */
  lead: string;
  /** ~~`"修改"`~~：多选那一颗作者 2026-10-11 改叫「重新抽卡」。 */
  verb: "采纳" | "重新抽卡";
  index: number;
  total: number;
  place: number;
  why: string;
  done: number;
}): string {
  const rest = total - (index + 1);
  const undone = verb === "采纳" ? "没有写" : "没有发";
  return [
    `${lead}第 ${index + 1} / ${total} 条（第 ${place} 处）：${clause(why)}。`,
    rest > 0 ? `后面 ${rest} 条${undone}。` : "",
    done > 0 ? (verb === "采纳" ? `已经写进作品的 ${done} 条不回滚。` : `已经发出的 ${done} 条照旧。`) : "",
  ].join("");
}

/**
 * 按给的次序逐条采纳 `itemIds`：拿**头一条**那张卡登记上来的「一起采纳」起跑。起不了（没人登记、那一条此刻采纳不了）回 `false`，
 * 一条都没动；起了回 `true`，走完 / 停下时调 `onEnd`。
 */
export function adoptInOrder(
  liveDeckFor: (itemId: string) => LiveDeckHandle | null,
  itemIds: readonly string[],
  onEnd: (end: TogetherEnd) => void,
): boolean {
  const together = itemIds.length === 0 ? null : (liveDeckFor(itemIds[0])?.adoptTogether ?? null);
  if (together === null) return false;
  together(itemIds, onEnd);
  return true;
}
