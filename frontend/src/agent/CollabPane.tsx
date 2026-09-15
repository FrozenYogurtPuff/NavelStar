import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ComposerSlotProvider, useComposerSlot } from "./composerSlot";

/**
 * 侧栏里的协作这一格（B8-3，`design.md` §13.2；D60、D63、D66、D68、D69；作者 2026-09-15 第 4、5 条）。
 *
 * 作者：「将协作作为侧边栏唯一的section，去掉标头的 toggle 协作 板块。直接就是下面的历史和协作主界面（参考原型D）。」
 * 「删除历史部分的折叠=返回逻辑，严肃按照原型D的模式改造。以后侧边栏就是原型D那样，点击之后进去是协作具体历史，返回是
 * 历史条目记录。」
 *
 * 三种视图，照原型 D（`prototypes/collab-history/d/index.tsx` 的 `CombinedPane`）：
 *
 * - **正在说的那一条**（平时停在这里）：抬头「‹ 历史 · 章名 / 第一句 · ＋ 新对话」不随对话滚，对话在自己的滚动区里。
 * - **目录**、**只读那一条**：由 `CollabHistory` 画（抬头、滚动区、只读底栏都在它那边）。
 *
 * **正在说的那一条一直挂着**（作者 2026-09-11：runtime、正在跑的那一轮、还没落库的轮次不能丢），看目录或只读那一条时
 * 用 `hidden` 藏起来。`display: none` 会把滚动位置丢掉，所以它自己的位置在这里记着（滚动时记、回来时还），D66。
 *
 * 落点（§13.2 那张表里「正在说的那一条」那几行）：
 *
 * - 回来（目录里点「当前」、只读那一条点「返回当前」）：离开时的位置。
 * - `landing` 给 `land`（从目录 / 只读那一条里发了一句、或者「让 agent 按新原文重出」）：等新的那一轮出来，把它的顶端
 *   放在可视区顶端下方 10px（同导航条的落点）。
 * - `landing` 给 `bottom`（「接着这条说」）：等**那一条**的轮次读回来，停在最底下（原型 D：「打开一条就停在最底下」）。换过去
 *   那一下手上的轮数还是上一条的，只看「有没有轮次」会当场落在上一条的高度上。换章不给：光标换章不许把侧栏拽走
 *   （`VariantAWrite.test`「光标换章不会把侧栏拽走」），照今天。
 * - `landing` 给 `top`（「＋ 新对话」）：顶上。浏览器里空的那一条自己就顶到头了，可记下的位置不一定跟着清（内容缩短、位置
 *   被夹回去那一下不保证有滚动事件），下次回来会把上一条的位置写回去，所以明写。
 *
 * **输入框**：创作页的输入框照旧 portal 到正文底下（`composerSlot`，作者 2026-09-10）；故事计划页、世界观页没有那个挂点，
 * 这一格在自己最底下留一个，输入框三种视图下都在（作者 2026-09-11：「底栏总是出现」）。
 */
export type PaneView =
  | { readonly kind: "live" }
  | { readonly kind: "index" }
  | { readonly kind: "thread"; readonly id: string };

/**
 * 正在说的那一条要换的落点；`token` 每要一次加一。`threadId`：要落在哪一条上（「接着这条说」换了一条）——换过去那一下上层
 * 手上的轮数还是上一条报的（新那一条挂上、报一次之前），得等这一条报上来再落。
 */
export type LiveLanding = {
  readonly kind: "land" | "bottom" | "top";
  readonly token: number;
  readonly threadId?: string;
};

/** 跳过去之后卡片顶端离可视区顶端留多少，同导航条（`JumpRail` 的落点、原型 D 的 `LANDING_MARGIN`）。 */
const LANDING_MARGIN = 10;

