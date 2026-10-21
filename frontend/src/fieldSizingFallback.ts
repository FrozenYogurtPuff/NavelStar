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
 * - `width`（大纲节点标题，作者 10-21「标题先占满第一行」：标题那一格就是字那么宽，第一行剩下的给小标签）：宽也跟着字。认的浏览器里
 *   `field-sizing: content` 本来宽高一起跟着字；不认的停在 `cols` 那 20 个字宽，短标题把小标签挤到下一行，所以先写宽、再按新的宽写高。
 *   最宽一整行，靠那一格自己的 `max-width: 100%` 夹住，再长就折行。
 * - 网页字体后到（`document.fonts` 派 `loadingdone`）也重写一次：字没变、宽度没变，上面两路都不会写，可同一串字换了字体宽高就变了。
 *   10-21 Firefox 109 量到：头一次是按后备字体量的（书名号「〔〕」在那里一个字宽，Noto Sans SC 里半个），框比字宽出 16px；反过来就是框比字窄、
 *   最后几个字折到看不见的第二行。
 */
export function useFieldSizingFallback(ref: RefObject<HTMLTextAreaElement | null>, value: string, { width = false }: { width?: boolean } = {}): void {
  const seen = useRef<{
    element: HTMLTextAreaElement | null;
    value: string | null;
    active: boolean;
    observer: ResizeObserver | null;
    unwatchFonts: (() => void) | null;
  }>({ element: null, value: null, active: false, observer: null, unwatchFonts: null });

  // 不带依赖：这一格可能换节点（标题那一格画着 diff 时是别的元素，`ref` 那一个对象不变），每次提交后比一下节点和字。
  useLayoutEffect(() => {
    const element = ref.current;
    const held = seen.current;
    if (element === held.element && value === held.value) return;
    if (element !== held.element) {
      held.observer?.disconnect();
      held.observer = null;
      held.unwatchFonts?.();
      held.unwatchFonts = null;
      held.element = element;
      held.active = element !== null && !sizesToContent(element);
      if (element !== null && held.active) {
        held.observer = watchWidth(element, width);
        held.unwatchFonts = watchFonts(element, width);
      }
    }
    held.value = value;
    if (element !== null && held.active) fitToContent(element, width);
  });

  // 卸掉时断开，并把记着的节点清掉：dev 的 StrictMode 先卸一次再挂（上面那个 effect 再跑一遍），只断不清的话它以为节点没换，观察器从此是
  // 断的——宽度变了不重写（e2e 量到过）。
  useEffect(() => {
    const held = seen.current;
    return () => {
      held.observer?.disconnect();
      held.observer = null;
      held.unwatchFonts?.();
      held.unwatchFonts = null;
      held.element = null;
      held.value = null;
    };
  }, []);
}

/** 网页字体下完（`loadingdone`）重写一次；不认 `document.fonts` 的（jsdom）不挂。交回断开那一手。 */
function watchFonts(element: HTMLTextAreaElement, fitWidth: boolean): (() => void) | null {
  const fonts = typeof document === "undefined" ? undefined : (document.fonts as FontFaceSet | undefined);
  if (fonts === undefined || typeof fonts.addEventListener !== "function") return null;
  const refit = () => fitToContent(element, fitWidth);
  fonts.addEventListener("loadingdone", refit);
  return () => fonts.removeEventListener("loadingdone", refit);
}

/** 这一格此刻是不是按内容长（`field-sizing: content` 生效着）。 */
export function sizesToContent(element: HTMLElement): boolean {
  return getComputedStyle(element).getPropertyValue("field-sizing") === "content";
}

/**
 * 宽度一变就重写高度（折行跟着宽度变）。只看宽度：写高度本身也会触发它，那一下宽度没变，不再写。跟着字写宽的那一种（`fitWidth`）：
 * 写宽那一下也会派一次，再量一遍还是那个宽，不会来回。
 */
function watchWidth(element: HTMLTextAreaElement, fitWidth: boolean): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  let width = element.clientWidth;
  const observer = new ResizeObserver(() => {
    if (element.clientWidth === width) return;
    width = element.clientWidth;
    fitToContent(element, fitWidth);
  });
  observer.observe(element);
  return observer;
}

function fitToContent(element: HTMLTextAreaElement, fitWidth: boolean): void {
  if (fitWidth) fitWidthToText(element);
  const held = element.style.height;
  element.style.height = "auto";
  const height = element.scrollHeight;
  element.style.height = height > 0 ? `${boxSize(element, height, "height")}px` : held;
}

/**
 * 量出来的那个数（`scrollHeight` / `scrollWidth`：内容 + 内边距）换成写回去的 `height` / `width`，照 `box-sizing` 算：`border-box`（Tailwind
 * 全局那一种）再加上两边的边框，`content-box` 减掉两边的内边距。~~直接写 `scrollHeight`~~：设定卡标题那一格带 1px 透明边框（聚焦时描边、
 * 字不跳），框比字矮 2px、最后一行底下切掉一截（10-21 e2e 量到；大纲标题没边框，碰不到）。
 */
function boxSize(element: HTMLElement, scroll: number, axis: "height" | "width"): number {
  const style = getComputedStyle(element);
  const [start, end] = axis === "height" ? ["top", "bottom"] : ["left", "right"];
  const px = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
  if (style.boxSizing === "border-box") return scroll + px(`border-${start}-width`) + px(`border-${end}-width`);
  return scroll - px(`padding-${start}`) - px(`padding-${end}`);
}

/**
 * 光标那一道要的宽：只给字那么宽的话，最后一个字被挤到第二行（Firefox 109、Chromium 压成 `fixed` 都量过，10-21）。认 `field-sizing` 的
 * Chromium 自己也是多留这 2px（同一个标题量出来宽 117，字 115）。
 */
const CARET = 2;

/**
 * 写宽：不折行时字有多宽——临时 `white-space: pre`、宽压成 0，量 `scrollWidth`，再写回去（加光标那一道）。同一拍里改了又改回，浏览器
 * 只排版不画。空的时候量不到占位字（Firefox 109 量出来是 0），按占位字有几个字给几个 `em`（占位是「新节点」，三个汉字一个字一 em）。
 * 没排版（`scrollHeight` 为 0，藏着、jsdom）就不写。
 */
function fitWidthToText(element: HTMLTextAreaElement): void {
  if (element.scrollHeight === 0) return;
  if (element.value === "") {
    element.style.width = `calc(${[...element.placeholder].length}em + ${CARET}px)`;
    return;
  }
  const held = { whiteSpace: element.style.whiteSpace, width: element.style.width };
  element.style.whiteSpace = "pre";
  element.style.width = "0px";
  const text = element.scrollWidth;
  element.style.whiteSpace = held.whiteSpace;
  element.style.width = text > 0 ? `${boxSize(element, text, "width") + CARET}px` : held.width;
}
