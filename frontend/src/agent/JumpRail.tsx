import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, RefObject } from "react";
import { colorVar } from "../colorVar";
import { relativeTime } from "./collabOutcome";
import {
  currentIndex,
  currentRoundAt,
  landingScrollTop,
  track,
  type Landing,
  type TrackEvent,
} from "./roundTracking";

/**
 * 快速跳转导航条（B4，`design.md` §5；BRIEF「D · 快速跳转导航条」，参照 ChatGPT 右侧那一列短横线）。
 *
 * 协作对话区右边一条竖轨，一轮一根横线，从上到下按轮次排，整条轨在侧栏可视区里竖向居中。
 *
 * - **静止**：只深一根——「当前」那一轮；其余一律浅灰，滚动时实时换。有待你处理提议的那一轮，横线左边一个琥珀色
 *   小点；失败的那一轮横线偏红。别的状态不编码。~~视口里看得见的几轮都加深一档~~——作者 2026-09-14 推翻：「侧边栏的
 *   indicator 应该同时只高亮一条，而不是好几条。这样没法定位具体是哪条。」
 * - **悬停**：横线按离指针的远近放大（像程序坞），轨道左边浮出一张小卡，跟着指针对准的那根上下走、不跑出侧栏。
 *   悬停期间深色让给指针正对的那一根（小卡说的就是它），「当前」那根暂时回到浅灰；小卡收起就还给「当前」——任何
 *   时候只深一根（CONTROL 2026-09-14 定）。
 * - **跳转**：点横线或小卡主体跳到那一轮；点小卡里的「过程 · N 步」跳过去并切到「过程」页签。
 * - **键盘**：轨道能 Tab 聚焦；↑ / ↓ 在轮之间移动（同时显示小卡），Enter 跳过去，Esc 收起。
 * - 轮数多到放不下时横线间距往下压，轨道本身不滚。
 *
 * 位置、长短、颜色是算出来的，写成行内样式。**导航条本身没有定时器**（`design.md` §5.2）：原型那个「指针离开等
 * 一会儿再收小卡」的定时器，换成小卡和轨道之间一整条竖向的透明「桥」（见下面）。~~这一个文件里没有定时器~~：10-20 起
 * `useRoundJumps` 在不认 `scrollend` 的浏览器里拿一个「滚动停了一会儿」的定时器顶替它（`SCROLL_IDLE_MS`），只在那种浏览器里有。
 */

export type RailRound = {
  readonly ordinal: number;
  /** 那一轮的时刻；`null` = 不知道，小卡上只写第几轮（不拿现在兜底）。 */
  readonly createdAt: string | null;
  readonly question: string;
  /** 「提议 2 处 · 1 待处理」/「只讨论」/「无响应」这一类（`collabOutcome.ts` 的 `railResultLine`）。 */
  readonly result: string;
  /** 过程有几步；0 = 这一轮没有过程，小卡上不给「过程 · N 步」。 */
  readonly steps: number;
  readonly pending: boolean;
  readonly failed: boolean;
};

/** 对话区右边给轨道留的宽度。轨道单独一栏，不盖在正文和改动卡的按钮上。 */
export const RAIL_WIDTH = 18;
/**
 * 不认 `scrollend` 的浏览器里，滚动停多久算停下（`useRoundJumps`）。平滑滚动一帧一个 `scroll`（16ms 上下），150ms 是掉七八帧也还在滚、
 * 又短到停下以后那一下校正看不出慢。在半路就判成停了也不坏事：那一下直接写到落点，等于把剩下那一截滚完。
 */
export const SCROLL_IDLE_MS = 150;
/** 一根横线占的高：线 2px + 间距 8px。 */
const PITCH = 10;
const TICK = 12;
/** 悬停时正对的那一根放到多长。 */
const TICK_MAX = 24;
/** 离指针多远以内的横线跟着放大。 */
const REACH = 44;
const CARD_WIDTH = 232;
const CARD_GAP = 6;

// 颜色变量（主题第 1 段，`index.css` 的调色板）：只拿来做样式，`var()` 跟着主题走。
const INK = "var(--c-2f2a26)";
const QUIET = "var(--c-d9d0c5)";
const FAILED_INK = "var(--c-9c4c4c)";
const FAILED_QUIET = "var(--c-e3b3ad)";
const AMBER = "var(--c-d08a2c)";

