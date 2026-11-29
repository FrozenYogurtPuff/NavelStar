import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "../agent/TitleText";
import { isSwapScrollAdjustment } from "../tabs/swapAnchor";
import { coverAfter, nextReveal, REVEAL_MS, REVEAL_SHOWN, scrollTopToShow, type RevealState } from "./headerReveal";

/**
 * 正文那一栏顶上叠着的那一整块（抬头 + 工具栏 + 底下那几行）随滚动收起 / 出来：算法在 `headerReveal.ts`，为什么叠着、不在排版里收也写在那边。
 *
 * 这一层只管三件事：
 * 1. 量那一整块多高（`zoneHeight`，交给正文当顶上的空白；`ResizeObserver` 报了才更新，经 React）、正文滚动条多宽（那一整块右边让出滚动条，不盖住它）；
 *    滚动那一下要的抬头高、那一整块高当场读；
 * 2. 听正文滚动区的 `scroll`，按上一刻的状态算这一刻抬头藏多少；
 * 3. **直接写那一块的 `style.top`**，不经 React：滚动时每一帧都在变，经 state 就是整个创作页每一帧重画一遍。屏幕上的状态同时记在
 *    `data-header-state`（`shown` / `partial` / `hidden`）和 `data-header-hidden`（藏了多少像素）上，测试读它。
 */

/** 正文那一层要的：挂上滚动区时报一声；自己滚过去时问「滚完上面盖住多少、该写多少 `scrollTop`」。 */
export type HeaderCover = {
  /** 正文滚动区挂上（元素）/ 卸下（`null`）。 */
  attach(scroller: HTMLDivElement | null): void;
  /** 此刻滚动区顶上被盖住多少像素（那一整块减去抬头藏掉的那一截）。 */
  now(): number;
  /** 让滚动内容里纵坐标 `contentTop` 那一处落在露出来那一块顶上往下 `gap`：`scrollTop` 写多少（`headerReveal.ts` 的 `scrollTopToShow`）。 */
  scrollTopFor(contentTop: number, gap: number, current: number): number;
};

export type HeaderRevealOptions = {
  /** 叠着那一种排法（正文编辑那一支）。不叠（预览提议那一支，抬头照旧在排版里）就什么都不做、不盖字。 */
  readonly enabled: boolean;
  readonly pinned: boolean;
  /** 必须露着（调节拍、改章名……）。 */
  readonly forceShown: boolean;
};

const NOT_YET: HeaderRevealOptions = { enabled: false, pinned: false, forceShown: false };

/**
 * **挂在 `WriteSurface` 的 `chapter === null` 那道闸前面**（记忆 hooks-before-early-return：空书建第一章时 hook 数变了整门槛红过 18 条），而那三样
 * （是不是预览、调没调节拍、在不在改章名）要等闸后面算出来：所以这里不收参数，闸后面每一画调一次 `configure` 交进来，变了的那一画（下面那个不带依赖的
 * layout effect）当场重算。
 */
