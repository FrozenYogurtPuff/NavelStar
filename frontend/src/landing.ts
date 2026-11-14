import { useEffect, useRef, type RefObject } from "react";
import { diffHidden } from "./diff";
import { useSession } from "./session";

/**
 * 换到一条提议时，主界面**落到那一条第一处改动上**（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分：如参考资料中中间才出现
 * diff，点击卡片时，显示参考资料页，viewport从出现diff那段开始」）。
 *
 * 一份算法，几处共用：正文预览（`PreviewManuscript`，单编章纲 / 卷纲 / 参考资料正文同它）、世界观那一页（`WorldWorkbench`）。
 *
 * - **落点是第一块带颜色的改动自己**：问画出来的那个元素的矩形，不另算一份位置（位置算两遍就有两份说法，屏幕上只画得出一份）。
 * - **离那一层顶上留 `LANDING_TOP`**：和正文里「查找点名的那一处」、正文预览同一个数——几处滚的都是同一类字，落点高低差一截，作者会以为
 *   跳到了不同的地方。
 * - **只写要滚的那几层自己的 `scrollTop`，不用 `scrollIntoView`**：后者按规范把每一个可滚的祖先都滚一遍，`overflow: hidden` 的也在内
 *   （理由在 `variants/scrollProbe.ts` 抬头）。
 * - **认令牌，不认内容**（`Session.liveReveal`）：只在「换到这一条」那一下落一次；生成中字还在长、重画，不把作者自己滚过的位置拉回去。
 */

/** 落点离那一层滚动区顶上留多少。 */
export const LANDING_TOP = 72;

/** 主界面上一条提议画出来的样子：逐字的红删绿增、绿影那一行、罩着的那一行、新添的那张卡。 */
export const LANDING_MARKS = "[data-diff], [data-live-ghost], [data-live-mark], [data-proposed-card]";

/**
 * `scope` 里**正看着的那一条**画的第一块（DOM 顺序）。本轮走过的那几处也还画着（浅的那几层，`liveLayers`），挂着 `data-live-faint`
 * （`LiveHit` 的 `faint`、清单那一行的记号）：先跳过它们——同一张卡上前一条改过的那一格排在前面时，不落到它身上。一块不浅的都没有
 * （正看着的那一条已经应用了、整条画浅）才认浅的。
 *
 * **这一档藏起来的那一侧不认**（diff 三种看法，`diff.ts` 的 `diffHidden`）：显示新版时删掉的那一截不画，落到它身上量出来是一个空矩形，
 * 滚到的是那一层的顶上。一块看得见的都没有（这一条只删不加、又选了显示新版）才退回藏着的那一块——照旧落在那一处的位置附近。
 */
export function firstLiveMark(scope: ParentNode): HTMLElement | null {
  const all = [...scope.querySelectorAll<HTMLElement>(LANDING_MARKS)];
  const shown = all.filter((one) => !diffHidden(one));
  const marks = shown.length > 0 ? shown : all;
  return marks.find((one) => one.closest("[data-live-faint]") === null) ?? marks[0] ?? null;
}

/**
 * 把 `mark` 的顶摆到离 `scroll` 顶 `LANDING_TOP` 处（滚不到就滚到头）。只写这一个容器的 `scrollTop`。
 *
 * jsdom 里所有 rect 都是 0，这一句在那儿写下去的永远是 0——组件测试钉得住的是「写的是哪个容器、量的是哪一块」，钉不了滚到了哪。
 */
export function alignInScroll(scroll: HTMLElement, mark: HTMLElement): void {
  const top = mark.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
  scroll.scrollTop = Math.max(0, scroll.scrollTop + top - LANDING_TOP);
}

/** 这一层此刻会滚：`overflow-y` 是 auto / scroll，而且内容比它高。 */
function scrolls(element: HTMLElement): boolean {
  if (element.scrollHeight <= element.clientHeight + 1) return false;
  const overflow = getComputedStyle(element).overflowY;
  return overflow === "auto" || overflow === "scroll";
}

/**
 * 这一层此刻看得见的那一截（窗口坐标）：它自己的内容区和窗口相交的那一截。~~再扣掉横着压在它上面的底部协作栏（`CollabDock` 的白胶囊浮在
 * 页面上，没换位置时压着中间那一格底下一二百像素）~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进协作栏最底下、不再浮，压不到任何一层滚动区。
 */
function visibleBand(scroll: HTMLElement): { top: number; bottom: number } {
  const box = scroll.getBoundingClientRect();
  const top = Math.max(box.top + scroll.clientTop, 0);
  const bottom = Math.min(box.top + scroll.clientTop + scroll.clientHeight, window.innerHeight);
  return { top, bottom };
}

