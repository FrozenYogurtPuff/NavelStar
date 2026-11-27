import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { fetchTimeMoveImpact, type InvertedCard } from "../api/writes";
import type { SwappedCard } from "../changeList";
import { LAYER } from "../layers";
import { useSession, type WriteRefusal } from "../session";
import { needsAuthorWhy, timeMoveAsk, type TimeMoveAsk } from "../timeMove";

/**
 * 挪时间点那道门（EXP-BATCH3 单 10 · T6，单子 order-fe-structure-ops 第一条；合同 `contracts/structure-ops.json` 的 `timeMove`）。
 *
 * 拖一个时间点（`TimelineWorkbench`）、在 AI「挪时间点」那张卡上按「应用」（`VariantAWrite` 的 `applyToWork`）都走这一道，后果一样的两条路
 * 说一样的话（同 `ExistenceHost` 的理由）。时序：
 *
 * ```
 * gate(move, by)
 *   ├─ 挪不过去（文件夹不在了……）→ 回为什么，一笔不发
 *   ├─ settleWrites()                   ← 先把压着的那几笔推出去、等它们落定：后端是对着盘上那一份算的
 *   ├─ await GET location-impact        ← 屏幕上什么都没有
 *   ├─ 一张都不会颠倒 → 直接挪
 *   ├─ 会颠倒、作者在按 → 弹框点名那几张、说确认以后对调成什么样；取消一笔不发（时间轴本来就没动），确认带 confirmInverted 去挪
 *   ├─ 会颠倒、替 AI 按的那只手 → 不替作者确认，回 needs_author（合同 `timeMove.aiHand`），一笔不发
 *   └─ 读不回来 → 照挪：会颠倒的话后端 409，下面那一条接住
 * PUT 回 409（问完到挪之间别处改了）：作者在按的，照 409 点名的那几张再弹一次同一个框（`relocateTimeNode` 的 `askAgain`）。
 * ```
 */

/** 谁在按：作者自己（拖、卡上按「应用」），还是替 AI 按的那只手（`decide_proposals`、全自动替身，`aiDecisions.ts`）。 */
export type TimeMoveBy = "author" | "ai";

export type TimeMove = { id: string; parentId: string | null; position: number };

/**
 * 同 `applyToWork` 的口径：`true` = 那一笔排进写入链了（落没落盘看写入链）；`false` = 作者在框上按了取消，一笔没写；`WriteRefusal` = 一笔没往链上放，
 * 为什么在里面（替 AI 按的那只手碰上会颠倒的，带 `code: "needs_author"`）。
 */
export type TimeMoveGate = (move: TimeMove, by: TimeMoveBy, also?: TimeMoveAlso) => Promise<boolean | WriteRefusal>;

/**
 * 采纳 / 撤回一条「挪时间点」提议才有的两样（EXP-BATCH3 单 10 · T6，CONTROL 11-05 FSTRUCT-Q1；合同 `timeMove.application`）：
 * - `swapped`：撤回那一次挪时，采纳记录里记下的当场对调了的那几张卡。问出来会颠倒的**正好**是这几张（按 kind + id 比，不多不少）：自动带上
 *   `confirmInverted`、不弹框（对调回去就是原来的区间）。不一样（多了、少了）照常弹框；老记录没有这一格（`undefined`）也照常弹。
 * - `onSwapped`：挪成以后当场对调了哪几张，交回采纳那一路记进采纳记录。
 */
export type TimeMoveAlso = {
  swapped?: readonly SwappedCard[];
  onSwapped?: (cards: readonly SwappedCard[]) => void;
};

const cardKey = (card: { kind: string; id: string }) => `${card.kind}:${card.id}`;

/** 问出来会颠倒的那几张正好是记下的那几张（撤回那一次挪，不再弹框）。 */
function sameCards(asked: readonly InvertedCard[], recorded: readonly SwappedCard[] | undefined): boolean {
  if (recorded === undefined || asked.length !== recorded.length) return false;
  const kept = new Set(recorded.map(cardKey));
  return kept.size === recorded.length && asked.every((card) => kept.has(cardKey(card)));
}

/** 没有宿主时**抛**，理由同 `ExistenceHost`：默认放行的话，哪天落点挪到宿主外面，这道门就静悄悄不再拦了。 */
const TimeMoveContext = createContext<TimeMoveGate>(() => {
  throw new Error("TimeMoveHost 不在上面：挪时间点没有经过问颠倒那道门。");
});

export function useTimeMoveGate(): TimeMoveGate {
  return useContext(TimeMoveContext);
}

/**
 * 同一道门，**只问、不写**（采纳搬到后端第 5 批，单子 order-adopt-b5，CONTROL 11-27 定 ②）：卡上「应用」一条「挪时间点」提议，写那一笔在后端
 * （`POST /change-items/adopt`），前端只在调后端之前问作者。会颠倒、作者按取消交回 `null`（什么都不发、不打点）；不会颠倒或作者点「仍然挪」
 * 交回 `{ confirmInverted }`（空数组时不带，并进 `AdoptSeen` 交给后端）。
 */
