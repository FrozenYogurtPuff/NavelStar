import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ComposerSlotProvider,
  useComposerSlot,
  useComposerSlotCollapse,
  useComposerSlotFloating,
  useComposerSlotRevealsQuote,
} from "./composerSlot";
import { NoticeSlotProvider } from "./noticeSlot";
import { CompressButton } from "./CompactionBits";
import { useThreadTitle } from "./threadTitles";
import { TitleText } from "./TitleText";
/*
  ~~`COLLAB_HEADER_ROOM` / `CollabSplitHandle`：抬头下面那一格（「提议列表」卡、「上下文」摊开卡）的高度上限、和它与对话之间那条可拖的分割线~~——第二期（作者 11-15，
  单子 order-tabs 5.2「完全拿掉协作栏上半截的「提议列表」卡和「上下文」卡那两个容器」）：两张卡搬走了（提议 → 输入框上面那一条弹出来那一栏，上下文 → 弹窗），那一格和分割线
  跟着拆掉。
*/

/**
 * 侧栏里的协作这一格（B8-3，`design.md` §13.2；D60、D63、D66、D68、D69；作者 2026-09-15 第 4、5 条）。
 *
 * 作者：「将协作作为侧边栏唯一的section，去掉标头的 toggle 协作 板块。直接就是下面的历史和协作主界面（参考原型D）。」
 * 「删除历史部分的折叠=返回逻辑，严肃按照原型D的模式改造。以后侧边栏就是原型D那样，点击之后进去是协作具体历史，返回是
 * 历史条目记录。」
 *
 * 两种视图（~~三种~~ —— 作者 2026-09-16「去掉吧」，只读那一层整层拿掉）：
 *
 * - **正在说的那一条**（平时停在这里）：抬头「‹ 列表 · 章名 / 第一句 · ＋ 新对话」不随对话滚，对话在自己的滚动区里。~~抬头下面的「上下文」卡
 *   （作者 2026-09-17，`nextRound`）~~——第二期拿掉（上下文 → 弹窗，提议列表 → 输入框上面那一条弹出来那一栏）。
 * - **目录**：由 `CollabHistory` 画（抬头、滚动区都在它那边）。目录里点一行就是**进那条对话**，不再有只读那一片。
 *
 * **正在说的那一条一直挂着**（作者 2026-09-11：runtime、正在跑的那一轮、还没落库的轮次不能丢），看目录时
 * 用 `hidden` 藏起来。`display: none` 会把滚动位置丢掉，所以它自己的位置在这里记着（滚动时记、回来时还），D66。
 *
 * 落点（§13.2 那张表里「正在说的那一条」那几行）：
 *
 * - 回来（目录里点「当前」、目录读不回来时那一片底下的「返回当前」）：离开时的位置。
 * - `landing` 给 `land`（从目录里发了一句、或者「使用新版重做」）：等新的那一轮出来，把它的顶端
 *   放在可视区顶端下方 10px（同导航条的落点）。
 * - `landing` 给 `bottom`（目录里点一行进了那条对话）：等**那一条**的轮次读回来，停在最底下（原型 D：「打开一条就停在最底下」）。换过去
 *   那一下手上的轮数还是上一条的，只看「有没有轮次」会当场落在上一条的高度上。换章不给：光标换章不许把侧栏拽走
 *   （`VariantAWrite.test`「光标换章不会把侧栏拽走」），照今天。
 * - 落下之后内容还在长（提议卡读回来、回答长出来）：跟着再落，作者自己动手才放手（`chase`，B8-5）。
 * - `landing` 给 `top`（「＋ 新对话」）：顶上。浏览器里空的那一条自己就顶到头了，可记下的位置不一定跟着清（内容缩短、位置
 *   被夹回去那一下不保证有滚动事件），下次回来会把上一条的位置写回去，所以明写。
 *
 * **输入框**：~~创作页的输入框照旧 portal 到正文底下（`composerSlot`，作者 2026-09-10）；故事计划页、世界观页没有那个挂点，
 * 这一格在自己最底下留一个~~——LB（作者 2026-09-17「在所有页面，都应该有底部协作栏」、09-18「协作栏在低端居中且float」）起三页都
 * portal 进三页外面那一条底栏里（`variants/CollabDock.tsx` 给的那个常驻节点）。这一格最底下那个挂点**留作后备**：外面没给挂点（单独挂这一格的测试）时
 * 输入框画在这里，三种视图下都在（作者 2026-09-11：「底栏总是出现」）。
 */
