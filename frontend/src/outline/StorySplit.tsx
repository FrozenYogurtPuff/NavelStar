import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { getAppearance, setAppearance, useStoryDetailsWidth, useStoryOutlineShare } from "../appearance";
import { STORY_LINE_DETAILS_MIN_WIDTH, STORY_LINE_DETAILS_WIDTH, STORY_LINE_OUTLINE_MIN_WIDTH } from "../variants/paneFit";
import { holdBody, releaseBody } from "../variants/ResizeHandle";

/**
 * 故事计划「故事线」那一块：左边 / 上面大纲，右边 / 下面节点详情，**中间那条分隔线能拖**（作者 10-12：「故事计划-故事线，中间区域的左侧显示
 * 各种故事线和右侧显示节点具体内容的分割线，也应该能左右移动；在整体较窄时自动变为了上下布局，上下也应该能移动」）。
 *
 * 这一块 ≥ 700 左右排、窄过它上下排（`paneFit.ts` 的 `STORY_LINE_SIDE_BY_SIDE_WIDTH`，容器查询，量的是这一块不是窗口），切换点不变。两种排法
 * 各一条线、各记一个数（外观设置，跟着人走、不跟着书走），互不影响：
 *
 * - **左右排：竖线拖详情那一栏的宽**（px，`storyDetailsWidth`，缺省 348）。**画的时候夹**：大纲那一列至少 352（700 的来历）、详情至少它的最窄
 *   （`STORY_LINE_DETAILS_MIN_WIDTH`，见下面「详情最窄」）。夹写在 CSS 里（`--story-details-width` 那个 `clamp`，`100%` 是这一块的宽）：这一块变宽
 *   变窄（拖左栏、拖协作栏、窗口）都不过 React，存的数不改——这一块放宽了回到作者拖的那个宽，同 `LeftRail` 的规矩。拖的时候按同样的范围夹，
 *   存下的是夹过的数（拖不到范围外面）；夹在边上、屏幕上没动的那一下不写（存的若比画的宽，那是在更宽的时候拖的，留着）。
 * - **上下排：横线拖大纲那一块占这一块多高**（比例，`storyOutlineShare`，缺省 `null` = 原来的样子：按内容多高画、最多 60%）。存比例的理由同
 *   `collabSplit`。拖过以后大纲那一块就是这么高（`height`，不是上限）：大纲短的话底下空着一截，那是作者拖出来的；双击回到按内容画。两头的
 *   下限拖的时候量着夹（见下面「上下两头的下限」）；画的时候再按两个保底的常数夹一道，窗口变矮时不至于把工具条或详情抬头挤没。
 *
 * ## 拖的时候只重画这一层
 *
 * 只有这一层（`StorySplit`）订阅那两个数（`useStoryDetailsWidth` / `useStoryOutlineShare`）。大纲（`<main>`）和详情是 `OutlineWorkbench` 画好递进来的
 * 元素：拖的时候每一帧这一层重画，递进来的那两个元素还是同一个对象，React 不往里走——大纲长了也不卡（同 `LeftRail`）。`story-split.test.tsx`
 * 守着：拖线时大纲那一层一次都不重画。
 *
 * ## 两条线怎么摆
 *
 * 都是这一层（网格 / 一列 flex）的直接孩子，排在大纲和详情中间（Tab 的先后：大纲 → 线 → 详情）。两条都照现成的（`ResizeHandle`、
 * `CollabSplitHandle`）：9px 的透明热区骑在那条 1px 的边上，指上去显出琥珀色的线；拖的时候 `<body>` 不选字、换光标；捕获指针；方向键挪
 * （Shift 大步）；双击复原缺省。
 *
 * - 竖线 `absolute`、满高，`right` 跟着详情那一栏的宽（同一个 `--story-details-width`）。上下排时 `hidden`。绝对定位的孩子不占网格的格子。
 * - 横线是一行 0 高的 flex 项，热区从它往上探 5px、往下 4px，正骑在大纲的 `border-b` 上。左右排时 `hidden`。
 * - 糊（`useSqueezeGuard`）照旧盖整块，线跟着 `inert`：糊着的那一块本来就不能用。
 *
 * ## 详情最窄
 *
 * `STORY_LINE_DETAILS_MIN_WIDTH`（`paneFit.ts`），量法和数见那一处。
 *
 * ## 上下两头的下限
 *
 * - **大纲至少露出工具条 + 两三行**：工具条那一截量（这一块窄了它会折成两三行，`Toolbar`），加大纲那棵树的上内边距，再加 `STORY_SPLIT_ROWS`
 *   （两三行的高度）。量不到时用 `STORY_SPLIT_MIN_TOP`。
 * - **详情至少露出抬头 + 头一格**（线名 · 编号 · 删除那一行，和标题那一格；没选节点时是「点大纲里的一个节点……」那一张）：量那一格的下沿
 *   （详情滚到顶时），再加 `STORY_SPLIT_HEAD_GAP`；底部协作栏（白胶囊）横着压在这一块上时，再加它压住的那一截——不加的话抬头正好落在它底下。
 *   量不到时用 `STORY_SPLIT_MIN_BOTTOM`。
 * - 两个保底常数也是画的时候那一道夹的数。它们取的是「量出来最小」的那一档，所以画的时候那一道永远不比拖的时候那一道紧：拖到底松手，线不跳。
 * - 这一块矮到两头放不下时大纲那一头赢（同 `CollabSplitHandle`）。
 * - 这一刻画的已经越过下限（没拖过时的「最多 60%」：协作栏一高，详情的抬头就压在它底下；换了个矮窗口）：往外拖不动，往里拖一下回到范围里。
 *   夹完往反方向走的那一下不写——不然往下拖，线反倒往上跳。
 */
