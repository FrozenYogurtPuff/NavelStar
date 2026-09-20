import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { revealProposedItem } from "../agent/CollabRound";
import { ComposerSlotProvider } from "../agent/composerSlot";
import { getAppearance, useAppearance, MEASURE_WIDTH } from "../appearance";
import { useSession } from "../session";
import { Glyph } from "../ui";

/**
 * 协作那一格常驻：**只挂一份，换页不卸**；底部协作栏三页只有**一条**，浮在页面最上层（live mode 第一块 LB）。
 *
 * ## 为什么
 *
 * 从前三个页面各挂各的协作格（`Workbench` 那个三元换页 = 卸掉一页挂上另一页）。L0 探针（`research/l0-probe-page-switch.md`）
 * 在真浏览器里跑出来：回答到一半换页，这一格连同 AG-UI runtime 一起卸掉，那条对话请求当场中止（`net::ERR_ABORTED`），
 * 后端同一刻取消这一轮——后面的提议不再产生、这一轮不存、已进库的提议成了没有卡的孤儿、输入框里没发的字丢掉。作者在
 * 8000 上今天就碰得到。live mode 的「每出一条就跳到一条」第一次跨页就会把这一轮掐断。
 *
 * 作者 2026-09-17 又要「所有页面都有底部协作栏，碍事时收成浮动按钮」，09-18 看了半成品改定：「其它部分仍然占据完整height，
 * 协作栏在低端居中且float，z-index在其他层次之上」「收起……变为一个小的 FAB button，icon 为铅笔周围有一些小星星……这个 FAB
 * button 可以四处拖动，点击后在原位置还原之前的底边协作栏。」
 *
 * ## 协作格怎么做到「换页不卸」
 *
 * 协作格（`body`，就是 `CollabBody`）在这里**只渲染一次**，portal 进一个**常驻的节点**（`paneHost`），不 portal 进哪一页自己
 * 的格子。三个页面各自只在侧栏里摆一个空位置（`CollabPaneSlot`）；换页时是这个常驻节点**在 DOM 里**被新那一页的空位置领走
 * （`appendChild`），React 那棵树一个节点都不动。
 *
 * **不是「portal 进当前页的格子」**：`createPortal` 的容器一换，React 会把里面整棵卸掉重挂——runtime、正在跑的那一轮、输入框里
 * 的字照丢，和从前一模一样，只是换了个写法。守卫在 `collab-dock.test.tsx`「换来换去，协作格始终是同一个」：数的是
 * `CollabThread` 挂载 / 卸载的次数，不是屏幕上字还在不在。
 *
 * ## 底栏为什么只有一条、放在三页外面
 *
 * ~~三页各自在主内容区底部摆一个位置，底栏节点在它们之间搬~~——第一版就是这样，故事计划页、世界观页还在各栏外面垫了一条和
 * 底栏一样高的底边留白。作者 09-18 在故事计划页上圈出来两件事：各栏底部被一条底色截掉一截（「上方部分显示不完全」），底栏
 * 和创作页不在同一个位置（「不居中」）。
 *
 * 所以底栏现在是这一层里**绝对定位的一条**，不在任何一页的布局流里：各栏照旧占满整个高度，内容滚到它下面；它盖在最上层。
 * 三页用的是同一个节点、同一组坐标，切页时它一个像素都不动：
 *
 * - **横向照创作页正文那一列**：创作页正文那一列左边是章树（`StructureTree` 的 `w-[232px]`），右边是侧栏（`UnifiedSidebar` 的
 *   `w-[316px]`），底栏从前就铺在这一列底部，里面 `mx-auto max-w-[760px] px-14` 和正文同宽。这里 `left-[232px] right-[316px]`
 *   就是那一列——那两处宽度改了，这两个数要跟着改。
 * - **层级**：`z-30`。页面里的各栏、侧栏都没有自己的层级，所以它在它们上面；确认框 / 设置框（`fixed` 的 `z-40` / `z-50`，
 *   portal 到 body）和拖动中的节点卡预览（`z-[100]`）在它上面。
 * - **各滚动区底部的余量**：底栏此刻多高写进 `--collab-dock-space`（这一层的 CSS 变量，底栏自己量），故事计划页、世界观页各个
 *   滚动区在自己原来的底边留白上加这么多，滚到底时最后一项落在底栏上方；时序图底下那行不滚动的图例也垫这么多。创作页正文照旧
 *   `pb-52`（量过的余量，没动）。收着或者这一页没有协作格时是 0。
 *
 * **量过的数 · 2026-09-19（当前这一版）**（headless chromium，样例书《巡夜录》，1440×900）：
 *
 * - **有底色的那几列，底边 = 窗口底（900），三页零差**：创作页左栏 `#f4f0ea` / 正文列 `#fffdf9` /
 *   侧栏 `#f7f4ef`；故事计划页 `#f7f3ee` / 故事线 `#f4f0ea` / `#f3eee8` / 侧栏；世界观页 `#f7f3ee` /
 *   `#fffdf9` / 侧栏。故事计划页上另有两块 `#fffdf9` 停在 484 和 755——那是**节点详情卡和画布卡**，
 *   卡本来就该在内容处结束，不是列。
 * - 滚到底「最后一项下沿 → 白胶囊上沿」：创作页正文 778、故事计划页故事线左栏 49、世界观页侧栏
 *   那一格 316。**都 > 0，没有一项被盖住。**
 *
 * **这一版修的是什么**：世界观页原来把 `--collab-dock-space` 那段留白挂在**包着左右两栏的滚动容器**
 * 上，而里面那个 grid 是 `flex-1`，只长到内容盒——两列的底色提前断掉，padding 那一段露出外层底色
 * （作者 2026-09-19：「主界面仍然不是全高，被底栏狠狠切走了一大块」）。留白挪进两列各自身上就好了。
 *
 * **上一轮（2026-09-18）为什么没量出来**：那次量的是 `[data-workbench]` 的底边，而它一直贴着窗口底
 * ——出问题的是它**里面**那几列。量错了对象，数字全是对的，结论是错的。这一版改量「有底色的那几列」。
 *
 * ---
 *
 * **上一版量过的数**（2026-09-18，headless chromium，样例书《巡夜录》，协作栏展开、没有引用条；白胶囊高 92，底栏连底下 `pb-6` 共 116）：
 *
 * - 白胶囊中心 x / 宽度，三页七格逐格量，全相等：窗口 1440 宽时 **678 / 648**（左边 354，正对正文那一栏的左边）；1180 宽时
 *   **548 / 520**。678 是正文那一列（232～1124）的中点，**不是窗口中点（720）**，也不是故事计划页、世界观页主内容区（0～1124）的
 *   中点（562）——作者要的是「和创作页同一个位置、切页不跳」。
 * - 三页各栏底边都贴到窗口底（`[data-workbench]` 底 = 窗口高），底栏和它里面那一格背景透明。
 * - 滚到底之后「最后一项的下沿 → 白胶囊上沿」（1440×900；1440×620 与 1180×760 下同样没有一项被盖住）：
 *   创作页正文最后一行 119.5（改之前同一环境量也是 119.5）；故事线左栏 48.5、节点详情 60.8；大纲最后一个章纲框 73.5；时间轴右边
 *   详情 41.5，左边列表 1440×620 下 78（列表那个滚动区没垫之前是 −38：最后两行压在白胶囊底下）；列表底部「新建时间点 / 新建文件夹」
 *   那一条不滚动，它最右在 295，白胶囊左边在 354，横向不重叠；时序图图例文字
 *   10；设定卡 36.5；参考资料 36。
 * - 设置框打开时，白胶囊中心那一点命中的是设置框那一层（`z-40`）；底栏的祖先里没有另开层叠上下文的（没有 z-index / transform /
 *   opacity），`z-30` 是和页面、弹框在同一层里比的。
 *
 * ## 搬节点的两个代价，各自补上
 *
 * - **滚动位置**：一个节点从 DOM 上摘下来再挂回去，浏览器把它里面每个滚动区的位置清成 0。所以侧栏那个空位置交出去之前
 *   记下协作格里每个 `[data-collab-scroll]` 的位置，领到之后原样写回（`scrollOffsets` / `restoreScroll`）。
 * - **「换页重读一遍清单」**：从前靠重挂——三个页面各挂一份，挂一次读一次（裁决 Q3：清单不轮询，作者从别处回来得看见
 *   新的）。常驻之后没有重挂了，换页时由这里往会话上记一笔 `noteCollabActivity`，提议卡照那根线重读，意思不变。
 */