export function JumpRail({
  rounds,
  current,
  onJump,
}: {
  rounds: readonly RailRound[];
  /** 「当前」那一轮的下标（`useRoundJumps` 给）。-1 = 还没量出来。 */
  current: number;
  onJump: (index: number, options: { process: boolean }) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  /** 指针在轨道上的纵坐标（相对轨道顶）；不在轨道上是 `null`。 */
  const [pointerY, setPointerY] = useState<number | null>(null);
  /** 小卡正在说哪一轮；`null` = 小卡收着。指针和键盘都写它。 */
  const [preview, setPreview] = useState<number | null>(null);
  const [cardTop, setCardTop] = useState(0);

  useLayoutEffect(() => {
    const rail = railRef.current;
    if (rail === null) return;
    const update = () => setHeight(rail.clientHeight);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(rail);
    return () => observer.disconnect();
  }, []);

  const count = rounds.length;
  const pitch = count === 0 ? PITCH : Math.min(PITCH, Math.max(2, (height - 16) / count));
  const top0 = (height - pitch * count) / 2;
  const centerOf = (index: number) => top0 + pitch * (index + 0.5);
  const indexAt = (y: number) => Math.min(count - 1, Math.max(0, Math.floor((y - top0) / pitch)));

  // 小卡对准那一根横线的中心，上下都夹在轨道（= 对话区可视高度）里面：不跑出侧栏。
  useLayoutEffect(() => {
    if (preview === null) return;
    const card = cardRef.current;
    if (card === null) return;
    const cardHeight = card.offsetHeight;
    const want = top0 + pitch * (preview + 0.5) - cardHeight / 2;
    setCardTop(Math.min(Math.max(4, want), Math.max(4, height - cardHeight - 4)));
  }, [preview, height, pitch, top0]);

  const close = () => {
    setPreview(null);
    setPointerY(null);
  };

  const jump = (index: number, process: boolean) => {
    onJump(index, { process });
    close();
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    // 在小卡（和它那座桥）上移动不换轮：作者是要去点小卡上的东西。
    if (cardRef.current !== null && cardRef.current.contains(event.target as Node)) return;
    if ((event.target as Element).closest?.("[data-jump-bridge]")) return;
    const rail = railRef.current;
    if (rail === null || count === 0) return;
    const y = event.clientY - rail.getBoundingClientRect().top;
    setPointerY(y);
    setPreview(indexAt(y));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (count === 0) return;
    const from = preview ?? Math.max(0, current);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setPreview(preview === null ? from : Math.min(count - 1, from + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setPreview(preview === null ? from : Math.max(0, from - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      jump(from, false);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  const shown = preview === null ? null : (rounds[preview] ?? null);
  const when = shown === null || shown.createdAt === null ? null : relativeTime(shown.createdAt, new Date());

  return (
    <div
      ref={railRef}
      role="listbox"
      aria-label="快速跳转"
      aria-activedescendant={preview === null ? undefined : `jump-rail-${preview}`}
      data-current={current}
      tabIndex={0}
      onPointerMove={onPointerMove}
      // 指针离开轨道**连同小卡和桥**才收回：它们都是轨道的子节点，`pointerleave` 只在三者都离开时才来。
      onPointerLeave={close}
      onKeyDown={onKeyDown}
      onBlur={() => {
        if (pointerY === null) setPreview(null);
      }}
      className="relative outline-none"
      style={{ width: RAIL_WIDTH, height: "100%" }}
    >
      {rounds.map((round, index) => {
        const center = centerOf(index);
        // 放大量：指针在轨道上按距离算；键盘选中的那一根当成指针正对着它。
        const boost =
          pointerY !== null
            ? Math.max(0, 1 - Math.abs(pointerY - center) / REACH)
            : preview === index
              ? 1
              : 0;
        const width = TICK + (TICK_MAX - TICK) * boost;
        // 任何时候只深一根：小卡亮着时让给小卡说的那一根，「当前」暂时回到浅灰；小卡收起就还给「当前」。
        const strong = index === (preview ?? current);
        const color = round.failed ? (strong ? FAILED_INK : FAILED_QUIET) : strong ? INK : QUIET;
        const thick = index === preview ? 3 : 2;
        return (
          <button
            key={index}
            id={`jump-rail-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={preview === index}
            aria-current={index === current ? "location" : undefined}
            aria-label={`第 ${round.ordinal} 轮：${round.question}`}
            data-strong={strong ? "true" : undefined}
            data-failed={round.failed ? "true" : undefined}
            onClick={() => jump(index, false)}
            style={{
              position: "absolute",
              right: 0,
              top: center - pitch / 2,
              height: pitch,
              // 放大时点得到的范围跟着横线往左伸，不然长出去的那半截点不着。
              width: Math.max(RAIL_WIDTH, width + 8),
              padding: 0,
              border: 0,
              background: "transparent",
              cursor: "pointer",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                position: "absolute",
                right: 3,
                top: "50%",
                width,
                height: thick,
                marginTop: -thick / 2,
                borderRadius: 2,
                backgroundColor: color,
                // 颜色不渐变：换「当前」时新旧两根要一下子换过来，不然渐变那一瞬两根都是半深。
                transition: "width 120ms ease",
              }}
            />
            {round.pending && (
              <span
                aria-hidden="true"
                data-pending-dot
                style={{
                  position: "absolute",
                  right: 3 + width + 3,
                  top: "50%",
                  width: 4,
                  height: 4,
                  marginTop: -2,
                  borderRadius: 999,
                  backgroundColor: AMBER,
                }}
              />
            )}
          </button>
        );
      })}

      {shown !== null && preview !== null && (
        <>
          {/*
            透明的「桥」：贴着轨道左边、上下铺满轨道那么高，宽度就是小卡和轨道之间那道缝。小卡被夹在侧栏上下边缘
            时不一定正对着指针所在的横线，从横线往小卡斜着移过去，一路都落在桥或小卡上，不会半路「离开轨道」把小卡
            收掉——原型那个等一会儿再收的定时器就是补这道缝的。
          */}
          {pointerY !== null && (
            <div
              aria-hidden="true"
              data-jump-bridge
              style={{ position: "absolute", right: "100%", top: 0, bottom: 0, width: CARD_GAP }}
            />
          )}
          <div
            ref={cardRef}
            style={{ position: "absolute", right: "100%", top: cardTop, paddingRight: CARD_GAP, zIndex: 30 }}
          >
            <div
              role="group"
              aria-label={`第 ${shown.ordinal} 轮`}
              onClick={() => jump(preview, false)}
              className="rounded-xl border border-(color:--c-e6ddd1) bg-white px-3 py-2"
              style={{ width: CARD_WIDTH, cursor: "pointer", boxShadow: "0 8px 24px var(--c-r60-40-20-0_16)" }}
            >
              <div className="text-[11px] text-(color:--c-b3a89c)">
                {when === null ? `第 ${shown.ordinal} 轮` : `第 ${shown.ordinal} 轮 · ${when}`}
              </div>
              <div className="mt-0.5 line-clamp-2 break-words text-[13px] leading-5 text-(color:--c-3f3934)">
                {shown.question}
              </div>
              <div
                className="mt-1 text-[12px]"
                style={{ color: shown.failed ? FAILED_INK : shown.pending ? "var(--c-8b5716)" : "var(--c-8c8176)" }}
              >
                {shown.result}
              </div>
              {shown.steps > 0 && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    jump(preview, true);
                  }}
                  className="mt-1 text-[12px] text-(color:--c-8b5716) underline underline-offset-2"
                >
                  过程 · {shown.steps} 步
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** 离它最近的那个纵向滚动的祖先：侧栏只有一个滚动容器（`UnifiedSidebar`，D17）。 */
function scrollPaneOf(element: HTMLElement): HTMLElement | null {
  let pane = element.parentElement;
  while (pane !== null) {
    const overflowY = getComputedStyle(pane).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return pane;
    pane = pane.parentElement;
  }
  return null;
}

/** 落地之后闪一下底色，让眼睛找到落点。走 Web Animations，不走定时器；放完就回到卡片自己的底色。 */
function flash(card: HTMLElement) {
  if (typeof card.animate !== "function") return;
  // 关键帧读不了 var()：动画开始那一刻读调色板的值（`colorVar`，主题第 1 段）。
  card.animate([{ backgroundColor: colorVar("fbf0d9", "#fff4dc") }, { backgroundColor: colorVar("ffffff", "#fffdf9") }], {
    duration: 900,
    easing: "ease-out",
  });
}

/**
 * 导航条挂在 DOM 上的那一半：量「当前」、跳过去、落稳（design §5.1、§5.2）。
 *
 * - 对着侧栏那一个滚动容器量（`listRef` 往上找第一个纵向滚动的祖先）：「当前」= 第一张底边还在可视区顶端以下的那
 *   一轮（`currentRoundAt`）。跟着真实的 `scroll` 事件量，内容长高长矮由 `ResizeObserver` 补一次。
 * - 跳过去：卡片顶端对齐可视区顶端（`landingScrollTop`），平滑滚过去，闪一下底色；「当前」当场钉在跳去的那一轮
 *   （`track`）。程序在滚的那一路 `scroll` 事件只重量、不解钉；作者自己动手（滚轮、触摸、在对话区里按下指针、按键）
 *   才解钉。在导航条上按指针、按键不算——那是在用导航条。
 * - 落稳：`scrollend` 与页面回到前台（`visibilitychange`）时看一眼，没到位就直接写到位——「到位」按钉着的那张卡此刻的位置重算
 *   （~~跳的那一刻算的那个 `scrollTop`~~：半路上面长高过就不对了，`roundTracking.ts` 抬头有量的数）。不认 `scrollend` 的浏览器
 *   （Safari 26.2 之前，caniuse 全球约九成认；作者 10-20 定的标准是 95%，`.trellis/spec/frontend/browser-support.md`）：滚动停了
 *   `SCROLL_IDLE_MS` 没再动就当停下，走同一个 `settle`。认的浏览器照旧只听 `scrollend`，不起定时器。
 * - `railHeight`：轨道那一栏多高——侧栏可视高度和对话那一片本身取小的那个，轨道 sticky 在里面、竖向居中。
 *
 * `active` 为假（导航条不挂）时什么都不听。
 */
export function useRoundJumps(
  listRef: RefObject<HTMLElement | null>,
  active: boolean,
): { current: number; jump: (index: number) => void; railHeight: number } {
  const [measured, setMeasured] = useState(-1);
  const [landing, setLanding] = useState<Landing | null>(null);
  const landingRef = useRef<Landing | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const [railHeight, setRailHeight] = useState(0);

  const apply = (event: TrackEvent, pane: HTMLElement | null) => {
    const result = track(landingRef.current, event);
    landingRef.current = result.landing;
    setLanding(result.landing);
    if (result.correctTo !== null && pane !== null) pane.scrollTop = result.correctTo;
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    const list = listRef.current;
    if (!active || list === null) return;
    const pane = scrollPaneOf(list);
    paneRef.current = pane;
    if (pane === null) return;

    const measure = () => {
      const top = pane.getBoundingClientRect().top;
      const cards = [...list.querySelectorAll<HTMLElement>("[data-round-index]")];
      setMeasured(currentRoundAt(cards.map((card) => card.getBoundingClientRect().bottom), top));
      setRailHeight(Math.min(pane.clientHeight, list.getBoundingClientRect().height));
    };
    /** 滚轮、触摸：不管指针在哪儿，都是作者在滚。 */
    const scrolledByHand = () => {
      if (landingRef.current !== null) applyRef.current({ type: "intent" }, pane);
    };
    /** 按下指针、按键：在导航条上的不算，那是在用导航条。 */
    const handledOutsideRail = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-jump-rail]") !== null) return;
      scrolledByHand();
    };
    /** 停下了：钉着的那一轮按它的卡此刻在哪重算落点（半路上面长高过，跳的那一刻算的那个就不对了，`roundTracking.ts` 抬头）。 */
    const settle = () => {
      const pinned = landingRef.current;
      const card = pinned === null ? null : list.querySelector<HTMLElement>(`[data-round-index="${pinned.index}"]`);
      const target =
        card === null
          ? undefined
          : landingScrollTop({
              cardTop: card.getBoundingClientRect().top,
              paneTop: pane.getBoundingClientRect().top,
              scrollTop: pane.scrollTop,
              maxScroll: pane.scrollHeight - pane.clientHeight,
            });
      applyRef.current({ type: "settle", scrollTop: pane.scrollTop, target }, pane);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") settle();
    };
    /** 不认 `scrollend` 时：每来一次 `scroll` 重新起表，表走完（`SCROLL_IDLE_MS` 里一次都没再滚）就当停下了。 */
    const idleSettles = !("onscrollend" in pane);
    let idle: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      measure();
      if (!idleSettles) return;
      clearTimeout(idle);
      idle = setTimeout(settle, SCROLL_IDLE_MS);
    };

    measure();
    pane.addEventListener("scroll", onScroll, { passive: true });
    pane.addEventListener("wheel", scrolledByHand, { passive: true });
    pane.addEventListener("touchstart", scrolledByHand, { passive: true });
    pane.addEventListener("pointerdown", handledOutsideRail, { passive: true });
    pane.addEventListener("keydown", handledOutsideRail, { passive: true });
    pane.addEventListener("scrollend", settle);
    document.addEventListener("visibilitychange", onVisibility);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(list);
    observer?.observe(pane);
    return () => {
      clearTimeout(idle);
      pane.removeEventListener("scroll", onScroll);
      pane.removeEventListener("wheel", scrolledByHand);
      pane.removeEventListener("touchstart", scrolledByHand);
      pane.removeEventListener("pointerdown", handledOutsideRail);
      pane.removeEventListener("keydown", handledOutsideRail);
      pane.removeEventListener("scrollend", settle);
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
    };
  }, [listRef, active]);

  const jump = (index: number) => {
    const list = listRef.current;
    const pane = paneRef.current;
    if (list === null || pane === null) return;
    const card = list.querySelector<HTMLElement>(`[data-round-index="${index}"]`);
    if (card === null) return;
    const target = landingScrollTop({
      cardTop: card.getBoundingClientRect().top,
      paneTop: pane.getBoundingClientRect().top,
      scrollTop: pane.scrollTop,
      maxScroll: pane.scrollHeight - pane.clientHeight,
    });
    apply({ type: "jump", index, scrollTop: target }, pane);
    if (typeof pane.scrollTo === "function") pane.scrollTo({ top: target, behavior: "smooth" });
    else pane.scrollTop = target;
    flash(card);
  };

  return { current: currentIndex(landing, measured), jump, railHeight };
}
