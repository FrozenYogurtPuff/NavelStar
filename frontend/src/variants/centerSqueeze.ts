import { type RefObject, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

/**
 * 中间那一格被挤得太窄时**盖一层模糊，内容照旧挂着**（作者 2026-10-01：「中间部分如果被挤压得比较小，可以暂时不显示内容，只显示
 * 高斯模糊效果，等拖动达到最小可显示比例的时候再显示」）。
 *
 * - **谁在中间就管谁**：没换位置时是正文 / 计划 / 世界观那一块，换过位置是协作栏（最少 `MIN_VISIBLE_COLLAB_WIDTH`）。各页把这个
 *   钩子挂在自己中间那一格上，`active` 说此刻它在不在中间。
 * - **右边那一格也一样**（CONTROL 2026-10-01「窄了换紧凑摆法，窄到放不下再糊」）：换过位置以后正文 / 计划 / 世界观在右边，作者把那一格
 *   拖窄，窄过那一块「再窄就没法用」的数（`paneFit.ts`）同样糊上。同一个钩子，`center: false`——右边那一格糊不糊不动底栏（底栏跟着
 *   中间那一格，见下面 `centerSqueezed`）。正文 / 计划 / 世界观那一块不管在中间还是在右边，量的都是它自己那一块、用的是同一个数。
 * - **不卸掉**：只是 `inert`（点不动、Tab 不进、读屏跳过——`inert` 一样就把 `aria-hidden` 那一层也做了）+ 一层 `filter: blur`。
 *   正文的光标、撤销那一摞、协作那一条正在说的、输入框里没发的字都还在原处。
 * - **挤小那一下把焦点和选区记下，拉回来还回去**：元素一变 `inert`，浏览器就把它里面的焦点挪走（focus fixup），作者在正文里打着字
 *   拖宽侧栏、再拖回来，光标该还在原处。只在焦点没被别处拿走时还（还落在 `<body>` 上）——拖线时焦点要是去了别处，就不抢。
 * - **跟手**：量宽度用 `ResizeObserver`，回调在这一帧排完版之后、画之前跑；里面 `flushSync` 当场提交，模糊和恢复都落在同一帧，
 *   不等松手、不晚一帧。
 *
 * jsdom 里没有 `ResizeObserver`：这个钩子什么都不做（中间那一格永远「放得下」），别的测试不受影响；要问它的测试自己装一个假的。
 */

/** 挤小时那一格身上加的样子。`clip-path` 把模糊往外渗的那一圈裁在格子里，不糊到两边的栏上。 */
export const SQUEEZE_CLASS =
  "data-[squeezed]:select-none data-[squeezed]:blur-[8px] data-[squeezed]:[clip-path:inset(0)]";

/*
  此刻中间那一格是不是挤小了。三页外面那几样按「正文那一列」摆的浮层（底栏、收起后那颗、浮窗按钮）要知道：中间那一格糊上了，
  它们就挪到右边那一格去（见 `paneSwap.ts`「底下那几样浮层跟着中间那一格走」）。同一时刻只有一格在中间、只有一个钩子在管。
*/
let centerSqueezed = false;
const listeners = new Set<() => void>();

function setCenterSqueezed(next: boolean): void {
  if (next === centerSqueezed) return;
  centerSqueezed = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 中间那一格此刻是不是挤小、糊着。 */
export function useCenterSqueezed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => centerSqueezed,
    () => false,
  );
}

type Held = { focus: HTMLElement | null; range: Range | null };

function hold(node: HTMLElement): Held {
  const active = document.activeElement;
  const focus = active instanceof HTMLElement && node.contains(active) ? active : null;
  const selection = window.getSelection();
  const range =
    selection !== null && selection.rangeCount > 0 && node.contains(selection.getRangeAt(0).startContainer)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  return { focus, range };
}