type Dock = {
  paneHost: HTMLElement;
  /**
   * 「在协作栏里看这一条」——主界面上点了一处 diff 走的就是这条路（L7x）。
   *
   * 收起成 FAB 时**先展开再定位**：不展开的话作者点了主界面上那一处，屏幕上什么都不
   * 发生，他只会再点一次。
   */
  revealItem: (itemId: string) => void;
  /** 这一页侧栏里有没有协作格的位置（有几个）。没有（空包的创作页）就不画底栏和浮动按钮。 */
  notePaneSlot: (delta: 1 | -1) => void;
  scroll: MutableRefObject<Map<string, number>>;
};

const DockContext = createContext<Dock | null>(null);

function useDock(): Dock {
  const dock = useContext(DockContext);
  if (dock === null) {
    throw new Error("协作格的位置只能摆在 CollabDock 里面（VariantA 那一层包着三个页面）");
  }
  return dock;
}

/**
 * 「在协作栏里看这一条」。主界面上每一处 diff 点下去走的都是它（L7x）。
 *
 * 外面那一层（`useRevealLiveItem`）负责说「点中的是哪一条」——**那个 id 从 live 手上
 * 正画着的那一条来，不从 DOM 上猜**。
 */
export function useRevealItem(): (itemId: string) => void {
  return useDock().revealItem;
}