export type TimeMoveAskFn = (move: TimeMove, swapped?: readonly SwappedCard[]) => Promise<{ confirmInverted?: string[] } | null>;

const TimeMoveAskContext = createContext<TimeMoveAskFn>(() => {
  throw new Error("TimeMoveHost 不在上面：挪时间点的采纳没有经过问颠倒那道门。");
});

export function useTimeMoveAsk(): TimeMoveAskFn {
  return useContext(TimeMoveAskContext);
}

type Asking = { ask: TimeMoveAsk; settle: (ok: boolean) => void };

export function TimeMoveHost({ children }: { children: ReactNode }) {
  const session = useSession();
  const [asking, setAsking] = useState<Asking | null>(null);
  // 往返回来的时候闭包里那份 session 可能已经旧了；`gate` 本身也要保持同一个身份（同 `ExistenceHost`）。
  const latest = useRef({ session });
  latest.current = { session };
  // 上一问还悬着又来一问：把上一个结成「取消」，否则那一趟会永远挂着。
  const pending = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback((cards: readonly InvertedCard[]): Promise<boolean> => {
    const book = latest.current.session.bookWork;
    return new Promise<boolean>((settle) => {
      pending.current?.(false);
      pending.current = settle;
      setAsking({ ask: timeMoveAsk(cards, book), settle });
    });
  }, []);

  const gate = useCallback<TimeMoveGate>(
    async (move, by, also = {}) => {
      // 挪不过去的当场说，不白等一趟落定。
      const early = latest.current.session.timeMovePlace(move.id, move.parentId, move.position);
      if ("why" in early) return early;
      await latest.current.session.settleWrites();
      // 落定以后时间轴可能又变过（压着的那几笔里就有挪动）：照**这一刻**的再算一次，问的和下面挪的是同一份先后。
      const place = latest.current.session.timeMovePlace(move.id, move.parentId, move.position);
      if ("why" in place) return place;
      const load = await fetchTimeMoveImpact(move.id, place);
      const cards = load.ok ? load.value : [];
      if (cards.length > 0 && by === "ai") return { why: needsAuthorWhy(cards), wait: false, code: "needs_author" };
      // 撤回一次确认过的挪：会颠倒的正好是当初对调的那几张 → 不再问（CONTROL 11-05）。
      if (cards.length > 0 && !sameCards(cards, also.swapped) && !(await ask(cards))) return false;
      // 往返回来之后落笔，用的是**这一刻**的 session（同 `ExistenceHost`）。
      const refused = latest.current.session.relocateTimeNode(move.id, move.parentId, move.position, {
        confirmInverted: cards.map((card) => card.id),
        ...(by === "author" ? { askAgain: ask } : {}),
        ...(also.onSwapped === undefined ? {} : { onSwapped: also.onSwapped }),
      });
      return refused ?? true;
    },
    [ask],
  );

  // 只问不写（第 5 批，单子 order-adopt-b5，CONTROL 11-27 定 ②）：挪不过去的直接放给后端判 `target_missing`，不在这里截胡。
  // 撤回时带 `swapped`：会颠倒的恰好是当初对调的那几张就不弹框（CONTROL 11-05 FSTRUCT-Q1）；多了或少了照常弹框。
  const askOnly = useCallback<TimeMoveAskFn>(
    async (move, swapped) => {
      const early = latest.current.session.timeMovePlace(move.id, move.parentId, move.position);
      if ("why" in early) return {};
      await latest.current.session.settleWrites();
      const place = latest.current.session.timeMovePlace(move.id, move.parentId, move.position);
      if ("why" in place) return {};
      const load = await fetchTimeMoveImpact(move.id, place);
      const cards = load.ok ? load.value : [];
      if (cards.length === 0) return {};
      if (sameCards(cards, swapped)) return { confirmInverted: cards.map((card) => card.id) };
      if (!(await ask(cards))) return null;
      return { confirmInverted: cards.map((card) => card.id) };
    },
    [ask],
  );

  const answer = (ok: boolean) => {
    if (asking === null) return;
    pending.current = null;
    setAsking(null);
    asking.settle(ok);
  };

  return (
    <TimeMoveContext.Provider value={gate}>
      <TimeMoveAskContext.Provider value={askOnly}>
      {children}
      {asking !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="挪时间点确认"
          className={`fixed inset-0 ${LAYER.confirm} grid place-items-center bg-(color:--c-172c2a)/35 p-6`}
        >
          <div className="w-[420px] max-w-full rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) p-6 shadow-2xl">
            <p className="text-[14px] leading-6 text-(color:--c-3f3934)">{asking.ask.lead}</p>
            {asking.ask.after !== "" && (
              <p className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-6 text-(color:--c-9a5a00)">{asking.ask.after}</p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => answer(false)}
                className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec)"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => answer(true)}
                className="rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition hover:bg-(color:--c-22403c)"
              >
                仍然挪
              </button>
            </div>
          </div>
        </div>
      )}
      </TimeMoveAskContext.Provider>
    </TimeMoveContext.Provider>
  );
}