function giveBack(node: HTMLElement, held: Held | null): void {
  if (held === null || held.focus === null || !held.focus.isConnected || !node.contains(held.focus)) return;
  const now = document.activeElement;
  // 焦点被别处拿走了（作者在别处点了、键盘挪了）：不抢。
  if (now !== null && now !== document.body && now !== held.focus) return;
  if (now !== held.focus) held.focus.focus({ preventScroll: true });
  const range = held.range;
  if (range === null || !node.contains(range.startContainer) || !node.contains(range.endContainer)) return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

function widthOf(entry: ResizeObserverEntry): number {
  const box = entry.borderBoxSize?.[0];
  return box !== undefined ? box.inlineSize : entry.target.getBoundingClientRect().width;
}

/**
 * 挂在那一块上：返回给那一块的 `ref`（量它多宽），和此刻挤没挤小。调用处把 `inert={squeezed}`、`data-squeezed`、`SQUEEZE_CLASS` 放到
 * 要盖的那个元素上（`squeezeProps`）——通常就是量的那一个。
 *
 * **盖的那一个得是看得见的那一格本身**：框不比那一栏在窗口里的那一截大，不在会滚的那一层里面（它自己滚、或者滚的在它里面都行）。盖在会滚的那一层里面的
 * 内容层上，滚下去再挤窄，`clip-path` 把那一层框外的全裁掉、牌子按那一层的框摆（`SqueezeNotice.tsx`）——看得见的那一截一片空白、
 * 牌子在视口外面（作者 10-11，世界观换过位置时右边那一格）。
 *
 * - `center`（默认 `true`）：这一块此刻在中间。只有在中间的那一块报给 `useCenterSqueezed`（底栏跟着中间那一格走）；右边那一格糊不糊
 *   不报。
 * - `veil`：量的和盖的不是同一个元素时，盖的那一个（故事计划页、世界观总览没换位置时：量的是视图自己那一块——不算那一页自己的左栏，
 *   盖的是整个中间那一格）。挤小那一下记焦点、拉回来还焦点都按盖的那一个算：它里面的焦点都会被 `inert` 挪走。
 */
export function useSqueezeGuard(
  active: boolean,
  minWidth: number,
  options: { center?: boolean; veil?: RefObject<HTMLElement | null> } = {},
): { ref: (node: HTMLElement | null) => void; squeezed: boolean } {
  const center = options.center ?? true;
  const veil = options.veil;
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [squeezed, setSqueezed] = useState(false);
  const current = useRef(false);
  const held = useRef<Held | null>(null);

  useLayoutEffect(() => {
    if (node === null || !active || typeof ResizeObserver === "undefined") return;
    const veiled = () => veil?.current ?? node;
    const apply = (width: number) => {
      const next = width < minWidth;
      if (next === current.current) return;
      current.current = next;
      if (next) held.current = hold(veiled());
      flushSync(() => {
        setSqueezed(next);
        if (center) setCenterSqueezed(next);
      });
      if (!next) {
        giveBack(veiled(), held.current);
        held.current = null;
      }
    };
    const observer = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last !== undefined) apply(widthOf(last));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      // 不在中间了（换了位置）、或者这一格卸了：糊着的话撤掉。焦点不还——那一下不是「拉回来」。
      if (current.current) {
        current.current = false;
        held.current = null;
        setSqueezed(false);
        if (center) setCenterSqueezed(false);
      }
    };
  }, [node, active, minWidth, center, veil]);

  const ref = useCallback((next: HTMLElement | null) => setNode(next), []);
  return { ref, squeezed };
}

/**
 * 挤小时那一格身上那几样属性。`inert` 是真的属性（React 19 认），`data-squeezed` 给 `SQUEEZE_CLASS`、判据，还有那张「显示不下」的牌子
 * （`SqueezeNotice.tsx`：页面上每一块带它的都叠一张）用。
 *
 * `notice: false`：这一块糊着时不摆牌子（`data-squeeze-quiet`）——它旁边另有一块一起糊着、牌子摆在那一块上（大纲换到右边时顶上那条
 * 抬头：细细一条，和下面那一块是同一格）。
 */
export function squeezeProps(
  squeezed: boolean,
  options: { notice?: boolean } = {},
): { inert: boolean | undefined; "data-squeezed": "" | undefined; "data-squeeze-quiet"?: "" } {
  const props = { inert: squeezed ? true : undefined, "data-squeezed": squeezed ? ("" as const) : undefined };
  return options.notice === false ? { ...props, "data-squeeze-quiet": "" } : props;
}