function scrollOffsets(root: HTMLElement): Map<string, number> {
  const offsets = new Map<string, number>();
  root.querySelectorAll<HTMLElement>("[data-collab-scroll]").forEach((area) => {
    const key = area.dataset.collabScroll;
    if (key !== undefined) offsets.set(key, area.scrollTop);
  });
  return offsets;
}

function restoreScroll(root: HTMLElement, offsets: Map<string, number>) {
  root.querySelectorAll<HTMLElement>("[data-collab-scroll]").forEach((area) => {
    const key = area.dataset.collabScroll;
    const top = key === undefined ? undefined : offsets.get(key);
    // 没变就不写：别处数「谁被滚过」（`VariantAWrite.test`「光标换章不会把侧栏拽走」一族）。
    if (top !== undefined && area.scrollTop !== top) area.scrollTop = top;
  });
}

/** 浮动按钮见方多大（`h-11 w-11`）。拖动时夹回窗口里要用。 */
export const FAB_SIZE = 44;
/** 刚收起、还没拖过时，按钮离主内容区右边、窗口底边各多远（同原来底栏的 `pb-6`）。 */
const FAB_MARGIN = 24;
/**
 * 主内容区右边就是侧栏的左边。~~`const SIDEBAR_WIDTH = 316`~~——2026-09-20 起侧栏宽度是
 * 作者拖出来的，读那份程序设置（`appearance.ts`）。留一个函数而不是把 `getAppearance()`
 * 写到调用点上，是因为下面 `defaultFab` 是个纯函数、要能在测试里单独喂一个宽度。
 */
