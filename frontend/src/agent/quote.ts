import { OFFER_DIRECTIONS, type Direction, type DirectionPick } from "./directions";
import type { Round } from "./rounds";

/**
 * 对话气泡顶上那一条引用块（作者 10-11：「在卡片上附理由重新修改后……UI上没有显示是针对哪一个卡片的修改，容易让用户困惑，请在输入中可以
 * 加上引用回复之类的 Blockquotes，类似：｜ 卡片：星见 巡 ……点击引用块时可以跳转到上文内容」；选方向时「也应用类似的 blockquotes，在气泡中
 * 标明用户选择的是在引用上文的方向选择」）。
 *
 * - **哪几路带**：卡上继续抽卡（写字、不写字）、胶囊那一颗、多选逐条、「让 agent 按新原文重出」——都经 `onRefine` 发，带卡；点 AI 给的
 *   方向、「其他：我自己说」框里发的，带方向块。**底下大输入框打字发的不带**：分不出作者是不是在回哪一块（CONTROL 10-11）。
 * - **指向谁、显示什么这一侧交**（`forwardedProps.quote`，`transport.ts`），后端核过「指向的东西在这条对话里」才存（`round_quote`），
 *   读对话时每一轮回一格 `quote`。作者那句话本身一个字不改，引用不拼进去。
 * - 本次会话里发的轮次，用发送那一刻交出去的那一份（`buildRounds` 的 `sentQuotes`，同 `contextText` 按发送顺序配回）。
 */

/** 发出去的那一份：引用的是哪一块、气泡上显示什么。 */
export type QuoteTarget = {
  readonly kind: "card" | "direction";
  /** `card`：那一条提议的 id；`direction`：那一次 `offer_directions` 的工具调用 id（`ToolTrace.callId`）。 */
  readonly targetId: string;
  /** 「卡片：」「方向：」后面那几个字。存当时的快照：卡以后改名，气泡上照旧是当时的。 */
  readonly label: string;
};

/** 一轮带着的那一份：多一格 `choice`——方向块上点的是哪一个方向的 id，「其他：我自己说」和卡是 `null`。 */
export type RoundQuote = QuoteTarget & { readonly choice: string | null };

const PREFIX: Record<QuoteTarget["kind"], string> = { card: "卡片：", direction: "方向：" };

/** 引用块上那一行字：`卡片：星见 巡`、`方向：收得更冷 / 放出火气`。 */
export function quoteText(quote: QuoteTarget): string {
  return `${PREFIX[quote.kind]}${quote.label}`;
}

/** 卡那一路：标题用那张提议卡头上显示的那个（`ChangeListPanel` 的 `cardSubject`，经会话上记着的 `LiveFace.title` 取）。 */
export function cardQuote(itemId: string, title: string): QuoteTarget {
  return { kind: "card", targetId: itemId, label: title };
}

/**
 * 方向那一路：这一块里 AI 给的几个方向的标题，按给的先后用「 / 」连起来。
 *
 * ~~`方向：<那一块的问题>`~~——`offer_directions` 的参数里只有 `{id, title, note}`（`contracts/agent-directions.json`），没有「问题」那一格
 * （CONTROL 10-11：没有的话看参数里有什么能让作者认出是哪一块，别发明字段）。几个标题连在一起，就是作者在那一块上看见的那几行，认得出是
 * 哪一块；选的是哪一个，作者那句话里已经说了（「按『……』这个方向写」）。太长由气泡一行截断。
 */
export function directionsQuote(callId: string, directions: readonly Pick<Direction, "title">[]): QuoteTarget {
  return { kind: "direction", targetId: callId, label: directions.map((one) => one.title).join(" / ") };
}

/** 本次会话里发出去的那一轮带着什么：方向块按这一次选的是哪一个配上 `choice`（读回来的轮次由后端给）。 */
export function sentQuote(quote: QuoteTarget | null, direction: DirectionPick | null): RoundQuote | null {
  if (quote === null) return null;
  return { ...quote, choice: quote.kind === "direction" && direction?.kind === "offered" ? direction.id : null };
}

/** 读回来那一格。认不出（旧后端没这一格、形状不对）就是 `null`：不画引用块，不编一个。 */
export function parseRoundQuote(value: unknown): RoundQuote | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, targetId, label, choice } = value as Record<string, unknown>;
  if (kind !== "card" && kind !== "direction") return null;
  if (typeof targetId !== "string" || targetId === "" || typeof label !== "string" || label === "") return null;
  return { kind, targetId, label, choice: typeof choice === "string" ? choice : null };
}

/**
 * 引用的那张卡 / 那一块方向在屏幕上的哪一轮里（那一轮的 `id`）：卡认的是哪一轮的回复里记下了这一条提议（`proposedItemId`），方向块认的是
 * 哪一轮里那一次 `offer_directions`（`callId`）。**找不到就是 `null`**——那一轮被删了，引用块照显示、点不动（CONTROL 10-11）。
 */
export function quoteHome(rounds: readonly Pick<Round, "id" | "segments">[], quote: QuoteTarget): string | null {
  const home = rounds.find((round) =>
    round.segments.some(
      (segment) =>
        segment.kind === "tool" &&
        (quote.kind === "card"
          ? segment.tool.proposedItemId === quote.targetId
          : segment.tool.name === OFFER_DIRECTIONS && segment.tool.callId === quote.targetId),
    ),
  );
  return home?.id ?? null;
}

/** 方向块上「选了哪个」的记号：点了 AI 给的哪一个，或者「其他」和作者写的那段话。 */
export type DirectionMark = { readonly kind: "offered"; readonly id: string } | { readonly kind: "custom"; readonly text: string };

/**
 * 每一个方向块（按工具调用 id）最近那一次选的是哪一个——**记号跟最近那一轮走**：改选（再点另一个）是又发了一轮，后面那一轮说了算。
 * 刷新之后方向块照它标出来（~~只活在这次打开里~~，作者 10-11 这一单起存了）。「其他」的那段话就是那一轮作者说的话。
 */
export function directionMarks(rounds: readonly Pick<Round, "quote" | "question">[]): ReadonlyMap<string, DirectionMark> {
  const marks = new Map<string, DirectionMark>();
  for (const round of rounds) {
    const quote = round.quote ?? null;
    if (quote === null || quote.kind !== "direction") continue;
    marks.set(
      quote.targetId,
      quote.choice === null ? { kind: "custom", text: round.question } : { kind: "offered", id: quote.choice },
    );
  }
  return marks;
}