export type PaneView = { readonly kind: "live" } | { readonly kind: "index" };

/**
 * 正在说的那一条要换的落点；`token` 每要一次加一。`threadId`：要落在哪一条上（目录里点一行换了一条）——换过去那一下上层
 * 手上的轮数还是上一条报的（新那一条挂上、报一次之前），得等这一条报上来再落。
 */
export type LiveLanding = {
  readonly kind: "land" | "bottom" | "top";
  readonly token: number;
  readonly threadId?: string;
};

/** 跳过去之后卡片顶端离可视区顶端留多少，同导航条（`JumpRail` 的落点、原型 D 的 `LANDING_MARGIN`）。 */
const LANDING_MARGIN = 10;

/**
 * 把正在说的那一条落到 `kind` 那个落点上：`bottom` 是最底下；`land` 是最后一轮顶端 +10，够不着就停在够得着的最底下（同原型 D
 * 的 `jump`：「滚不到让它贴顶，就停在最底下，不另垫空白」）。位置没变就不写。
 *
 * 返回「这一回够着了没有」：`land` 目标够得着才算；`bottom` 永远不算——内容再长还得跟着贴底。
 */
function landAt(pane: HTMLElement, kind: "land" | "bottom", liveTop: { current: number }): boolean {
  const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
  let want = max;
  if (kind === "land") {
    const cards = pane.querySelectorAll<HTMLElement>("[data-round-index]");
    const last = cards[cards.length - 1];
    if (last === undefined) return true;
    want = Math.max(0, last.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - LANDING_MARGIN);
  }
  const next = Math.min(want, max);
  if (Math.abs(pane.scrollTop - next) > 0.5) pane.scrollTop = next;
  liveTop.current = pane.scrollTop;
  return kind === "land" && want <= max + 0.5;
}

/** 离底不到这么多就算在最底下（滚动位置可能带小数，缩放时差一两像素）。 */
const BOTTOM_SLACK = 2;

/**
 * 作者动过手（滚轮、触摸、按键、松开滚动条）之后这么久之内的 `scroll` 算作者滚的。滚轮带惯性那一段一路都有滚轮事件；按键的平滑滚动一两百毫秒。
 * 超过这么久的滚动是程序滚的（导航条跳过去、回来时还原位置），停在底上也不接着跟。
 */
const AUTHOR_SCROLL_MS = 600;