function sidebarWidth(): number {
  return getAppearance().rightWidth;
}
/** 按下之后挪动超过这么多像素才算拖；不到就是点（手抖一下不该把一次点击吞掉）。 */
export const DRAG_THRESHOLD = 4;

export type FabPosition = { readonly left: number; readonly top: number };

/** 按钮左上角夹回窗口里：拖不出去，窗口缩小了也夹回来。 */
export function clampFab(position: FabPosition, width: number, height: number): FabPosition {
  return {
    left: Math.min(Math.max(0, position.left), Math.max(0, width - FAB_SIZE)),
    top: Math.min(Math.max(0, position.top), Math.max(0, height - FAB_SIZE)),
  };
}

/** 还没拖过时按钮在哪：主内容区右下角（CONTROL 2026-09-17 原定那一处）。 */
function defaultFab(width: number, height: number): FabPosition {
  return clampFab(
    { left: width - sidebarWidth() - FAB_MARGIN - FAB_SIZE, top: height - FAB_MARGIN - FAB_SIZE },
    width,
    height,
  );
}

/**
 * 包在三个页面外面（`VariantA`）。`body` 是协作格本身（`CollabBody`）——从外面递进来，不在这里 import：
 * `CollabBody` 住在 `VariantAWrite.tsx`，而那边要 import 这里的 `CollabPaneSlot`。
 */
