import { cardContext } from "./cardTemplates";
import { activeTabOf, type FloatLayout } from "./floatLayout";
import type { ContextAddition, Work } from "./types";

/**
 * 浮窗里开着的卡 → 协作上下文的**第三个来源**（F5，设计 `docs/float-cards-design.md` §7、§12）。交出去的是条目 id + 段，
 * 由 `session.tsx` 的 `applyContextOverrides` 单独收下（**不塞进 `session.contextAdditions`**：不算「已手动改动」、「重置」不清它、
 * 关标签页 / 换卡 / 关窗口它自己就没了）。
 *
 * - **每个窗口都算，开着的和最小化的一样**（作者 09-29：「最小化的窗口也算进上下文」）。最小化是「先收起来」，不是「不要了」；
 *   何况刷新之后窗口一律以最小化回来，只算开着的那几个的话，刷一下上下文就悄悄少一截。
 * - **只算各自当前那个标签页**：同一个窗口里没在显示的标签页不算（设计 §4：⌘ 点在后台开的那一页不会悄悄多塞一条进去）。
 * - 进哪一条由模板说（`cardTemplates.ts` 的 `context`）；说 `null` 的不进（写作守则）；卡已经不在了的不进（那一页是占位）。
 * - 按条目 id 去重：两个窗口开着同一张卡，是一条。
 * - 先后按窗口**建的**先后（窗口 id 是 ULID），不按上下层：点一下窗口就把它提到最上面，清单不该跟着跳。
 */
export function floatContextAdditions(layout: FloatLayout, work: Work): ContextAddition[] {
  const windows = [...layout.windows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set<string>();
  const additions: ContextAddition[] = [];
  for (const win of windows) {
    const card = activeTabOf(win).card;
    if (card === null) continue;
    const addition = cardContext(work, card);
    if (addition === null || seen.has(addition.id)) continue;
    seen.add(addition.id);
    additions.push(addition);
  }
  return additions;
}
