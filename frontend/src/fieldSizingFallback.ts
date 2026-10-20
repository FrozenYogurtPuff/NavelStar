import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * `field-sizing: content` 的兜底（作者 10-20 定的标准：caniuse 全球完整支持 ≥ 95%，不到就特性检测 + 兜底，见
 * `.trellis/spec/frontend/browser-support.md`）。`field-sizing` 全球约 87%：Firefox 152、Safari 26.2 之前都不认。
 *
 * 只给**一行起步、`overflow: hidden`** 的那种框用（大纲节点标题，`OutlineWorkbench`）：不认的浏览器里它停在 `rows={1}` 那一行高，
 * 长标题折行以后只露第一行，后面的看不见、也滚不动。别处的 `field-sizing`（摘要、设定卡描述、`AgentPicker`）不认时退回「最矮那一档 +
 * 框里滚」，字都看得到，不用它。
 *
 * - **判的是这一格挂上时按不按内容长**：读算出来的 `field-sizing`，不是 `CSS.supports`。不认的浏览器读到空串；认、但被别的样式压成
 *   `fixed` 的也算（e2e 就是这样模拟不认的）。是 `content` 就什么都不做——认的浏览器一个像素不变，每次重渲也只比一下节点和字。
 * - 不按内容长时：先把高度放开（`auto`），再按 `scrollHeight` 写回去。字一变重写一次；宽度变了（拖栏、换窗口）折行跟着变，
 *   `ResizeObserver` 看着宽度再写一次。
 * - 量不出（`scrollHeight` 为 0：没排版、藏着，jsdom 也是）就不写，免得写成 0 高。
 */
export function useFieldSizingFallback(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  const seen = useRef<{
    element: HTMLTextAreaElement | null;
    value: string | null;
    active: boolean;
    observer: ResizeObserver | null;
  }>({ element: null, value: null, active: false, observer: null });

  // 不带依赖：这一格可能换节点（标题那一格画着 diff 时是别的元素，`ref` 那一个对象不变），每次提交后比一下节点和字。
  useLayoutEffect(() => {
    const element = ref.current;
    const held = seen.current;
    if (element === held.element && value === held.value) return;
    if (element !== held.element) {
      held.observer?.disconnect();
      held.observer = null;
      held.element = element;
      held.active = element !== null && !sizesToContent(element);
      if (element !== null && held.active) held.observer = watchWidth(element);
    }
    held.value = value;
    if (element !== null && held.active) fitToContent(element);
  });

  // 卸掉时断开，并把记着的节点清掉：dev 的 StrictMode 先卸一次再挂（上面那个 effect 再跑一遍），只断不清的话它以为节点没换，观察器从此是
  // 断的——宽度变了不重写（e2e 量到过）。
  useEffect(() => {
    const held = seen.current;
    return () => {
      held.observer?.disconnect();
      held.observer = null;
      held.element = null;
      held.value = null;
    };
  }, []);
}

/** 这一格此刻是不是按内容长（`field-sizing: content` 生效着）。 */
export function sizesToContent(element: HTMLElement): boolean {
  return getComputedStyle(element).getPropertyValue("field-sizing") === "content";
}

/** 宽度一变就重写高度（折行跟着宽度变）。只看宽度：写高度本身也会触发它，那一下宽度没变，不再写。 */
function watchWidth(element: HTMLTextAreaElement): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  let width = element.clientWidth;
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width) return;
    width = element.clientWidth;
    fitToContent(element);
  });
  observer.observe(element);
  return observer;
}

function fitToContent(element: HTMLTextAreaElement): void {
  const held = element.style.height;
  element.style.height = "auto";
  const height = element.scrollHeight;
  element.style.height = height > 0 ? `${height}px` : held;
}
