/**
 * 一个节拍的「范围」在屏幕上怎么引（CONTROL 2026-09-17 定，`design-proposal-cards.md §3.3`）。
 *
 * **全仓只有这一份**，两处在用：提议卡上「范围」那一行（`changeList.ts` 的 `rangeFace`，说的是
 * **状态**——这个节拍现在 / 采纳后管哪一段）和「过程」里 `propose_beat_add` /
 * `propose_beat_range` 的摘要（`agent/toolSummary.ts`，说的是**动作**——改为 / 清掉）。动词
 * 两处不同是对的；引文的写法必须是同一个函数：各写一份，作者在两处看到的是两种引法，而哪一处
 * 先漂了没有任何东西会说。守卫是 `beatRangeQuote.test.ts` 里那条「两处都走这一个函数」。
 *
 * 纯函数，不 import react、不 import session。
 */

/** 首、尾各引几个字。 */
const EDGE = 8;

/** 两头同为 `null` 的范围写什么（卡上那一行、`propose_beat_add` 没给 `range_text` 那一支）。 */
export const BEAT_RANGE_UNSET = "还没定范围";

/**
 * 引一段范围文字：`从「首 8 字」到「尾 8 字」`；**不超过 16 个字就整段引一次**：`「整段文字」`。
 *
 * **首尾都引，不只引起点**：一条只改末端的提议（把下一段也收进来，最常见的一种）起点没动，
 * 只引起点的话两侧逐字一样，作者看不出动了什么。
 *
 * 不超过 16 个字整段引：首 8 与尾 8 在那种长度上会重叠或正好拼成全文，拆成两截只会把同几个字
 * 印两遍。
 *
 * 引文里的换行（一处或连着几处）折成一个空格——这一行是单行布局；范围按段对齐，跨段的范围中间
 * 必有一个空行。**先折再数**：数的是屏幕上摆出来的那几个字。
 *
 * **按 `Array.from` 数字，不按 UTF-16**：`slice` 的边界落在代理对中间会切出半个字（同
 * `toolSummary.ts` 的 `clipAnchor`）。
 */
export function quoteBeatRange(text: string): string {
  const flat = text.replace(/(?:\r\n|\r|\n)+/g, " ");
  const chars = Array.from(flat);
  if (chars.length <= EDGE * 2) return `「${flat}」`;
  return `从「${chars.slice(0, EDGE).join("")}」到「${chars.slice(-EDGE).join("")}」`;
}