export function StorySplit({ outline, details, onKeyDown }: { outline: ReactNode; details: ReactNode; onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void }) {
  const width = useStoryDetailsWidth();
  const share = useStoryOutlineShare();
  return (
    <div
      data-story-split=""
      onKeyDown={onKeyDown}
      style={splitStyle(width, share)}
      className="relative flex min-h-0 flex-1 flex-col @min-[700px]:grid @min-[700px]:grid-cols-[minmax(0,1fr)_var(--story-details-width)] @min-[700px]:grid-rows-[minmax(0,1fr)]"
    >
      {outline}
      <OutlineHeightHandle share={share} />
      <DetailsWidthHandle width={width} />
      {details}
    </div>
  );
}

/**
 * 「两三行」有多高（px）：线的抬头那一行（37.5，带底下的空 43.5）+ 一个节点的标题和一行摘要（51）——真浏览器量的，样例书 10-13。摘要关掉时
 * 一个节点一行 30 上下，这么高就是抬头 + 两个节点。
 */
export const STORY_SPLIT_ROWS = 96;
/**
 * 量不到时大纲最矮多高，也是画的时候那一道夹的下限：工具条不折行时 94（这一块 ≥ 640 上下；窄了折成两三行，量到过 120 / 158 / 180）+ 树的
 * 上内边距 12 + `STORY_SPLIT_ROWS`。取的是量出来最矮的那一档，拖的时候量到的永远不比它矮。
 */
export const STORY_SPLIT_MIN_TOP = 202;
/** 详情露出头一格以后再留几像素：标题那一格底下有一条悬停 / 聚焦时才显的下划线，留出来。 */
export const STORY_SPLIT_HEAD_GAP = 8;
/**
 * 量不到时详情最矮多高，也是画的时候那一道夹的下限：抬头 + 标题框的下沿离详情顶 85（这一块窄过 480 时上内边距 `pt-4`；宽了 `pt-5`，89）+
 * `STORY_SPLIT_HEAD_GAP`。同上，取量出来最矮的那一档；底部协作栏压住的那一截不算在这里（换过位置时它不压这一块），拖的时候量。
 */
export const STORY_SPLIT_MIN_BOTTOM = 93;

/**
 * 这一层身上的两个 CSS 变量。`--story-details-width`：详情那一栏画多宽，夹在 [最窄, 这一块 − 352] 里（`100%` 在网格列和竖线的 `right` 里都是这一块
 * 的宽）。`--story-outline-height` / `--story-outline-max`：拖过才有，大纲那一块的高（`<main>` 上的 `h-[var(…,auto)]`、`max-h-[var(…,60%)]` 读它，
 * 没有就是原来的按内容画、最多 60%）。
 */
