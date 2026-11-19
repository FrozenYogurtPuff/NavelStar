/**
 * 正文抬头随滚动收起 / 出来（作者 11-19，单子 order-1119-layout-text C「正文抬头压一压 + 钉住」）：
 *
 * 「添加pin固定钉按钮在历史按钮旁边，若未按下（默认）状态，向下滚动时表头也随滚动渐隐藏，只剩下工具栏；除非用户向上滚动一下、或者在章节开始的
 * 位置才会重现。和网页逻辑差不多。」
 *
 * ## 为什么叠在正文上，不在排版里收
 *
 * 抬头、工具栏和它底下那几行（拆章那一句、查找条……）是一整块，**叠在正文滚动区的上面**（`VariantAWrite` 里 `data-header-zone` 那一层），正文
 * 顶上留一块同样高的空白（`PlainTextManuscript` 的 `topInset`）。收起只是把这一整块往上挪出去（`top` 取负数），排版一个像素不变：
 *
 * - 正文不跳：滚动区的高、内容的高、`scrollTop` 都不因为收起 / 出来而变，光标、选区跟着字走，字不动它们就不动。
 * - 不来回抖：收起不会让滚动区变高、`scrollTop` 也不会被夹小（在抬头那一行收进排版的做法里，到底时这一夹就被认成「往上滚了」→ 又出来 → 又收……）。
 * - 往下滚时一个像素一个像素地跟着字走（抬头像是正文的一部分），收完只剩工具栏那一截；往上滚一下（`REVEAL_AFTER_UP` 以上）整块滑回来。
 *
 * ~~抬头在排版里收矮（高度一点点减到 0）~~：抬头一矮，下面的滚动区跟着往上长，正文跟着往上跳一截——往下滚 1px 字走 2px；要不跳就得同时
 * 把 `scrollTop` 往回拨，那就不是单调往下滚了。
 *
 * 这一份只是纯算法：给上一刻的状态和这一下滚了多少，算这一刻抬头藏起来多少像素。挂滚动监听、写样式在 `useHeaderReveal`（同目录
 * `headerRevealHook.ts`），这样单测不用排版就能把每一条规矩都走一遍。
 */

/** 往上滚累计到这么多像素才算「往上滚了一下」：触控板手指抬起来时会回弹一两个像素，那不算。 */
export const REVEAL_AFTER_UP = 8;

/** 抬头滑回来用多久（毫秒）。系统设了减少动态效果时不滑，直接出来。 */
export const REVEAL_MS = 180;

export type RevealState = {
  /** 抬头此刻往上藏进去多少像素：0 是整块都在，等于抬头高度是只剩工具栏。 */
  readonly hidden: number;
  /** 这一轮往上滚累计了多少（往下滚一下就清零）。 */
  readonly upRun: number;
};

export const REVEAL_SHOWN: RevealState = { hidden: 0, upRun: 0 };

export type RevealInput = {
  /** 这一下滚完以后的 `scrollTop`。 */
  readonly scrollTop: number;
  /** 和上一下比滚了多少：正数往下、负数往上。 */
  readonly delta: number;
  /** 抬头（不含工具栏）多高；量不到是 0。 */
  readonly headerHeight: number;
  /** 钉住了（工具栏上那颗图钉按下）：抬头一直在。 */
  readonly pinned: boolean;
  /** 别的理由必须露着：调节拍（「完成」在抬头那一行里）、正在改章名、焦点在抬头里。 */
  readonly forceShown: boolean;
  /** 系统设了减少动态效果：收起也不跟着一点点走，往下滚就整块收起。 */
  readonly reduced: boolean;
};

/**
 * 下一刻抬头藏多少。规矩：
 * 1. 钉住、必须露着、量不到抬头：整块都在。
 * 2. 回到这一章开头（`scrollTop` ≤ 0）：整块都在（作者「在章节开始的位置才会重现」）。
 * 3. 往下滚：藏起来的跟着滚的量涨，涨满抬头那么高为止（减少动态效果时一下涨满）。往上滚的累计清零。
 * 4. 往上滚：累计到 `REVEAL_AFTER_UP` 整块出来；没到之前原样（回弹的那一两个像素不让抬头闪一下）。
 * 5. 抬头比藏起来的那一截矮了（改了章名少一行、窗口宽了不折了）：夹到新的高度。
 */
export function nextReveal(state: RevealState, input: RevealInput): RevealState {
  const height = Math.max(0, input.headerHeight);
  if (input.pinned || input.forceShown || height === 0) return REVEAL_SHOWN;
  if (input.scrollTop <= 0) return REVEAL_SHOWN;
  const hidden = Math.min(state.hidden, height);
  if (input.delta > 0) {
    return { hidden: input.reduced ? height : Math.min(height, hidden + input.delta), upRun: 0 };
  }
  if (input.delta < 0) {
    const upRun = state.upRun - input.delta;
    return upRun >= REVEAL_AFTER_UP ? REVEAL_SHOWN : { hidden, upRun };
  }
  return hidden === state.hidden ? state : { hidden, upRun: state.upRun };
}

/**
 * 正文自己滚过去的那几下（查找跳到下一处、段落链接、切到一条节拍提议……）要知道滚完以后**上面被盖住多少**，才摆得到「露出来那一块的顶上往下
 * 72px」：叠着的那一整块高 `zoneHeight`，抬头藏掉的那一截不盖字。滚完抬头藏多少，照 `nextReveal` 同一套规矩算（往上跳会整块出来、往下跳会收）。
 */
export function coverAfter(
  state: RevealState,
  input: Omit<RevealInput, "delta" | "scrollTop"> & { readonly from: number; readonly to: number; readonly zoneHeight: number },
): number {
  const next = nextReveal(state, { ...input, scrollTop: input.to, delta: input.to - input.from });
  return Math.max(0, input.zoneHeight - next.hidden);
}

/**
 * 正文自己滚过去时 `scrollTop` 写多少：让 `contentTop`（那一处在滚动内容里的纵坐标）落在露出来那一块顶上往下 `gap` 像素。滚完盖住多少要看往哪滚、
 * 滚多远，而滚多远又看盖住多少——先按整块都在算一次，往下的再按那一次滚完的样子补一次；补完那一处只会比想要的再低一点（还看得见），不会被盖住。
 */
export function scrollTopToShow(
  contentTop: number,
  gap: number,
  current: number,
  cover: (from: number, to: number) => number,
  zoneHeight: number,
): number {
  const first = Math.max(0, contentTop - gap - zoneHeight);
  if (first <= current) return first;
  return Math.max(0, contentTop - gap - cover(current, first));
}
