import type { CardExistenceImpact, Fetched } from "./api/writes";
import type { CardKind } from "./session";
import type { Tensed, Work } from "./types";

/**
 * 登场区间那道门里不碰 React 的那一半。
 *
 * 分出来是为了让「另一头从哪儿取」和「那句话怎么说」这两件事能被单独问一遍——
 * 它们各自都有一种**在界面上看不出来**的错法：
 *
 * - 另一头漏传，界面上那个数长得跟对的一模一样（后端把它当成不设限，照样回一个
 *   数）。守卫只能钉在发出去的**查询串**上。
 * - `snapshotsOutsideRange` 是改完之后落在区间外的**总数**，不是这一改新增的
 *   数。写成「这一改会让 N 份失效」是把绝对数当差值念，同样不会有任何一处报错。
 */

/** 一对**已经定好的**边界。两头都在，没有「这一头没提到」这回事。 */
export type ExistenceRange = {
  existsFrom: string | null;
  existsUntil: string | null;
};

/** 作者这一下动了哪一头。没提到的那一头保持原样——这是 PATCH 的语义。 */
export type ExistencePatch = Partial<ExistenceRange>;

/** 在盘上找这张卡。两种 kind 都是 `Tensed`，一处查找就够。 */
export function cardOf(work: Work, kind: CardKind, cardId: string): Tensed | null {
  const found =
    kind === "concept"
      ? work.concepts.find((one) => one.id === cardId)
      : work.relations.find((one) => one.id === cardId);
  return found ?? null;
}

/**
 * 把一笔 patch 补成一对完整区间。**这是「另一头从当前卡上取」唯一的一处。**
 *
 * 为什么非补不可：预检那条 GET（`fetchCardExistenceImpact`）的两个参数是**无条件
 * 覆盖**，漏传一个等于把那一头设成「不设限」，而不是「保持原样」。作者明明只动了
 * 退场时间，漏传 `exists_from` 就等于在问「假如这张卡从一开始就在场、到这一刻退
 * 场，会有几份落在外面」——问的是另一个问题，回来的是另一个数，而界面上那个数长
 * 得一模一样。
 *
 * 卡找不到就回 `null`：宁可让上面那道门走「这次没能算出来」，也不能拿一对瞎猜的
 * 边界去问。
 */
export function resolveExistenceRange(
  work: Work,
  kind: CardKind,
  cardId: string,
  patch: ExistencePatch,
): ExistenceRange | null {
  const card = cardOf(work, kind, cardId);
  if (card === null) return null;
  return {
    existsFrom: "existsFrom" in patch ? (patch.existsFrom ?? null) : card.existsFrom,
    existsUntil: "existsUntil" in patch ? (patch.existsUntil ?? null) : card.existsUntil,
  };
}

/**
 * 确认框里那句话。**协调端定的口径，别改成差值。**
 *
 * `snapshotsOutsideRange` 是改完之后落在区间外的**总数**（`backend/cards.py` 里
 * 对着整份 proposed 卡数了一遍 `standing_at(...) != "active"`）。手上没有差值，
 * 想要差值就得再发一发 GET 再相减——这一轮不做。所以只能说「改完之后有 N 份」，
 * 不能说「这一改会让 N 份失效」。
 */
export function outsideRangeSentence(count: number): string {
  return `改完之后，这张卡有 ${count} 个版本落在登场区间之外，读不到。`;
}

/** 这道门的裁决：直接写下去，还是先问作者一句。 */
export type ExistenceVerdict =
  | { decide: "apply" }
  | {
      decide: "ask";
      /** 算出来的那个数。算不出来时是 `null`——**不许拿 0 顶替**。 */
      count: number | null;
      message: string;
      /** 算不出来时补一句为什么；算出来了就没有这一格。 */
      detail: string | null;
    };

/**
 * 预检回来之后怎么办。
 *
 * 三条：
 * - `N === 0` → 直接写。没有代价的动作不该拦作者，弹一个「有 0 份会读不到」的框
 *   只会教会作者闭着眼睛点「仍然改」。
 * - `N > 0` → 摆确认，写那句绝对数的话。
 * - 读不回来 → **既不当成 0 放行，也不拦住不让改**。摆确认，那一格明说这次没能
 *   算出来，让作者自己决定。当成 0 放行是把一次「不知道」画成了「没事」。
 */
export function existenceGateVerdict(
  load: Fetched<CardExistenceImpact> | null,
): ExistenceVerdict {
  if (load === null || !load.ok) {
    return {
      decide: "ask",
      count: null,
      message: "这次没能算出来会有几个版本落在登场区间之外。",
      detail: "改还是不改由你定；改完之后可以回到这张卡上看一眼哪几刻还读得到。",
    };
  }
  const count = load.value.snapshotsOutsideRange;
  if (count === 0) return { decide: "apply" };
  return {
    decide: "ask",
    count,
    message: outsideRangeSentence(count),
    detail: null,
  };
}