export function CollabDock({ body, children }: { body: ReactNode; children: ReactNode }) {
  const session = useSession();
  const appearance = useAppearance();
  const [paneHost] = useState(() => {
    const host = document.createElement("div");
    // 和 `CollabPane` 最外一层同一套：侧栏里那个空位置是 flex 列，协作格要占满它。
    host.className = "flex min-h-0 flex-1 flex-col";
    host.dataset.collabHost = "pane";
    return host;
  });
  const [composerHost] = useState(() => {
    const host = document.createElement("div");
    host.dataset.collabHost = "composer";
    return host;
  });
  const [paneSlots, setPaneSlots] = useState(0);
  const notePaneSlot = useCallback((delta: 1 | -1) => setPaneSlots((count) => count + delta), []);
  /** 底栏收起着没有。**这次打开期间三页共用，不跨刷新**（CONTROL 2026-09-17）：状态就住在这一层，刷新就回到展开。 */
  const [collapsed, setCollapsed] = useState(false);
  /** 浮动按钮拖到了哪（视口坐标）。`null` = 还没拖过，在主内容区右下角。同样只活这一次打开。 */
  const [fab, setFab] = useState<FabPosition | null>(null);
  const [space, setSpace] = useState(0);
  const scroll = useRef(new Map<string, number>());
  const barRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);

  const shown = paneSlots > 0;
  const collapse = useCallback(() => setCollapsed(true), []);
  /**
   * 定位到侧栏那张卡。**走 `revealProposedItem`，不另写第二份**：找卡 + 滚过去 + 闪一下
   * 协作栏内部早就有这一套，卡上的锚点是 `data-proposed-item-id`。
   *
   * 下一帧再定位一次：刚展开那一下版面还在变（底栏占的高度、侧栏的滚动位置），
   * 这一帧算出来的位置下一帧就不对了。**不用定时器估**。
   */
  const revealItem = useCallback(
    (itemId: string) => {
      setCollapsed(false);
      revealProposedItem(paneHost, itemId);
      if (typeof requestAnimationFrame !== "function") return;
      requestAnimationFrame(() => revealProposedItem(paneHost, itemId));
    },
    [paneHost],
  );

  // 输入框那个常驻节点挂进底栏，只挂一次：底栏这一格自己就是常驻的。
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (slot === null) return;
    slot.appendChild(composerHost);
    return () => {
      if (composerHost.parentNode === slot) slot.removeChild(composerHost);
    };
  }, [composerHost]);

  /*
    底栏此刻多高 → `--collab-dock-space`。展开时量底栏自己（白胶囊 + 底下 `pb-6`，框里字多了、挂了引用条都会长）；收着、或者
    这一页没有协作格，是 0。jsdom 没有 `ResizeObserver`、也不排版：那里一直是 0，不影响任何判据。
  */
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (bar === null) return;
    const report = () => setSpace(shown && !collapsed ? bar.offsetHeight : 0);
    report();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(report);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [shown, collapsed]);

  /*
    换页重读一遍清单（见文件头「搬节点的两个代价」第二条）。认的是**上一次见到的那一页**，不是「第一次跑不算」：
    StrictMode 下挂载时 effect 跑两遍，拿「第一次」判会在开页那一刻白记一笔。
  */
  const surface = session.surface;
  const seenSurface = useRef(surface);
  const noteCollabActivity = session.noteCollabActivity;
  useEffect(() => {
    if (seenSurface.current === surface) return;
    seenSurface.current = surface;
    noteCollabActivity();
  }, [surface, noteCollabActivity]);

  const dock = useMemo<Dock>(
    () => ({ paneHost, notePaneSlot, scroll, revealItem }),
    [paneHost, notePaneSlot, revealItem],
  );
  return (
    <DockContext.Provider value={dock}>
      <div
        data-collab-dock-root=""
        className="relative h-full"
        style={{ "--collab-dock-space": `${space}px` } as CSSProperties}
      >
        {children}
        {/*
          底栏。外面这一层 `pointer-events-none`：别把各栏最下面几行挡成点不着——吃点击的只有白胶囊自己（它自带
          `pointer-events-auto`）。收着时里面那一格 `hidden`（藏不是卸：输入框那个节点和框里的字都还在）。
        */}
        <div
          ref={barRef}
          data-collab-dock=""
          hidden={!shown}
          /*
            ~~`left-[232px] right-[316px]`~~：这两个数**和两栏的宽度是同一组数**，写死在
            这里的后果是作者一拖侧栏，底栏那个输入框就和正文错开（这一处是 CONTROL
            2026-09-20 点名要守住的）。现在两边都从 `appearance.ts` 读同一份。
          */
          style={{ left: appearance.leftWidth, right: appearance.rightWidth }}
          className="pointer-events-none absolute bottom-0 z-30"
        >
          <div
            ref={slotRef}
            data-collab-slot="composer"
            hidden={collapsed}
            /* ~~`max-w-[760px]`~~：和正文那一列**同宽**是这一格从一开始就有的约定
               （文件头「里面 `mx-auto max-w-[760px] px-14` 和正文同宽」）。正文那一列
               2026-09-20 起有宽/标准/窄三档，这里跟着读同一个数，否则作者调窄正文之后
               输入框会比正文宽出一截。 */
            style={{ maxWidth: MEASURE_WIDTH[appearance.measure] }}
            className="pointer-events-none mx-auto px-14 pb-6"
          />
        </div>
        {shown && collapsed && (
          <CollabFab
            position={fab}
            onMove={setFab}
            onRestore={() => setCollapsed(false)}
          />
        )}
      </div>
      {createPortal(
        <ComposerSlotProvider
          slot={composerHost}
          floating
          // 三页里只有创作页有正文可滚，引用条点得回来（`composerSlot.tsx` 的 `revealsQuote`）。
          revealsQuote={surface === "write"}
          onCollapse={collapse}
        >
          {body}
        </ComposerSlotProvider>,
        paneHost,
      )}
    </DockContext.Provider>
  );
}

/**
 * 侧栏里放对话的空位置（三个页面的 `UnifiedSidebar` 的 `pane`）。挂上时领走常驻的协作格节点，卸下时交还。
 *
 * 用 `useLayoutEffect`：换页那一次提交里，旧那一页的清理（交还）一定跑在新那一页领走之前，而且都在浏览器画之前——
 * 作者看不见协作格空着的那一帧。
 */