export function useHeaderReveal() {
  const reduced = useReducedMotion();
  const [zone, setZone] = useState<HTMLDivElement | null>(null);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [zoneHeight, setZoneHeight] = useState(0);

  const live = useRef({ ...NOT_YET, reduced });
  live.current = { ...live.current, reduced };
  const configured = useRef<HeaderRevealOptions & { reduced: boolean }>({ ...NOT_YET, reduced });
  const state = useRef<RevealState>(REVEAL_SHOWN);
  const lastTop = useRef(0);
  const lastHeaderHeight = useRef(0);

  /*
   * 抬头、那一整块此刻多高：**当场读**（`offsetHeight`），不记一份。滚动的那一下排版是干净的，读一次不重排；记一份就要等 `ResizeObserver` 下一拍才更新，
   * 改名多一行、查找条刚开的那一下按旧高度算。
   */
  const headerHeightNow = () => header?.offsetHeight ?? 0;
  const zoneHeightNow = () => zone?.offsetHeight ?? 0;
  const heightsRef = useRef({ header: headerHeightNow, zone: zoneHeightNow });
  heightsRef.current = { header: headerHeightNow, zone: zoneHeightNow };

  const paint = (next: RevealState, animate: boolean) => {
    const before = state.current;
    state.current = next;
    if (zone === null) return;
    const { enabled } = live.current;
    const headerHeight = headerHeightNow();
    if (headerHeight > 0) lastHeaderHeight.current = headerHeight;
    if (!enabled) {
      zone.style.top = "";
      zone.style.transition = "";
      delete zone.dataset.headerState;
      delete zone.dataset.headerHidden;
      return;
    }
    // 滑回来才渐变（`REVEAL_MS`）；往下收是跟着手一个像素一个像素走的，不加过渡（加了就慢半拍，看着像在追字）。减少动态效果时一律直接到位。
    zone.style.transition = animate && !live.current.reduced && next.hidden < before.hidden ? `top ${REVEAL_MS}ms ease-out` : "none";
    zone.style.top = next.hidden === 0 ? "0px" : `${-next.hidden}px`;
    zone.dataset.headerHidden = String(next.hidden);
    zone.dataset.headerState = next.hidden === 0 ? "shown" : next.hidden >= headerHeight ? "hidden" : "partial";
  };
  const paintRef = useRef(paint);
  paintRef.current = paint;

  const step = (delta: number, animate: boolean) => {
    const { enabled, pinned, forceShown, reduced: lessMotion } = live.current;
    const headerHeight = headerHeightNow();
    const top = scroller?.scrollTop ?? 0;
    const next = enabled ? nextReveal(state.current, { scrollTop: top, delta, headerHeight, pinned, forceShown, reduced: lessMotion }) : REVEAL_SHOWN;
    paintRef.current(next, animate);
  };
  const stepRef = useRef(step);
  stepRef.current = step;

  // 量：那一整块多高、抬头多高、滚动条多宽。挂上那一刻在 layout effect 里先量一次（不等 `ResizeObserver` 下一拍，正文头一帧就留对空白）。
  useLayoutEffect(() => {
    if (zone === null) return;
    const measure = () => {
      setZoneHeight(zone.offsetHeight);
      if (scroller !== null) zone.style.right = `${Math.max(0, scroller.offsetWidth - scroller.clientWidth)}px`;
      const prevHeaderHeight = lastHeaderHeight.current;
      const nextHeaderHeight = headerHeightNow();
      if (nextHeaderHeight > 0) lastHeaderHeight.current = nextHeaderHeight;
      // 仅在互换保持宽度重排期间（`isSwapScrollAdjustment`）：抬头原本已完全收起、因换边排布变化或窄栏折行变高时继续保持完全收起，
      // 不露出一截残边；非互换期间抬头变高（如 `<ConflictInline>` 保存冲突提示挂载在抬头底部）照旧留在旧的 hidden 高度，确保新提示露出来可点击。
      if (
        scroller !== null &&
        isSwapScrollAdjustment(scroller) &&
        prevHeaderHeight > 0 &&
        nextHeaderHeight > prevHeaderHeight &&
        state.current.hidden >= prevHeaderHeight &&
        live.current.enabled &&
        !live.current.pinned &&
        !live.current.forceShown &&
        scroller.scrollTop > 0
      ) {
        state.current = { hidden: nextHeaderHeight, upRun: state.current.upRun };
      }
      stepRef.current(0, false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(zone);
    if (header !== null) observer.observe(header);
    if (scroller !== null) observer.observe(scroller);
    return () => observer.disconnect();
  }, [zone, header, scroller]);

  // 听正文滚动。换了一个滚动区（换章、换标签）从「整块都在」重来。
  useLayoutEffect(() => {
    state.current = REVEAL_SHOWN;
    lastTop.current = scroller?.scrollTop ?? 0;
    stepRef.current(0, false);
    if (scroller === null) return;
    const onScroll = () => {
      const top = scroller.scrollTop;
      const delta = top - lastTop.current;
      lastTop.current = top;
      if (isSwapScrollAdjustment(scroller)) {
        // 互换保持宽度重排时的 scrollTop 补偿不是作者主动往上滚：同步位置并维持抬头原态，不误弹出已收起的抬头。
        stepRef.current(0, false);
        return;
      }
      stepRef.current(delta, true);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scroller]);

  // 钉住 / 放开、必须露着、换排法、减少动态效果：当场按新的条件重算一次（钉住那一下整块滑回来）。每一画都看一眼，只有变了才算。
  useLayoutEffect(() => {
    const now = live.current;
    const seen = configured.current;
    if (seen.enabled === now.enabled && seen.pinned === now.pinned && seen.forceShown === now.forceShown && seen.reduced === now.reduced) return;
    configured.current = { enabled: now.enabled, pinned: now.pinned, forceShown: now.forceShown, reduced: now.reduced };
    stepRef.current(0, true);
  });

  // 用键盘把焦点移进抬头（Tab 到章名、时间点……）：整块出来一次，不然焦点落在看不见的按钮上。鼠标点不到藏着的抬头，所以只认键盘那一种（`:focus-visible`）。
  useLayoutEffect(() => {
    if (header === null) return;
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      let keyboard = true;
      try {
        keyboard = target.matches(":focus-visible");
      } catch {
        keyboard = true;
      }
      if (keyboard && state.current.hidden > 0) paintRef.current(REVEAL_SHOWN, true);
    };
    header.addEventListener("focusin", onFocus);
    return () => header.removeEventListener("focusin", onFocus);
  }, [header]);

  const cover = useMemo<HeaderCover>(
    () => ({
      attach: (element) => setScroller(element),
      now: () => (live.current.enabled ? Math.max(0, heightsRef.current.zone() - state.current.hidden) : 0),
      scrollTopFor: (contentTop, gap, current) => {
        const { enabled, pinned, forceShown, reduced: lessMotion } = live.current;
        if (!enabled) return Math.max(0, contentTop - gap);
        const zoneNow = heightsRef.current.zone();
        const headerHeight = heightsRef.current.header();
        return scrollTopToShow(
          contentTop,
          gap,
          current,
          (from, to) => coverAfter(state.current, { from, to, zoneHeight: zoneNow, headerHeight, pinned, forceShown, reduced: lessMotion }),
          zoneNow,
        );
      },
    }),
    [],
  );

  /** 闸后面每一画调一次：交这一画的三样条件（见上面）。只写 ref，不触发重画。 */
  const configure = (options: HeaderRevealOptions) => {
    live.current = { ...live.current, ...options };
  };

  return { zoneRef: setZone, headerRef: setHeader, zoneHeight, cover, configure };
}