function atBottom(pane: HTMLElement): boolean {
  return pane.scrollHeight - pane.clientHeight - pane.scrollTop <= BOTTOM_SLACK;
}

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
  compress,
}: {
  view: PaneView;
  /** 正在说的那一条钉在哪一章（抬头那一行小字）；认不出就 `null`。 */
  chapterLabel: string | null;
  /** 正在说的那一条的第一句；一句都还没说是 `null`（抬头写「新对话」，同原型 D）。有 AI 起的标题时抬头写标题（`liveThreadId` 那一条的，`threadTitles.ts`）。 */
  title: string | null;
  /** 「‹ 列表」（~~「‹ 历史」~~，作者 11-15 单子 order-tabs 5.1「对话页左上角「‹ 列表」切回主页」）：回到协作主页（标签页里是这个标签变回主页）。 */
  onHistory: () => void;
  /** 「＋ 新对话」：按不按得下、按了做什么（D68）。 */
  newThread: { blocked: boolean; onNew: () => void };
  /**
   * 抬头那颗「压缩」（长对话第二步，单 33 ④「对话抬头也放一颗『压缩』」）：压哪一条（还没说过话是 `null`，灰着）、正在不在回答（回答时灰着）。正在压、
   * 正在发那一下由那颗自己读（`compactionStore.ts`）。不传 = 不画（单独挂这一格的测试）。
   */
  compress?: { threadId: string | null; answering: boolean };
  /** 正在说的那一条（`CollabThread`）。 */
  live: ReactNode;
  /** 目录 / 只读那一条（`CollabHistory`）；在正在说的那一条上时不画。 */
  history: ReactNode;
  /** 正在说的那一条现在有几轮：落点要等新的那一轮 / 读回来的轮次出来。 */
  liveRoundCount: number;
  /** 手上的轮数（`liveRoundCount`）是哪一条报的；还没报过是 `null`。 */
  liveThreadId: string | null;
  landing: LiveLanding | null;
}) {
  const { title: aiTitle, change: titleChange } = useThreadTitle(liveThreadId);
  const outerSlot = useComposerSlot();
  // 外面那个挂点带着的另外三样（LB）：浮不浮、引用条点不点得回正文、「收起」做什么。这一格要重新给一层 context，
  // 得原样递下去——不然三页的输入框在这里被换成「浮着、点得回正文、不能收起」那个缺省。
  const outerFloating = useComposerSlotFloating();
  const outerRevealsQuote = useComposerSlotRevealsQuote();
  const outerCollapse = useComposerSlotCollapse();
  const [paneSlot, setPaneSlot] = useState<HTMLElement | null>(null);
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null);
  const liveRef = useRef<HTMLDivElement>(null);
  const liveTop = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  /**
   * 落下之后还在追的那个落点（B8-5 真浏览器抓到的）。落点在轮次一报上来就落，可提议卡、回答随后才长出来：
   * - 目录里点一行、停到底之后，提议卡读回来又长了 424px，离底差一截；
   * - 从目录发一句时，新那一轮只有问的那句，停在当时的最底下，回答长出来之后既不在底、也没到「顶端 +10」。
   *
   * 所以内容再长（`ResizeObserver` 盯着对话那一片），就再落一次：`bottom` 一直贴底，`land` 追到「顶端 +10」够得着为止。
   * 作者自己动手（滚轮、触摸、按下指针、按键——同导航条认的那几样），或者离开正在说的那一条，就放手。贴着底往下滚不算放手（滚不动）。
   *
   * 作者发出一句（输入框、「重试」，SENDFOLLOW）也要一个 `bottom` 落点（`VariantAWrite` 的 `land("bottom")`）：~~在对话里发一句不要落点~~——作者往上翻看过
   * 再发，协作栏停在原地，刚发的那句和回答长在视线下面（作者 11-22「回车后页面总是跳到开始」，SENDJUMP 记的 A′）。放手以后作者自己滚回最底下，
   * 接着跟（下面那个 effect 的 `onScroll`）。
   */
  const chase = useRef<"land" | "bottom" | null>(null);
  const isLive = view.kind === "live";

  // 回到正在说的那一条：还原离开时的位置（D66）。
  useLayoutEffect(() => {
    if (!isLive) {
      chase.current = null;
      return;
    }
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
      chase.current = null;
      if (pane.scrollTop !== 0) pane.scrollTop = 0;
      liveTop.current = 0;
      return;
    }
    if (want.kind === "bottom") {
      if (want.thread !== undefined && liveThreadId !== want.thread) return;
      if (liveRoundCount === 0) return;
      pending.current = null;
      landAt(pane, "bottom", liveTop);
      chase.current = "bottom";
      return;
    }
    if (liveRoundCount <= want.from) return;
    pending.current = null;
    chase.current = landAt(pane, "land", liveTop) ? null : "land";
  }, [liveRoundCount, liveThreadId, isLive, token]);

  // 追落点：对话那一片长了就再落一次；作者自己动手就放手、自己滚回最底下就接着跟（见 `chase`）。
  useEffect(() => {
    const pane = liveRef.current;
    const content = contentRef.current;
    if (pane === null || content === null) return;
    const stop = () => {
      chase.current = null;
    };
    const grew = () => {
      const kind = chase.current;
      if (kind === null || pane.closest("[hidden]") !== null) return;
      if (landAt(pane, kind, liveTop)) chase.current = null;
    };
    /*
      作者自己滚回最底下 → 接着跟（SENDFOLLOW，单子 order-send-follow「口径」：「回答长的过程中作者自己往上滚 → 停住不跟；滚回底部 → 接着跟」）。
      「作者自己滚的」= 作者刚动过手（`AUTHOR_SCROLL_MS` 之内）或者正按着滚动条拖：导航条跳过去、回来时还原位置、内容缩短被夹回去这些程序滚动
      碰巧停在底上，不算（导航条跳到最后一轮停在底上，再跟着贴底就和它的「钉在那一轮」抢）。在导航条上按指针、按键是在用导航条，不算动手滚
      （同 `JumpRail` 的 `handledOutsideRail`），照旧放手。
    */
    let handAt = Number.NEGATIVE_INFINITY;
    let dragging = false;
    const onRail = (event: Event) => event.target instanceof Element && event.target.closest("[data-jump-rail]") !== null;
    const onWheel = (event: WheelEvent) => {
      handAt = performance.now();
      // 贴着底往下滚：滚不动、也没有 `scroll` 事件，在这里放手就再也接不回来（要等作者往上滚一下再滚回来）。
      if (!(event.deltaY > 0 && atBottom(pane))) stop();
    };
    const onTouch = () => {
      handAt = performance.now();
      stop();
    };
    const onPointerDown = (event: PointerEvent) => {
      stop();
      // 按在滚动区自己身上（滚动条、留白），没按在哪一张卡上：拖滚动条那一路。按在卡里的按钮、字上不算滚。
      if (event.target !== pane) return;
      dragging = true;
      handAt = performance.now();
    };
    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      handAt = performance.now();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      stop();
      if (!onRail(event)) handAt = performance.now();
    };
    const onScroll = () => {
      if (chase.current !== null || pane.closest("[hidden]") !== null) return;
      if (!dragging && performance.now() - handAt > AUTHOR_SCROLL_MS) return;
      if (atBottom(pane)) chase.current = "bottom";
    };
    pane.addEventListener("wheel", onWheel, { passive: true });
    pane.addEventListener("touchstart", onTouch, { passive: true });
    pane.addEventListener("touchend", onTouch, { passive: true });
    pane.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    pane.addEventListener("keydown", onKeyDown);
    pane.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(grew);
    observer?.observe(content);
    return () => {
      pane.removeEventListener("wheel", onWheel);
      pane.removeEventListener("touchstart", onTouch);
      pane.removeEventListener("touchend", onTouch);
      pane.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      pane.removeEventListener("keydown", onKeyDown);
      pane.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, []);

  return (
    /*
      在协作栏里（`outerFloating`）留一个最小高度：窗口矮时输入框那一截（停用告示、标签那一块最多 30vh）会把这一格挤到 0——CONTROL 11-15 整门槛
      @0171895 红在 diff-landing（1440×360，目录那一行被挤没了，点不到）。留 160px（抬头 + 筛选 + 吸顶那一行日期 + 至少一行），再挤就由输入框那一截
      缩（`CollabDock` 那一截可缩、只缩框上面那一块，见 `Composer`）。
    */
    <div className={`flex ${outerFloating ? "min-h-[160px]" : "min-h-0"} flex-1 flex-col`}>
      {/*
        「对话暂时停用」那张告示的挂点（CONTROL 2026-09-17，见 `noticeSlot.tsx`）：在两种视图**外面**、这一格最顶上，
        目录和正在说的那一条都看得见，只这一处。能说话的时候是空的，收掉。
      */}
      <div
        ref={setNoticeSlot}
        data-collab-notice
        className="flex shrink-0 flex-col gap-3 border-b border-(color:--c-e6ddd2) px-3 py-3 empty:hidden"
      />
      <div hidden={!isLive} data-collab-view="live" className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-1.5 border-b border-(color:--c-e6ddd2) px-2 py-1.5">
          <button
            type="button"
            onClick={onHistory}
            className="flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1.5 text-[12px] text-(color:--c-75695f) transition hover:bg-(color:--c-ede6dc)"
          >
            <span aria-hidden="true" className="text-[14px] leading-none">
              ‹
            </span>
            列表
          </button>
          <div className="min-w-0 flex-1">
            {chapterLabel !== null && <div className="truncate text-[11px] text-(color:--c-a0958a)">{chapterLabel}</div>}
            {/*
              AI 起的标题（作者 11-18，单子 order-ai-thread-title 末尾「补」①）；没有照旧第一句、一句都还没说写「新对话」。AI 真换了的那一下只这几个字先糊后打字
              （`TitleText`），左右两颗按钮不糊、照样点得了。
            */}
            <TitleText
              data-collab-title=""
              text={aiTitle ?? title ?? "新对话"}
              change={titleChange}
              className="block truncate text-[13px] font-medium text-(color:--c-3f4844)"
            />
          </div>
          {/*
            作者 2026-09-12 选中的那一屏：「▸ 历史          ＋ 新对话」——历史在左、新对话在右。照原型 D 换成抬头之后
            这两样还在同一行（D68）；目录抬头上另有一颗。
          */}
          {compress !== undefined && <CompressButton threadId={compress.threadId} answering={compress.answering} tone="header" />}
          <button
            type="button"
            disabled={newThread.blocked}
            onClick={newThread.onNew}
            className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-(color:--c-8b5716) transition hover:bg-(color:--c-efe7db) disabled:cursor-default disabled:text-(color:--c-c4bab0) disabled:hover:bg-transparent"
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
          /*
            ~~底边 `pb-4` 之外再垫 `--collab-pane-dock-space`（底栏压在协作栏上时）~~：输入框在协作栏最底下占自己那一截（作者 11-14 · A），
            对话这一片本来就停在它上面。
          */
          className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-4"
        >
          {/* 包一层给 `ResizeObserver` 盯：对话那一片长高长矮，滚动区自己的框不变（见 `chase`）。 */}
          <div ref={contentRef}>
            {/*
              ~~「上下文」卡排在**所有记录最前**（B9-2，作者第二轮验收第 4 条：「整个条移动到所有
              记录最前」）~~、~~再往前排在对话后面（B8-4 起是「正在说的那一条」最后一张卡）~~——
              两种都跟着对话滚。作者 2026-09-17 要它「和顶栏一起 float」，卡搬去了抬头下面那一格
              （见上面 `data-collab-scroll="context"` 那一段），这个滚动区里现在只有对话。
            */}
            <ComposerSlotProvider
              slot={outerSlot ?? paneSlot}
              floating={outerSlot !== null && outerFloating}
              revealsQuote={outerSlot !== null && outerRevealsQuote}
              onCollapse={outerSlot === null ? null : outerCollapse}
            >
              <NoticeSlotProvider slot={noticeSlot}>{live}</NoticeSlotProvider>
            </ComposerSlotProvider>
          </div>
        </div>
      </div>
      {!isLive && <div className="flex min-h-0 flex-1 flex-col">{history}</div>}
      {outerSlot === null && (
        // 后备：外面没给挂点（单独挂这一格）时，输入框的挂点在这一格最底下，三种视图下都在。空的时候（停用、还在认哪一条）收掉。
        // ~~故事计划页、世界观页走的是这一个~~——LB 起三页都由外面给（`variants/CollabDock.tsx`）。
        <div ref={setPaneSlot} className="shrink-0 border-t border-(color:--c-e6ddd2) px-3 py-2 empty:hidden" />
      )}
    </div>
  );
}