export function CollabPaneSlot() {
  const { paneHost, scroll, notePaneSlot } = useDock();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    if (slot === null) return;
    slot.appendChild(paneHost);
    restoreScroll(paneHost, scroll.current);
    notePaneSlot(1);
    return () => {
      scroll.current = scrollOffsets(paneHost);
      if (paneHost.parentNode === slot) slot.removeChild(paneHost);
      notePaneSlot(-1);
    };
  }, [paneHost, scroll, notePaneSlot]);
  /*
    ~~live mode 那个全局开关的第二个入口（L9）。~~ **2026-09-18 作者撤掉了**（原话：
    「这个移动到设置里吧，现在在这里太丑了」）。开关只剩设置页那一处
    （`settings/CollabPanel.tsx`）；协作栏这一格从此只放协作那一块，不再多一条横边。
  */
  return <div ref={ref} data-collab-slot="pane" className="flex min-h-0 flex-1 flex-col" />;
}

/**
 * 收起之后那颗浮动按钮（作者 09-18：「变为一个小的 FAB button，icon 为铅笔周围有一些小星星……可以四处拖动，点击后在原位置还原
 * 之前的底边协作栏」）。
 *
 * - **拖和点分开**：按下之后挪动超过 `DRAG_THRESHOLD` 才算拖；拖过的那一下松手浏览器照样补发一次 `click`，吞掉它。**只吞指针
 *   那一次**：键盘 Enter / 空格触发的 `click` 的 `detail` 是 0，永远算点（拖完马上按键也不会被吞）。
 * - **点一下恢复的是底部那一条**，不在按钮这里展开：按钮只是收起时的把手，底栏的位置由 `CollabDock` 那一层定。
 * - **拖不出窗口**：拖动中和窗口缩放后都夹回可视区（`clampFab`）。
 * - `position: fixed`，`z-30`：和底栏同一层，确认框、设置框、拖动中的节点卡预览在它上面。
 * - `touch-action: none`：触控板 / 触屏上按住拖不被浏览器拿去滚页面。
 */
function CollabFab({
  position,
  onMove,
  onRestore,
}: {
  position: FabPosition | null;
  onMove: (next: FabPosition) => void;
  onRestore: () => void;
}) {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const at =
    position === null
      ? defaultFab(viewport.width, viewport.height)
      : clampFab(position, viewport.width, viewport.height);

  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: FabPosition;
    moved: boolean;
  } | null>(null);
  /** 刚拖完：浏览器接着补发的那一次指针 `click` 不算点。 */
  const swallowClick = useRef(false);

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    swallowClick.current = false;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: at,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = drag.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    const dx = event.clientX - held.startX;
    const dy = event.clientY - held.startY;
    if (!held.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    held.moved = true;
    onMove(
      clampFab(
        { left: held.origin.left + dx, top: held.origin.top + dy },
        window.innerWidth,
        window.innerHeight,
      ),
    );
  };
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = drag.current;
    if (held === null || held.pointerId !== event.pointerId) return;
    drag.current = null;
    if (held.moved) swallowClick.current = true;
  };

  return (
    <button
      type="button"
      data-collab-fab=""
      aria-label="展开协作栏"
      title="展开协作栏（按住可以拖开）"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={(event) => {
        endDrag(event);
        swallowClick.current = false;
      }}
      onClick={(event) => {
        if (swallowClick.current) {
          swallowClick.current = false;
          if (event.detail !== 0) return;
        }
        onRestore();
      }}
      style={{ left: at.left, top: at.top, touchAction: "none" }}
      className="fixed z-30 grid h-11 w-11 cursor-grab place-items-center rounded-full bg-[#172c2a] text-[24px] text-[#f6e7b0] shadow-[0_10px_28px_rgba(73,58,43,0.22)] transition-colors hover:bg-[#22403c] active:cursor-grabbing"
    >
      <Glyph name="aiWrite" />
    </button>
  );
}