export function CollabPane({
  view,
  chapterLabel,
  title,
  onHistory,
  newThread,
  live,
  history,
  liveRoundCount,
  liveThreadId,
  landing,
  nextRound,
}: {
  view: PaneView;
  /** 正在说的那一条钉在哪一章（抬头那一行小字）；认不出就 `null`。 */
  chapterLabel: string | null;
  /** 正在说的那一条的第一句；一句都还没说是 `null`（抬头写「新对话」，同原型 D）。 */
  title: string | null;
  /** 「‹ 历史」：进目录。 */
  onHistory: () => void;
  /** 「＋ 新对话」：按不按得下、按了做什么（D68）。 */
  newThread: { blocked: boolean; onNew: () => void };
  /** 正在说的那一条（`CollabThread`）。 */
  live: ReactNode;
  /** 目录 / 只读那一条（`CollabHistory`）；在正在说的那一条上时不画。 */
  history: ReactNode;
  /** 正在说的那一条现在有几轮：落点要等新的那一轮 / 读回来的轮次出来。 */
  liveRoundCount: number;
  /** 手上的轮数（`liveRoundCount`）是哪一条报的；还没报过是 `null`。 */
  liveThreadId: string | null;
  landing: LiveLanding | null;
  /**
   * 正在说的那一条最后那张「下一轮」卡（B8-4，D64）：排在对话后面、同一个滚动区里，跟着正在说的那一条藏（目录、只读那一条
   * 里没有它），不进导航条（导航条只数 `CollabThread` 里的轮次）。
   *
   * 挂在这一格上、不挂进 `CollabThread`：那一格按 `threadId` 重挂，还要等认出是哪一条、停用时对话那一片干脆不挂——卡要是
   * 跟着它，换章时会自己收回去、开页那一刻还不在。
   */
  nextRound?: ReactNode;
}) {
  const outerSlot = useComposerSlot();
  const [paneSlot, setPaneSlot] = useState<HTMLElement | null>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const liveTop = useRef(0);
  const isLive = view.kind === "live";

  // 回到正在说的那一条：还原离开时的位置（D66）。
  useLayoutEffect(() => {
    if (!isLive) return;
    const pane = liveRef.current;
    // 位置没变就不写：别的地方数「谁被滚过」（`VariantAWrite.test`「光标换章不会把侧栏拽走」一族）。
    if (pane !== null && pane.scrollTop !== liveTop.current) pane.scrollTop = liveTop.current;
  }, [isLive]);

  // 要一个落点：记下要的时候有几轮；新的那一轮 / 读回来的轮次出来之后再落。
  const pending = useRef<{ kind: LiveLanding["kind"]; token: number; from: number; thread?: string } | null>(null);
  const token = landing?.token;
  useLayoutEffect(() => {
    if (landing === null) return;
    pending.current = { kind: landing.kind, token: landing.token, from: liveRoundCount, thread: landing.threadId };
    // `landing` 整个对象不进依赖：同一次要求只认一次（`token`）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  useLayoutEffect(() => {
    const want = pending.current;
    const pane = liveRef.current;
    if (want === null || pane === null || !isLive) return;
    if (want.kind === "top") {
      pending.current = null;
      if (pane.scrollTop !== 0) pane.scrollTop = 0;
      liveTop.current = 0;
      return;
    }
    if (want.kind === "bottom") {
      if (want.thread !== undefined && liveThreadId !== want.thread) return;
      if (liveRoundCount === 0) return;
      pending.current = null;
      if (pane.scrollTop < pane.scrollHeight - pane.clientHeight) pane.scrollTop = pane.scrollHeight;
      liveTop.current = pane.scrollTop;
      return;
    }
    if (liveRoundCount <= want.from) return;
    pending.current = null;
    const cards = pane.querySelectorAll<HTMLElement>("[data-round-index]");
    const last = cards[cards.length - 1];
    if (last === undefined) return;
    const target = last.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - LANDING_MARGIN;
    const next = Math.max(0, target);
    if (Math.abs(pane.scrollTop - next) > 0.5) pane.scrollTop = next;
    liveTop.current = pane.scrollTop;
  }, [liveRoundCount, liveThreadId, isLive, token]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div hidden={!isLive} data-collab-view="live" className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-1.5 border-b border-[#e6ddd2] px-2 py-1.5">
          <button
            type="button"
            onClick={onHistory}
            className="flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1.5 text-[12px] text-[#75695f] transition hover:bg-[#ede6dc]"
          >
            <span aria-hidden="true" className="text-[14px] leading-none">
              ‹
            </span>
            历史
          </button>
          <div className="min-w-0 flex-1">
            {chapterLabel !== null && <div className="truncate text-[11px] text-[#a0958a]">{chapterLabel}</div>}
            <div className="truncate text-[13px] font-medium text-[#3f4844]">{title ?? "新对话"}</div>
          </div>
          {/*
            作者 2026-09-12 选中的那一屏：「▸ 历史          ＋ 新对话」——历史在左、新对话在右。照原型 D 换成抬头之后
            这两样还在同一行（D68）；目录抬头上另有一颗。
          */}
          <button
            type="button"
            disabled={newThread.blocked}
            onClick={newThread.onNew}
            className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#8b5716] transition hover:bg-[#efe7db] disabled:cursor-default disabled:text-[#c4bab0] disabled:hover:bg-transparent"
          >
            ＋ 新对话
          </button>
        </header>
        <div
          ref={liveRef}
          data-collab-scroll="live"
          onScroll={(event) => {
            liveTop.current = event.currentTarget.scrollTop;
          }}
          className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3"
        >
          <ComposerSlotProvider slot={outerSlot ?? paneSlot} floating={outerSlot !== null}>
            {live}
          </ComposerSlotProvider>
          {nextRound !== undefined && <div className="mt-3">{nextRound}</div>}
        </div>
      </div>
      {!isLive && <div className="flex min-h-0 flex-1 flex-col">{history}</div>}
      {outerSlot === null && (
        // 故事计划页、世界观页：输入框的挂点在这一格最底下，三种视图下都在。空的时候（停用、还在认哪一条）收掉。
        <div ref={setPaneSlot} className="shrink-0 border-t border-[#e6ddd2] px-3 py-2 empty:hidden" />
      )}
    </div>
  );
}
