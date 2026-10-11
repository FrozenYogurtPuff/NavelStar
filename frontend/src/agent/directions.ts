/**
 * 「先给方向，再写全文」里那几个可以点的方向（T8-b，设计见
 * `.trellis/tasks/09-18-ai-tools-rework/design-t8-directions-first.md` 第 3 节）。
 *
 * 作者说一句「这段写得克制一点」，AI 不再直接写三份全文（三千字的一段要写九千字，
 * 而其中两份从第一句就不是他要的），改成先调 `offer_directions` 给 2–3 个方向、每个
 * 一两句话；作者点一个，AI 这一轮才写全文。
 *
 * ## 这一层只做两件事
 *
 * 把那一次工具调用的参数**读出来**，和把点下去要说的那句话**拼出来**。渲染在
 * `CollabRound.tsx`，发送走 `pendingAsk` 那条现成的路。
 *
 * ## 方向不是提议
 *
 * 它不进变更清单、没有采纳 / 放弃、不画 diff、live 也不跳它（设计 §7）。所以这里既不
 * 碰 `ChangeItemView`，也不碰 `liveTarget` 那一族——它只是一次工具调用的记录。
 */

import type { QuoteTarget } from "./quote";

/** 工具名。**只有这一处写死它**：认这一次调用靠的就是这个串。 */
export const OFFER_DIRECTIONS = "offer_directions";

export type Direction = {
  id: string;
  title: string;
  /** 一两句话，说清这个方向会怎么改。可以是空串——那时只画标题。 */
  note: string;
};

/**
 * 作者这一轮是照哪个方向说的（随这一轮的消息一起发出去，走 `forwardedProps`）。
 *
 * - `offered`：点了 AI 给的那几个方向里的一个。`id` 进 `forwardedProps.chosenDirectionId` 给模型认。
 * - `custom`：一个都没选，点了「其他：我自己说」、自己写了一段（作者 2026-09-28：「用户可以输入自己想要的。这个参数不需要工具调用时
 *   提供，而是自带的」）。那段话原样就是这一轮的消息，`forwardedProps.customDirection` 为 `true`、不带 `chosenDirectionId`——后端
 *   据此在开场里说「作者没选那几个方向，这一轮他说的就是他自己的要求，照它动手，别再给方向」（CONTROL 定的约定）。
 *
 * **写成一格并集，不是并排几格 `string | null`**：作者一次只能照一个方向说——并排几格的话，「两样都带」在类型上写得出来，
 * 发出去后端得替前端猜以哪一格为准。
 */
export type DirectionPick = { kind: "offered"; id: string } | { kind: "custom" };

/**
 * 作者在这一块上点定了：选的是哪个（`pick`），这一轮要说的话（`text`）。话由这一块拼好交出去——点方向是
 * `directionSentence(标题)`，「其他」是作者写的那段原样。
 *
 * `quote`：气泡顶上那一条引用块（作者 10-11，`quote.ts` 的 `directionsQuote`），指着这一块；这一块的工具调用 id 不知道时是 `null`。
 */
export type PickDirection = (pick: DirectionPick, text: string, quote: QuoteTarget | null) => void;

/** 方向后面**固定**多出来的那一项（不来自工具参数，永远排在最后）。 */
export const OWN_DIRECTION = "其他：我自己说";
/** 点开「其他」那个框里的占位字。 */
export const OWN_DIRECTION_PLACEHOLDER = "想怎么改？直接写给它";

/**
 * 发出去之后那一块上摆的「你选了：其他——……」里那一截：作者那段话的前 `max` 个字（按字数，不按 UTF-16 码元——一个表情不劈成两半），
 * 换行和连着的空白压成一个空格；截了就接一个「…」。
 */
export function ownExcerpt(text: string, max = 20): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max).join("")}…`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (source: Record<string, unknown>, key: string): string =>
  typeof source[key] === "string" ? (source[key] as string) : "";

/**
 * 这一次调用给了哪几个方向。认不出来就是**空数组**——上面那一层据此整块不画。
 *
 * `args` 是模型送进去的原样 JSON 文本（`ToolTrace.args`），所以这里要自己解析、自己
 * 验型。**坏参数一律当没有**，不画半个选项：一个没有标题的方向点下去，发出去的是
 * 「按『』这个方向写」。
 *
 * **个数不在这里卡。** 设计里「2–3 个」是后端那一侧的校验（少于 2 个或多于 3 个当场
 * 回错，T8-a）。这一侧照收：真出了 4 个，作者看见 4 个总比看见 0 个强——而「后端漏了
 * 校验」这件事有它自己的判据，不该由这一层顺手挡掉（挡掉之后那道漏洞永远没人发现）。
 *
 * 重复的 id 会**只留第一个**：id 是点下去要发回去的那一格，两个一样的 id 发出去的是
 * 同一句话，作者却以为自己选了不同的方向。
 */
export function directionsOf(args: string): Direction[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return [];
  }
  if (!isRecord(parsed)) return [];
  return directionsIn(parsed["directions"]);
}

/**
 * 同一份验型，**给已经解析好的那一格用**。
 *
 * 两个入口：上面那个（渲染，拿到的是 `ToolTrace.args` 那串原样 JSON），和「过程」里
 * 那条工具摘要（`agent/toolSummary.ts`，它拿到的 args 已经 `JSON.parse` 过了）。
 * 两处各验一份的话，哪天「一条方向要算数得有什么」改了，只会改得动一处——而两处说的
 * 是同一件事：**这次调用到底给出了几个能用的方向**。
 */
export function directionsIn(listed: unknown): Direction[] {
  if (!Array.isArray(listed)) return [];

  const seen = new Set<string>();
  const found: Direction[] = [];
  for (const one of listed) {
    if (!isRecord(one)) continue;
    const id = str(one, "id");
    const title = str(one, "title");
    // 没有 id 就发不回去，没有标题就没有话可说——两样缺一样，这一条整条不画。
    if (id === "" || title === "" || seen.has(id)) continue;
    seen.add(id);
    found.push({ id, title, note: str(one, "note") });
  }
  return found;
}

/**
 * 点下去那一句话。
 *
 * 标题**带在话里**，不是只发一个 id：那一轮的开场里后端会写明选的是哪一个
 * （`chosenDirectionId`），但作者自己在对话上看到的得是人话——一行只有 id 的消息，
 * 他过两天回头翻这条对话完全读不懂。
 */
export function directionSentence(title: string): string {
  return `按「${title}」这个方向写`;
}
