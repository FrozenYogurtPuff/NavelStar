import type { InvertedCard } from "./api/writes";
import { buildTimeOrder } from "./model";
import type { Concept, Relation, Tensed, TimeNode } from "./types";

/**
 * 挪时间点会让卡的在场区间颠倒（EXP-BATCH3 单 10 · T6，单子 order-fe-structure-ops 第一条；后端那一半 be-structure，合同
 * `contracts/structure-ops.json` 的 `timeMove`）：前端这一侧认的几句话、怎么判一张卡颠倒、确认以后对调成什么样。
 *
 * - 判据同后端 `relocate_time_node`（合同 `timeMove.impact.cardNote`）：登场、退场时间都定了，挪之前不颠倒、挪之后登场排到退场后面。
 *   **问哪几张会颠倒照后端**（`GET …/location-impact`、409 的 `cards`），这里的判据只用在一件事上：确认以后本地把哪几张卡的起止对调
 *   （后端在同一个写事务里对调，回包只有 `{revision}`）——不另做一份「会不会颠倒」的结论给作者看。
 * - 确认以后：起止对调（作者 11-05 定 ③，合同 `timeMove.afterConfirm.value`）。
 */

/** 确认以后那几张卡怎么处理（合同 `timeMove.afterConfirm.value`）。代码只接这一种。 */
export const TIME_MOVE_AFTER_CONFIRM = "swap";

/**
 * 409 `card_existence_inverts` 的 `detail`（合同 `timeMove.refusal.detail`）：`{names}` 是那几张卡的名字（每张「」括起来、「、」连），
 * `{swaps}` 是确认以后每一张对调成什么样（`SWAP_LINE`，「；」连）。确认框照它拼：「要挪先确认；」前面那一句是头一段，后面那一截是对调成什么样。
 */
export const INVERTED_DETAIL = "挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：{names}。要挪先确认；确认后{swaps}。";

/** 确认框上每一张会颠倒的卡说一句对调以后的样子（合同 `timeMove.afterConfirm.line`）：从现在的退场时间到现在的登场时间。 */
export const SWAP_LINE = "「{title}」的在场区间改成从「{start}」到「{end}」";

const ASK_SPLIT = "要挪先确认；";

/** 时间点按故事先后的名次（同 `model.ts` 的 `pointRank` 那一份先后：时间轴先序展开，文件夹不算）。 */
export type PointRanks = ReadonlyMap<string, number>;

export const pointRanksOf = (timeNodes: readonly TimeNode[]): PointRanks =>
  buildTimeOrder({ timeNodes: [...timeNodes] }).rankOf;

type Range = Pick<Tensed, "existsFrom" | "existsUntil">;

function invertedUnder(card: Range, ranks: PointRanks): boolean {
  if (card.existsFrom === null || card.existsUntil === null) return false;
  const from = ranks.get(card.existsFrom);
  const until = ranks.get(card.existsUntil);
  return from !== undefined && until !== undefined && from > until;
}

/** 这一挪让它颠倒了：挪之前不颠倒、挪之后登场排到退场后面（合同 `timeMove.impact.cardNote`）。 */
export function invertsAfterMove(card: Range, before: PointRanks, after: PointRanks): boolean {
  return !invertedUnder(card, before) && invertedUnder(card, after);
}

/** 起止对调（合同 `timeMove.afterConfirm`：登场换成原来的退场、退场换成原来的登场）。 */
export function swapRange<T extends Range>(card: T): T {
  return { ...card, existsFrom: card.existsUntil, existsUntil: card.existsFrom };
}

/** 确认框上那几句（`TimeMoveHost`）：头一段点名那几张卡，第二段说确认以后各自对调成什么样。 */
export type TimeMoveAsk = { lead: string; after: string };

type Book = {
  concepts: readonly Pick<Concept, "id" | "existsFrom" | "existsUntil">[];
  relations: readonly Pick<Relation, "id" | "existsFrom" | "existsUntil">[];
  timeNodes: readonly Pick<TimeNode, "id" | "title">[];
};

/**
 * 照手上的书拼确认框那两段：名字用后端点名时给的 `title`（屏幕上的名字）；对调以后那一句照 `SWAP_LINE`，`{start}` 是这张卡现在的退场时间的名字、
 * `{end}` 是现在的登场时间的名字。书里找不到这张卡、或者它的起止有一头找不到名字的，那一张不说对调成什么样（名字照样点）。
 */
export function timeMoveAsk(cards: readonly InvertedCard[], book: Book): TimeMoveAsk {
  const names = cards.map((card) => `「${card.title}」`).join("、");
  const pointName = (id: string | null) => (id === null ? undefined : book.timeNodes.find((node) => node.id === id)?.title);
  const swaps = cards.flatMap((card) => {
    const held = (card.kind === "concept" ? book.concepts : book.relations).find((one) => one.id === card.id);
    const start = pointName(held?.existsUntil ?? null);
    const end = pointName(held?.existsFrom ?? null);
    if (start === undefined || end === undefined) return [];
    return [SWAP_LINE.replace("{title}", card.title).replace("{start}", start).replace("{end}", end)];
  });
  const whole = INVERTED_DETAIL.replace("{names}", names).replace("{swaps}", swaps.join("；"));
  const at = whole.indexOf(ASK_SPLIT);
  const lead = whole.slice(0, at);
  // 一张都说不出对调成什么样（书里都找不到）：第二段只剩「确认后。」，不摆。
  const after = swaps.length === 0 ? "" : whole.slice(at + ASK_SPLIT.length);
  return { lead, after };
}

/**
 * 替 AI 按「应用」的那只手碰上会颠倒的挪动：不替作者确认，卡上说这一句（合同 `timeMove.aiHand`）。报回去的 code 是 `needs_author`。
 */
export function needsAuthorWhy(cards: readonly InvertedCard[]): string {
  return `挪了以后${cards.map((card) => `「${card.title}」`).join("、")}的在场区间会颠倒，要作者自己确认`;
}