export function splitStyle(width: number | null, share: number | null): CSSProperties {
  const style: Record<string, string> = {
    "--story-details-width": `clamp(${STORY_LINE_DETAILS_MIN_WIDTH}px, ${width ?? STORY_LINE_DETAILS_WIDTH}px, calc(100% - ${STORY_LINE_OUTLINE_MIN_WIDTH}px))`,
  };
  if (share !== null) {
    style["--story-outline-height"] = `clamp(${STORY_SPLIT_MIN_TOP}px, ${Math.round(share * 1e6) / 1e4}%, calc(100% - ${STORY_SPLIT_MIN_BOTTOM}px))`;
    style["--story-outline-max"] = "none";
  }
  return style as CSSProperties;
}

const HANDLE_LINE =
  "select-none touch-none after:absolute after:bg-transparent after:transition hover:after:bg-[#b87819] focus-visible:after:bg-[#b87819] focus-visible:outline-none";

/** 这条线所在的那一层，和它里面的大纲、详情。没挂上（或者 jsdom 里量出来是 0）时是 `null`。 */
function partsOf(handle: HTMLElement | null) {
  const layout = handle?.closest<HTMLElement>("[data-story-split]") ?? null;
  const main = layout?.querySelector<HTMLElement>(":scope > main") ?? null;
  const details = layout?.querySelector<HTMLElement>(":scope > [data-plan-details]") ?? null;
  if (layout === null || main === null || details === null) return null;
  const box = layout.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  return { layout, main, details, box };
}

/** 拖到一半组件被卸掉（换页、换书、这一块换了排法）时 `<body>` 上那两笔撤干净，同 `ResizeHandle`。 */
function useReleaseOnUnmount() {
  useEffect(() => () => releaseBody(), []);
}

/** 量着这一层的大小跟着重读（只为 `aria-value*` 说实话）。没有 `ResizeObserver`（jsdom）就不量，读屏那几个数退回存下的那个。 */
function useMeasured<T>(handle: RefObject<HTMLElement | null>, read: (parts: NonNullable<ReturnType<typeof partsOf>>) => T, same: (a: T, b: T) => boolean): T | null {
  const [seen, setSeen] = useState<T | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    // 先问有没有 `ResizeObserver`，再量：jsdom 里量这一下会混进测试里记「量过谁」的探针（`scrollProbe.ts`，它拿「量过、不是容器」的那一个
    // 当被滚到的那一行；大纲页的测试一开页先挂的是故事线这一块），同 `LeftRail` 的规矩。
    if (typeof ResizeObserver === "undefined") return;
    const parts = partsOf(handle.current);
    if (parts === null) return;
    const update = () => {
      const now = partsOf(handle.current);
      if (now === null) return;
      const next = readRef.current(now);
      setSeen((held) => (held !== null && same(held, next) ? held : next));
    };
    const observer = new ResizeObserver(update);
    observer.observe(parts.layout);
    observer.observe(parts.main);
    observer.observe(parts.details);
    update();
    return () => observer.disconnect();
    // `same` 是模块级的比较函数，不跟着渲染换；`read` 走 ref，换了也读最新的那一份。
  }, [handle, same]);
  return seen;
}

/** 详情那一栏此刻能拖到的范围（这一块 `pane` 宽时）。 */
function widthRange(pane: number) {
  return { min: STORY_LINE_DETAILS_MIN_WIDTH, max: Math.max(STORY_LINE_DETAILS_MIN_WIDTH, Math.floor(pane - STORY_LINE_OUTLINE_MIN_WIDTH)) };
}

/** 存下的那个（没拖过是 348）在这一块 `pane` 宽时画多宽：和 `--story-details-width` 那个 `clamp` 同一个算法。 */
function drawnWidth(stored: number | null, pane: number): number {
  const { min, max } = widthRange(pane);
  return Math.min(Math.max(stored ?? STORY_LINE_DETAILS_WIDTH, min), max);
}

const sameBox = (a: { now: number; max: number }, b: { now: number; max: number }) => a.now === b.now && a.max === b.max;