/**
 * 浮在页面上的那颗浮窗按钮（`FloatWindows.tsx` 的 `data-float-launcher-button`，没拖过时在左下角）压着 `mark`：左栏（章树、清单）最后
 * 几行常常就在它底下，整行在那一层看得见的那一截里、开头那几个字却被它盖着（10-13 摸底量出来的：章树新添那一章的绿影「半截」）。
 * 只问矩形相交——它是一颗小圆钮，不横着压一整条（~~不像底部协作栏那样~~），不拿它去裁那一层看得见的那一截。
 */
function underLauncher(mark: DOMRect): boolean {
  const launcher = document.querySelector<HTMLElement>("[data-float-launcher-button]");
  if (launcher === null) return false;
  const button = launcher.getBoundingClientRect();
  return button.height > 0 && button.left < mark.right && button.right > mark.left && button.top < mark.bottom && button.bottom > mark.top;
}

/**
 * 落到 `mark` 上：从它往外、到 `stop`（含）为止，**每一层会滚的容器各落一次**——这一层里它已经整个看得见就不动这一层（改动整个在第一屏
 * 里不用滚，更不往下推走），不然照 `alignInScroll` 摆。由里往外：先在小框里（参考资料正文那个定高的框）滚到它，再把小框连它一起滚进外面
 * 那一栏。`stop` 外面的一层都不碰。「看得见」是那一层和窗口相交的那一截（`visibleBand`；~~扣掉底部协作栏~~，作者 11-14（单子 order-collab-layout-abcf · A）），压在浮窗按钮底下也不算（`underLauncher`）。
 */
export function landOn(mark: HTMLElement, stop: HTMLElement): void {
  for (let at = mark.parentElement; at !== null; at = at.parentElement) {
    if (scrolls(at)) {
      const rect = mark.getBoundingClientRect();
      const band = visibleBand(at);
      if (rect.top < band.top || rect.bottom > band.bottom || underLauncher(rect)) alignInScroll(at, mark);
    }
    if (at === stop) return;
  }
}

/**
 * 换到哪一条之后最多等几帧，等那一页画好、那一处量得到。从别的页跳过来（创作页点了一张世界观的卡）时，新那一页在跳的那一拍之后才挂上；
 * 晚到的读回来（书里那一份还没到）也在这里等。等满了还量不到就算了，这一个令牌作废，不留到下一次重画再落。
 */
const LANDING_WAIT_FRAMES = 60;

/**
 * 「换到这一条」那一下（`Session.liveReveal` 的号变了）落一次：`active` 时，从 `root` 里找这一条的第一处改动（`find`），落进 `root` 以内
 * 那几层（`landOn`）。
 *
 * - 号没变就不落：生成中这一条的字还在长、页面重画，作者自己滚过的位置不动。
 * - 号变了但这一页还没画好 / 那一处还量不到：逐帧再找，最多 `LANDING_WAIT_FRAMES` 帧——不在上一页的旧帧上量。
 * - 处理过的号记在这一层自己身上：这一页卸了再挂（换页回来）是新的一层，照样落一次——回来的时候滚动区本来就从头起。
 */
export function useLandOnReveal(
  root: RefObject<HTMLElement | null>,
  active: boolean,
  find: (root: HTMLElement) => HTMLElement | null,
): void {
  const session = useSession();
  const token = session.liveReveal?.requestId ?? null;
  const handled = useRef<number | null>(null);
  const findRef = useRef(find);
  findRef.current = find;
  useEffect(() => {
    if (!active || token === null || handled.current === token) return;
    let frame = 0;
    let waited = 0;
    const attempt = () => {
      const box = root.current;
      const mark = box === null ? null : findRef.current(box);
      if (box !== null && mark !== null && mark.getBoundingClientRect().height > 0) {
        handled.current = token;
        /*
          `find` 可能从 `root` 外面找回来一块：左栏 portal 进常驻的列表栏以后（作者 11-14 批的左侧导航），世界观页清单里那一行不在这一页
          那一层里。那就落到列表栏为止——`stop` 不是它的祖先，一路往上会把外面每一层都当成「`stop` 以内」。
        */
        landOn(mark, box.contains(mark) ? box : (mark.closest<HTMLElement>("[data-list-column]") ?? box));
        return;
      }
      if (waited >= LANDING_WAIT_FRAMES) {
        handled.current = token;
        return;
      }
      waited += 1;
      frame = window.requestAnimationFrame(attempt);
    };
    frame = window.requestAnimationFrame(attempt);
    return () => window.cancelAnimationFrame(frame);
  }, [token, active, root]);
}
