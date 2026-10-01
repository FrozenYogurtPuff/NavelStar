import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

/**
 * 中间那一格被挤得太窄时**盖一层模糊，内容照旧挂着**（作者 2026-10-01：「中间部分如果被挤压得比较小，可以暂时不显示内容，只显示
 * 高斯模糊效果，等拖动达到最小可显示比例的时候再显示」）。
 *
 * - **谁在中间就管谁**：没换位置时是正文 / 计划 / 世界观那一块（最少 `MIN_VISIBLE_CENTER_WIDTH`），换过位置是协作栏（最少
 *   `MIN_VISIBLE_COLLAB_WIDTH`）。各页把这个钩子挂在自己中间那一格上，`active` 说此刻它在不在中间。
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
  它们就挪到右边那一格去（见 `paneSwap.ts` 的 `dockOverRight`）。同一时刻只有一格在中间、只有一个钩子在管。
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
 * 挂在中间那一格上：返回给那一格的 `ref`，和此刻挤没挤小。调用处把 `inert={squeezed}`、`data-squeezed`、`SQUEEZE_CLASS` 放到同一个
 * 元素上（`squeezeProps`）。
 */
export function useSqueezeGuard(
  active: boolean,
  minWidth: number,
): { ref: (node: HTMLElement | null) => void; squeezed: boolean } {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [squeezed, setSqueezed] = useState(false);
  const current = useRef(false);
  const held = useRef<Held | null>(null);

  useLayoutEffect(() => {
    if (node === null || !active || typeof ResizeObserver === "undefined") return;
    const apply = (width: number) => {
      const next = width < minWidth;
      if (next === current.current) return;
      current.current = next;
      if (next) held.current = hold(node);
      flushSync(() => {
        setSqueezed(next);
        setCenterSqueezed(next);
      });
      if (!next) {
        giveBack(node, held.current);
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
        setCenterSqueezed(false);
      }
    };
  }, [node, active, minWidth]);

  const ref = useCallback((next: HTMLElement | null) => setNode(next), []);
  return { ref, squeezed };
}

/** 挤小时那一格身上那两样属性。`inert` 是真的属性（React 19 认），`data-squeezed` 给 `SQUEEZE_CLASS` 和判据用。 */
export function squeezeProps(squeezed: boolean): { inert: boolean | undefined; "data-squeezed": "" | undefined } {
  return { inert: squeezed ? true : undefined, "data-squeezed": squeezed ? "" : undefined };
}
