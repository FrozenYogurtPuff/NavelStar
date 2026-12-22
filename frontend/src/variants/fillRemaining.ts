import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * 一个框占满这一页剩下的高度（通读清单 12-22 第 16 条，单子 UIPOLISH 3）：参考资料正文那一格从前写死 `h-64`，窗口再高也是 256。
 *
 * 算法：找到往外第一层会滚的（`overflow-y: auto | scroll`），这一页一屏有多高（`clientHeight`）减掉框上面那一截（框顶到滚动内容顶）、
 * 减掉框下面那一截（框底到 `tailOf` 那一块的底：脚注、底边留白），剩下的给框；**不到 `floor` 就照 `floor`**，窗口矮时整页滚。
 *
 * 量的几样都**不含框自己的高**，框长高、长矮算出来的数不变，`ResizeObserver` 再报一次也停在同一个数，不会来回跳。
 * 量不出来（jsdom 不排版，全是 0）落在 `floor`。
 *
 * `ref` 挂在**紧贴着框的那一层**上（它的顶就是框的顶、它的底就是框的底——里面的输入框要 `block`，不然行内块底下多一截基线缝，
 * 那几个像素会算成框外，整页多出一条滚动条）。
 */
export function useFillRemainingHeight(ref: RefObject<HTMLElement | null>, floor: number, tailOf: (box: HTMLElement) => HTMLElement | null): number {
  const [height, setHeight] = useState(floor);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null) return;
    let scroller: HTMLElement | null = box.parentElement;
    while (scroller !== null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const tail = tailOf(box);
    const measure = () => {
      if (scroller === null) return;
      const frame = scroller.getBoundingClientRect();
      const own = box.getBoundingClientRect();
      const above = own.top - frame.top + scroller.scrollTop;
      const below = tail === null ? 0 : Math.max(0, tail.getBoundingClientRect().bottom - own.bottom);
      const next = Math.max(floor, Math.floor(scroller.clientHeight - above - below));
      setHeight((held) => (held === next ? held : next));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    if (scroller !== null) observer.observe(scroller);
    if (tail !== null) observer.observe(tail);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, floor, tailOf]);
  return height;
}