/** 左右排那条竖线：拖详情那一栏的宽。往右拖详情变窄、大纲变宽。 */
function DetailsWidthHandle({ width }: { width: number | null }) {
  const self = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ startX: number; startWidth: number } | null>(null);
  useReleaseOnUnmount();
  const seen = useMeasured(
    self,
    (parts) => ({ now: Math.round(parts.details.getBoundingClientRect().width), max: widthRange(parts.box.width).max }),
    sameBox,
  );

  /** 把详情设成 `next` 宽：夹进这一刻的范围；夹完和屏幕上的一样（夹在边上没动）就不写。 */
  const apply = (next: number) => {
    const parts = partsOf(self.current);
    if (parts === null) return;
    const { min, max } = widthRange(parts.box.width);
    const wanted = Math.min(Math.max(Math.round(next), min), max);
    // 和「存下的那个此刻画多宽」比，不和量到的比：一帧里连着几下 pointermove 时 DOM 还没跟上，量到的是上一帧的。
    if (wanted === drawnWidth(getAppearance().storyDetailsWidth, parts.box.width)) return;
    setAppearance({ storyDetailsWidth: wanted });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const parts = partsOf(self.current);
    if (parts === null) return;
    event.preventDefault();
    // 从屏幕上那个宽起拖（存的比画的宽时，画的是夹过的那个），不跳。
    dragging.current = { startX: event.clientX, startWidth: Math.round(parts.details.getBoundingClientRect().width) };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    holdBody("col-resize");
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = dragging.current;
    if (held === null) return;
    apply(held.startWidth - (event.clientX - held.startX));
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) event.currentTarget.releasePointerCapture(event.pointerId);
    releaseBody();
  };

  return (
    <div
      ref={self}
      role="separator"
      aria-orientation="vertical"
      aria-label="调整节点详情宽度"
      aria-valuenow={seen?.now ?? width ?? STORY_LINE_DETAILS_WIDTH}
      aria-valuemin={STORY_LINE_DETAILS_MIN_WIDTH}
      aria-valuemax={seen?.max}
      tabIndex={0}
      data-story-split-handle="width"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={() => setAppearance({ storyDetailsWidth: null })}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16;
        const parts = partsOf(self.current);
        if (parts === null) return;
        const now = drawnWidth(getAppearance().storyDetailsWidth, parts.box.width);
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          apply(now + step);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          apply(now - step);
        }
      }}
      style={{ right: "calc(var(--story-details-width) - 4px)" }}
      className={`absolute inset-y-0 z-20 hidden w-[9px] cursor-col-resize @min-[700px]:block ${HANDLE_LINE} after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2`}
    />
  );
}

/** 详情那一栏顶上要露出来的那一截（抬头 + 头一格）多高，含底部协作栏压住的那一截。量不到是 `null`。 */
function detailsHeadHeight(parts: NonNullable<ReturnType<typeof partsOf>>): number | null {
  const { details, box } = parts;
  // 选了节点：`OutlineDetails` 的第二格（标题框，或者 live 改标题时换上的那一格）；没选：那一张「点大纲里的一个节点……」。
  const head = details.querySelector<HTMLElement>('aside[aria-label="节点详情"] > :nth-child(2)') ?? (details.firstElementChild as HTMLElement | null);
  if (head === null) return null;
  const top = details.getBoundingClientRect().top;
  const end = head.getBoundingClientRect().bottom - top + details.scrollTop;
  if (end <= 0) return null;
  // 底部协作栏（`CollabDock` 的白胶囊）浮在页面上，横着和这一块有交叠、又压到这一块底边以上时，压住的那一截也得让出来。
  let covered = 0;
  const dock = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (dock !== null) {
    const bar = dock.getBoundingClientRect();
    if (bar.height > 0 && bar.left < box.right && bar.right > box.left && bar.top < box.bottom) covered = box.bottom - Math.max(bar.top, box.top);
  }
  return Math.ceil(end + STORY_SPLIT_HEAD_GAP + covered);
}

