/**
 * 快速跳转导航条的「当前」怎么量、跳过去怎么落稳（B4，`design.md` §5.1、§5.2；D17、D19）。纯函数，脱离 DOM 可测；
 * 挂 DOM 的那一半在 `JumpRail.tsx` 的 `useRoundJumps`。
 *
 * 原型里跳过去之后靠一个 450ms 的补救定时器把落点写到位；前端自查时有一次在隐藏的标签页里差 23px 没落准——平滑
 * 滚动半路停下，补救的定时器又被浏览器节流推迟，「当前」于是判成了上一轮（BRIEF「D · 快速跳转导航条」第 4 条的
 * 加固）。这里换成：
 *
 * - 「当前」**按意图钉住**：点了哪一根，深的就是哪一根，程序在滚（平滑滚动一路发的 scroll 事件）不解钉；作者自己
 *   动手（滚轮、触摸、拖滚动条、按键）才解钉，回到按可视区量。
 * - 落点**在停下的那一刻校正**：`scrollend`，以及页面回到前台（`visibilitychange`）。没到位就直接写到位。不认 `scrollend` 的浏览器
 *   拿「滚动停了一会儿」顶替（`JumpRail.tsx` 的 `SCROLL_IDLE_MS`）。
 * - **停下时按那张卡此刻的位置重算落点**（10-20 起，`settle` 的 `target`）。~~拿跳的那一刻算的那个 `scrollTop` 比~~：半路上面的内容
 *   长高（真 Chromium 量的：跳去第 8 轮、滚到一半上面那几轮里长出 400px），浏览器的滚动锚定当场把 `scrollTop` 推开 400，平滑滚动却照旧
 *   停在原来那个数上——停下时和记着的一样，不校正，卡片离顶 410 而不是 10。有 `scrollend` 的原路和兜底都是这样。
 */

/** 跳过去之后卡片顶端离可视区顶端留多少：贴死了卡片的阴影被切掉一截，看着像没对齐。 */
export const LANDING_MARGIN = 10;
/** 落点差这么多以内算落稳。 */
export const LANDED_SLACK = 2;

/**
 * 「当前」是哪一轮：第一张底边还在可视区顶端以下（多于 1px）的那一轮，也就是卡片占着顶端的那一轮。
 *
 * `bottoms` 是每一轮卡片底边的纵坐标，按轮次先后；`top` 是可视区顶端。一张卡都没有回 -1；整段对话都已经滚到
 * 顶端上面去了，回最后一轮——那时离作者最近的是它。
 */
export function currentRoundAt(bottoms: readonly number[], top: number): number {
  if (bottoms.length === 0) return -1;
  for (let index = 0; index < bottoms.length; index += 1) {
    if (bottoms[index] > top + 1) return index;
  }
  return bottoms.length - 1;
}

/**
 * 跳到那一轮要把滚动容器滚到多少：卡片顶端对齐可视区顶端、留 `LANDING_MARGIN`。排在最后的几轮下面内容不够
 * 一屏，滚不到让它贴顶，就停在最底下，不另垫空白：对话区底下空出一大块，比落点差一点更怪。
 */
export function landingScrollTop(input: {
  readonly cardTop: number;
  readonly paneTop: number;
  readonly scrollTop: number;
  readonly maxScroll: number;
}): number {
  const want = input.cardTop - input.paneTop + input.scrollTop - LANDING_MARGIN;
  return Math.min(Math.max(0, want), Math.max(0, input.maxScroll));
}

/** 钉着的那一次跳转：跳去哪一轮、要落在哪个 `scrollTop`。 */
export type Landing = { readonly index: number; readonly scrollTop: number };

export type TrackEvent =
  /** 点了横线 / 小卡：钉在那一轮，落点是 `scrollTop`。 */
  | { readonly type: "jump"; readonly index: number; readonly scrollTop: number }
  /** 作者自己动手滚了。 */
  | { readonly type: "intent" }
  /**
   * 滚动停下了（`scrollend`，不认它的浏览器里是滚动停了一会儿），或页面回到了前台：看一眼落点。`target`：钉着的那一轮按它的卡**此刻**
   * 在哪重算出来的落点（`landingScrollTop`）；量不到（卡不在了）不给，照旧用跳的那一刻那一个。
   */
  | { readonly type: "settle"; readonly scrollTop: number; readonly target?: number };

export type TrackResult = {
  readonly landing: Landing | null;
  /** 要把滚动容器直接写到哪儿；`null` = 不用动。 */
  readonly correctTo: number | null;
};

export function track(landing: Landing | null, event: TrackEvent): TrackResult {
  switch (event.type) {
    case "jump":
      return { landing: { index: event.index, scrollTop: event.scrollTop }, correctTo: null };
    case "intent":
      return { landing: null, correctTo: null };
    case "settle": {
      if (landing === null) return { landing, correctTo: null };
      const want = event.target ?? landing.scrollTop;
      return {
        landing: want === landing.scrollTop ? landing : { index: landing.index, scrollTop: want },
        correctTo: Math.abs(event.scrollTop - want) > LANDED_SLACK ? want : null,
      };
    }
  }
}

/** 这一刻导航条上深的是哪一根：钉着就是钉的那一轮，没钉就按可视区量出来的那一轮。 */
export function currentIndex(landing: Landing | null, measured: number): number {
  return landing === null ? measured : landing.index;
}
