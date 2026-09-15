import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * 收起回位（B8-1，`design.md` §13.1、D59；作者 2026-09-15 第 1、3 条）。
 *
 * 作者原话：「想了想点击收回时，viewport重新scroll回想了想所在的位置。现在会出现展开后很长一串，看到最后点击收回，
 * 进度位置没变，直接不知道飘到哪里去了。」副本上量到的（`research/b8-notes.md`）：展开的那一块读到底再点收起，
 * `scrollTop` 一动不动，收起后的那一块整个落在视口上方——正在说的那一条里「想了想」差 224px，长改动差 1824px。
 *
 * **规矩**：收起之后看被收起那一块的顶端。已经在滚动区可视顶端之上，就把它放到可视顶端下方 `FOLD_MARGIN`
 * （同导航条跳过去的落点）；还在可视区里就一动不动——收起发生在它下面，眼前的东西本来就不会飘。展开从来不动。
 *
 * ~~回到「点收回之前它在视口里的位置」~~：长的一块读到底时它的顶端早在视口上方，照原位还原仍然看不见，正是作者说的
 * 「飘走」。
 *
 * 在收起那一下改完状态之后的 layout effect 里量、直接写 `scrollTop`：不用平滑滚动、不用定时器（D19：后台标签页里
 * 帧不来）。浏览器自己的 scroll anchoring 先挪也好不挪也好，最后按这一条写死。
 */
export const FOLD_MARGIN = 10;

/**
 * 收起之后滚动区该滚到哪；`null` = 不动。三个量都是视口坐标（`getBoundingClientRect().top`）加滚动区当前的
 * `scrollTop`。
 */
export function foldScrollTarget({
  blockTop,
  paneTop,
  scrollTop,
  margin = FOLD_MARGIN,
}: {
  blockTop: number;
  paneTop: number;
  scrollTop: number;
  margin?: number;
}): number | null {
  if (blockTop >= paneTop) return null;
  return Math.max(0, scrollTop - (paneTop + margin - blockTop));
}

/**
 * 离它最近的那个纵向滚动的祖先。不用 `scrollIntoView`：它会把每一层可滚的祖先都滚一遍，连应用外壳一起（BU-F 第 3 项）。
 */
export function scrollPaneOf(element: HTMLElement): HTMLElement | null {
  let pane = element.parentElement;
  while (pane !== null) {
    const overflowY = getComputedStyle(pane).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return pane;
    pane = pane.parentElement;
  }
  return null;
}

/**
 * 「被收起的那一块」是谁：离它最近的、标了 `data-fold-block` 的那一层（一张提议卡、一步思考），没有就是它自己。
 * 收回长改动的那颗按钮在 `TextChange` 里，而作者要看回来的是**整张卡**的顶端（抬头「这一段可以照原样替换」在
 * 正文上面）——`TextChange` 不知道自己装在哪张卡里，卡自己标一下。
 */
export function foldBlockOf(element: HTMLElement): HTMLElement {
  return element.closest<HTMLElement>("[data-fold-block]") ?? element;
}

/**
 * 给一个有「收起」的地方用：`ref` 挂在这一块（或它里面任何一个元素）上；点收起的那一下先调 `willCollapse()`，
 * 再把状态改成收着。只有经 `willCollapse()` 报过的那一次收起才回位——重挂、换数据时 `open` 从 `true` 变
 * `false` 不算，作者没点。
 */
export function useFoldAnchor<T extends HTMLElement>(open: boolean): {
  ref: RefObject<T | null>;
  willCollapse: () => void;
} {
  const ref = useRef<T | null>(null);
  const pending = useRef(false);
  useLayoutEffect(() => {
    if (open || !pending.current) return;
    pending.current = false;
    const element = ref.current;
    if (element === null) return;
    const block = foldBlockOf(element);
    const pane = scrollPaneOf(block);
    if (pane === null) return;
    const target = foldScrollTarget({
      blockTop: block.getBoundingClientRect().top,
      paneTop: pane.getBoundingClientRect().top,
      scrollTop: pane.scrollTop,
    });
    if (target !== null) pane.scrollTop = target;
  }, [open]);
  const willCollapse = useCallback(() => {
    pending.current = true;
  }, []);
  return { ref, willCollapse };
}