/** 大纲那一块顶上要露出来的那一截（工具条 + 两三行）多高。量不到是 `null`。 */
function outlineHeadHeight(parts: NonNullable<ReturnType<typeof partsOf>>): number | null {
  const { main } = parts;
  const toolbar = main.firstElementChild as HTMLElement | null;
  const tree = main.querySelector<HTMLElement>('[role="tree"]');
  if (toolbar === null || tree === null) return null;
  const end = toolbar.getBoundingClientRect().bottom - main.getBoundingClientRect().top;
  if (end <= 0) return null;
  const pad = parseFloat(getComputedStyle(tree).paddingTop) || 0;
  const border = parseFloat(getComputedStyle(main).borderBottomWidth) || 0;
  return Math.ceil(end + pad + STORY_SPLIT_ROWS + border);
}

/** 上下排那条横线：拖大纲那一块的高（按这一块的比例存）。往下拖大纲变高、详情变矮。 */
function OutlineHeightHandle({ share }: { share: number | null }) {
  const self = useRef<HTMLDivElement>(null);
  const dragging = useRef<{ startY: number; startHeight: number } | null>(null);
  useReleaseOnUnmount();
  const seen = useMeasured(
    self,
    (parts) => ({ now: Math.round((parts.main.getBoundingClientRect().height / parts.box.height) * 100), max: 100 }),
    sameBox,
  );

  /** 大纲那一块此刻画多高：拖过的按存下的比例（和 `--story-outline-height` 那个 `clamp` 同一个算法），没拖过的量。 */
  const drawnHeight = (parts: NonNullable<ReturnType<typeof partsOf>>): number => {
    const held = getAppearance().storyOutlineShare;
    if (held === null) return parts.main.getBoundingClientRect().height;
    return Math.max(STORY_SPLIT_MIN_TOP, Math.min(held * parts.box.height, parts.box.height - STORY_SPLIT_MIN_BOTTOM));
  };

  /** 把大纲那一块设成 `height` 高：夹在两头之间；夹完和屏幕上的一样就不写。 */
  const apply = (height: number) => {
    const parts = partsOf(self.current);
    if (parts === null) return;
    const pane = parts.box.height;
    const min = Math.max(STORY_SPLIT_MIN_TOP, outlineHeadHeight(parts) ?? 0);
    const max = Math.max(min, pane - Math.max(STORY_SPLIT_MIN_BOTTOM, detailsHeadHeight(parts) ?? 0));
    const wanted = Math.min(Math.max(height, min), max);
    const drawn = drawnHeight(parts);
    // 这一刻画的已经在范围外面（没拖过时按内容画、最多 60%，底部协作栏一高就压住详情的抬头；换了个矮窗口），又往外拖：夹完是往反方向走，
    // 线会逆着鼠标跳——不动。往里拖照常，一下回到范围里。
    if ((height > drawn && wanted < drawn) || (height < drawn && wanted > drawn)) return;
    if (Math.round(wanted) === Math.round(drawn)) return;
    setAppearance({ storyOutlineShare: Math.round((wanted / pane) * 10000) / 10000 });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const parts = partsOf(self.current);
    if (parts === null) return;
    event.preventDefault();
    dragging.current = { startY: event.clientY, startHeight: parts.main.getBoundingClientRect().height };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    holdBody("row-resize");
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const held = dragging.current;
    if (held === null) return;
    apply(held.startHeight + (event.clientY - held.startY));
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current === null) return;
    dragging.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === true) event.currentTarget.releasePointerCapture(event.pointerId);
    releaseBody();
  };

  return (
    <div className="relative z-20 h-0 shrink-0 @min-[700px]:hidden">
      <div
        ref={self}
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整大纲与节点详情的分界"
        aria-valuenow={seen?.now ?? Math.round((share ?? 0.6) * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        tabIndex={0}
        data-story-split-handle="height"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stop}
        onPointerCancel={stop}
        onDoubleClick={() => setAppearance({ storyOutlineShare: null })}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 64 : 16;
          const parts = partsOf(self.current);
          if (parts === null) return;
          const now = drawnHeight(parts);
          if (event.key === "ArrowUp") {
            event.preventDefault();
            apply(now - step);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            apply(now + step);
          }
        }}
        className={`absolute inset-x-0 -top-[5px] h-[9px] cursor-row-resize ${HANDLE_LINE} after:inset-x-0 after:top-1/2 after:h-px after:-translate-y-1/2`}
      />
    </div>
  );
}
