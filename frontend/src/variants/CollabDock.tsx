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
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { revealProposedItem } from "../agent/CollabRound";
import { ComposerSlotProvider } from "../agent/composerSlot";
import { effectiveRightWidth, useAppearance } from "../appearance";
import { clampFab, FAB_SIZE, useFabDrag, useViewportSize, type FabPosition } from "../fabDrag";
import { LAYER } from "../layers";
import { setCollabDockRoot } from "./collabDockRoot";
import { PANE_RIGHT_WIDTH_VAR } from "./paneSwap";
import { useSession } from "../session";
import { useOptionalTabs } from "../tabs/TabsProvider";
import { ACTION_FAB_CLASS, Glyph } from "../ui";

/**
 * 协作那一格常驻：**只挂一份，换页不卸**；输入框三页只有**一个**，~~浮在页面最上层（live mode 第一块 LB）~~。
 *
 * ## 输入框在协作栏最底下（作者 11-14，单子 order-collab-layout-abcf · A）
 *
 * ~~底栏浮在中间那一栏底部~~：浮着的白胶囊压在内容上——世界观「＋ 新建关系」被盖住、故事计划列表和详情底部被挡，正文底下为它空了
 * 一大段（`pb-52`）。作者看过 exp 的原型（`exp-batch9-evidence/ui/proto.mjs`）后定了：输入框挪到协作栏最底下、排在对话下面，
 * 占自己那一截高度，不再浮在中间那一栏上。所以下面「底栏为什么只有一条、放在三页外面」那一节里**横向位置、层级、各滚动区底边的余量、
 * 量过的数**都只是历史：底栏不再浮，那几样一起拿掉了（`--collab-dock-space`、`--collab-pane-dock-space`、`collabDockCover`、正文的
 * `pb-52`）。还成立的是：输入框那个节点**只有一个、常驻、换页一动不动**——它挂在协作格那个常驻节点（`paneHost`）的最底下，
 * 跟着协作格一起被各页领走（换过位置时协作栏在中间，输入框就在中间那一栏底下）。
 *
 * 收起那颗 × 和收起后那颗能拖的圆钮照旧（作者 09-19）：收起藏的是协作栏底下那一截，圆钮没拖过时在协作栏的右下角。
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
 * - **层级**：`LAYER.dock`（`layers.ts`，那里有整张次序）。页面里的各栏、侧栏都没有自己的层级，所以它在它们上面；浮窗（`float`，
 *   CONTROL 09-30：浮窗是作者自己摆的，压在协作栏上面）、各种弹层 / 确认框 / 设置框（`popup` / `modal` / `confirm`，框都 portal
 *   到 body）和拖动中跟手的那一样（`drag`）在它上面。~~`z-30`，浮窗 `z-[25]` 在它底下~~。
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
 *   opacity），`z-30` 是和页面、弹框在同一层里比的。（这一段是那天量的；2026-09-30 起底栏是 `LAYER.dock`，设置框是 `LAYER.modal`，
 *   先后没变。）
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
  /** 输入框那一截先藏起来（`useHideCollabComposer`）。 */
  hideComposer: (hidden: boolean) => void;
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
/**
 * 这一拍协作那一格画的是一页说明、不是哪一条对话（第二期：正在回答时切到别的对话标签，`CollabTab` 的「另一条对话正在回答」那一页）：输入框那一截藏起来
 * （藏不是卸：框里的字、正在回答那一条的 runtime 都还在）。不然框还摆着、发出去进的是正在回答的那一条，不是标签上这一条。外面没包 `CollabDock`（单挂协作格的测试）什么都不做。
 */
export function useHideCollabComposer(hidden: boolean) {
  const dock = useContext(DockContext);
  const hide = dock?.hideComposer;
  useLayoutEffect(() => {
    if (hide === undefined || !hidden) return;
    hide(true);
    return () => hide(false);
  }, [hide, hidden]);
}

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

/** 刚收起、还没拖过时，按钮离协作栏右边、窗口底边各多远。 */
const FAB_MARGIN = 24;
/**
 * 还没拖过时按钮在哪：~~主内容区右下角（CONTROL 2026-09-17 原定那一处）~~——输入框挪进协作栏之后（作者 11-14 · A）是**协作栏的右下角**，
 * 也就是输入框原来在的那一角。`rightInset` 是协作栏的右边离窗口右边多远：没换位置时协作栏就是右边那一格，0（窗口右下角）；换过位置
 * 协作栏在中间，是右边那一格的宽。~~`const SIDEBAR_WIDTH = 316`~~、~~右栏宽 / 中间糊了是 0~~。由 `CollabDock` 算好递进来。
 */
function defaultFab(width: number, height: number, rightInset: number): FabPosition {
  return clampFab(
    { left: width - rightInset - FAB_MARGIN - FAB_SIZE, top: height - FAB_MARGIN - FAB_SIZE },
    width,
    height,
  );
}

/**
 * 包在三个页面外面（`VariantA`）。`body` 是协作格本身（`CollabBody`）——从外面递进来，不在这里 import：
 * `CollabBody` 住在 `VariantAWrite.tsx`，而那边要 import 这里的 `CollabPaneSlot`。
 */
export function CollabDock({ body, head, bar, children }: { body: ReactNode; head?: ReactNode; bar?: ReactNode; children: ReactNode }) {
  const session = useSession();
  const appearance = useAppearance();
  const viewport = useViewportSize();
  /** 右边那一格此刻画多宽（存下的 `rightWidth` 按这一刻的窗口夹过，`appearance.ts` 的 `effectiveRightWidth`）。 */
  const rightWidth = effectiveRightWidth(appearance, viewport.width);
  /*
    ~~底栏、收起后那颗跟着中间那一格；中间那一格挤小糊上了才挪到右边那一格（`useCenterSqueezed`）~~——输入框在协作栏里了（作者 11-14 · A），
    协作栏在哪它就在哪，不再看中间糊没糊。
  */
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
    // 同下面那一截：可缩的 flex 列，矮窗口里输入框那一截缩的时候一路缩到框上面那一块（`Composer`）。
    host.className = "flex min-h-0 flex-col";
    return host;
  });
  const [paneSlots, setPaneSlots] = useState(0);
  const notePaneSlot = useCallback((delta: 1 | -1) => setPaneSlots((count) => count + delta), []);
  /** 底栏收起着没有。**这次打开期间三页共用，不跨刷新**（CONTROL 2026-09-17）：状态就住在这一层，刷新就回到展开。 */
  const [collapsed, setCollapsed] = useState(false);
  /** 输入框那一截这一拍藏着（`useHideCollabComposer`）：同收起那一样藏、不卸，只是不出浮动按钮。 */
  const [composerHidden, setComposerHidden] = useState(false);
  /** 浮动按钮拖到了哪（视口坐标）。`null` = 还没拖过，在协作栏右下角（~~主内容区右下角~~，作者 11-14 · A）。同样只活这一次打开。 */
  const [fab, setFab] = useState<FabPosition | null>(null);
  const scroll = useRef(new Map<string, number>());
  const slotRef = useRef<HTMLDivElement>(null);

  const shown = paneSlots > 0;
  const collapse = useCallback(() => setCollapsed(true), []);
  /*
    收起以后那颗按钮还没拖过时落在协作栏右下角：协作那一格的右边此刻在哪，量那一格（第二期）。~~`appearance.panesSwapped ? rightWidth : 0`~~——标签页里那个开关挂载就清成
    false，协作在左组时按钮落在窗口右下角（页面那一组），不在协作栏下面（TABS-1-FIX2 搜出来的）。标签一动（换组、互换、最小化、关掉另一组）协作那一格可能挪了，
    跟着 `tabs.state` 重量。量不出来（没摆进页面、jsdom）照旧认那个开关。
  */
  const tabsState = useOptionalTabs()?.state ?? null;
  const [paneRight, setPaneRight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!shown || !collapsed) return;
    const rect = paneHost.getBoundingClientRect();
    setPaneRight(rect.width > 0 ? rect.right : null);
  }, [shown, collapsed, paneHost, tabsState, viewport.width, viewport.height, rightWidth]);
  const fabInset = paneRight === null ? (appearance.panesSwapped ? rightWidth : 0) : Math.max(0, viewport.width - paneRight);
  /**
   * 定位到侧栏那张卡。**走 `revealProposedItem`，不另写第二份**：找卡 + 滚过去 + 闪一下
   * 协作栏内部早就有这一套，卡上的锚点是 `data-proposed-item-id`。
   *
   * 下一帧再定位一次：刚展开那一下版面还在变（底栏占的高度、侧栏的滚动位置），
   * 这一帧算出来的位置下一帧就不对了。**不用定时器估**。
   */
  const locateItem = useCallback(
    (itemId: string) => {
      revealProposedItem(paneHost, itemId);
      if (typeof requestAnimationFrame !== "function") return;
      requestAnimationFrame(() => revealProposedItem(paneHost, itemId));
    },
    [paneHost],
  );
  const revealItem = useCallback(
    (itemId: string) => {
      setCollapsed(false);
      locateItem(itemId);
    },
    [locateItem],
  );

  /*
    **协作历史跟着 live 光标走**（作者 2026-10-11：「livemode胶囊上点击采纳，跳转到下一条的时候，下方协作历史也应该移动到下一条所在的位置」，
    切版本同理）。哪几路要跟、哪几路不跟由会话那一层定（`session.liveFollow`），这里只照着找卡、滚过去、闪一下——**同一条
    `revealProposedItem`**（`locateItem`），不另写滚动；卡已经在视野里它自己不写 `scrollTop`，照样闪一下，作者眼睛找得到落点。

    **不展开底下的输入框**（`revealItem` 那一步 `setCollapsed(false)`，主界面点 diff 那一路要的）：卡在侧栏的协作历史里，不在底栏里，
    作者收起输入框是他自己的选择，胶囊上点一下 ✓ 不该把它弹回来。
  */
  const liveFollow = session.liveFollow;
  useEffect(() => {
    if (liveFollow === null) return;
    locateItem(liveFollow.itemId);
  }, [liveFollow, locateItem]);

  /*
    输入框那个常驻节点挂进协作栏最底下那一截（`data-collab-slot="composer"`），只挂一次：那一截和协作格画在同一个常驻节点里，跟着它
    一起被各页领走，自己从不换爹——`createPortal` 的容器一换 React 会把框整棵重挂，框里的字、正在跑的那一轮照丢（文件头那一节）。
  */
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (slot === null) return;
    slot.appendChild(composerHost);
    return () => {
      if (composerHost.parentNode === slot) slot.removeChild(composerHost);
    };
  }, [composerHost]);

  /*
    ~~底栏此刻多高 → `--collab-dock-space`~~、~~换过位置时量中间那一格的左边（底栏摆在哪）~~：底栏不浮了（作者 11-14 · A），
    各页不用再让出它的高度，它也不用再找自己该横在哪。

  */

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
    () => ({ paneHost, notePaneSlot, scroll, revealItem, hideComposer: setComposerHidden }),
    [paneHost, notePaneSlot, revealItem],
  );
  return (
    <DockContext.Provider value={dock}>
      <div
        ref={setCollabDockRoot}
        data-collab-dock-root=""
        className="relative h-full"
        style={
          {
            // 协作栏和中间那一块换了位置时，右边那一格多宽（`paneSwap.ts`「右边那一格的宽度走 CSS 变量」）。
            [PANE_RIGHT_WIDTH_VAR]: `${rightWidth}px`,
            /*
              ~~`--collab-dock-space`（底栏多高，各页滚动区垫底边）~~、~~`--collab-pane-dock-space`（底栏压在协作栏上时协作栏垫底边）~~：
              底栏不浮了（作者 11-14 · A），没有谁再被它压着。
            */
          } as CSSProperties
        }
      >
        {children}
        {/*
          ~~底栏：这一层里绝对定位的一条（`absolute bottom-0 LAYER.dock`），横着跟中间那一格、`max-w` 和正文同宽~~——输入框挪进
          协作栏最底下（作者 11-14 · A），下面 portal 里那一截。
        */}
        {shown && collapsed && (
          <CollabFab
            position={fab}
            rightInset={fabInset}
            onMove={setFab}
            onRestore={() => setCollapsed(false)}
          />
        )}
      </div>
      {createPortal(
        <>
          {/*
            协作栏最上面那一行（作者 11-14 批的左侧导航）：live 胶囊条从拆掉的顶栏挪到这里（`VariantA` 递进来的 `head`）。画在常驻节点里，
            同协作格、同输入框：换页不重挂。高同原来副标题那一行（`h-9`），底下一条细线。
          */}
          {head !== undefined && (
            <div data-collab-head="" className="flex h-9 shrink-0 border-b border-[#ece5db]">
              {head}
            </div>
          )}
          <ComposerSlotProvider
            slot={composerHost}
            floating
            // 三页里只有创作页有正文可滚，引用条点得回来（`composerSlot.tsx` 的 `revealsQuote`）。
            revealsQuote={surface === "write"}
            onCollapse={collapse}
          >
            {body}
          </ComposerSlotProvider>
          {/*
            协作栏最底下那一截：输入框的挂点（作者 11-14 · A：「挪到右栏最底下、排在对话下面，占自己那一截高度」）。排在协作格后面、
            同一个常驻节点里，所以对话那一片（`flex-1`）让出它的高度，滚到底最后一张卡落在它上面，谁也不压谁。
            `data-collab-dock` 照旧是「输入框那一截」的名字（浮窗按钮让开它、e2e 认它）。收着时 `hidden`（藏不是卸：输入框那个节点和
            框里的字都还在）。
          */}
          {/*
            ~~最高占协作格的 55%、超出的在这一截里自己滚、一直贴底~~（gate-1 红在这儿：`overflow-y-auto` 把框底下那一排弹出来的模式菜单、子菜单一起
            裁了）——窗口矮时让出地方改在框里头做：框上面那一块（停用告示、标签、引用条）最多 30vh（~~22vh~~，CONTROL 11-15）、在自己里面滚、露不出来的那一头渐隐（`CollabThread` 的 `Composer`），
            框和底下那一排不在滚的那一层里，菜单不被裁。
          */}
          {/*
            ~~`shrink-0`~~：窗口矮时这一截不肯让，协作格就被挤到 0（CONTROL 11-15 整门槛 @0171895，diff-landing 1440×360 点不到目录那一行）。改成可缩的
            flex 列：协作格留着最小高度（`CollabPane`），再挤就是这一截缩——一路传到框上面那一块（停用告示、标签、引用条，`min-h-0 shrink`、在自己里面滚、
            露不出来的那一头渐隐），框和底下那一排不缩（`shrink-0`）。收着时 `hidden`（类也换成 `hidden`，不让 `flex` 盖掉那个属性）。
          */}
          <div
            data-collab-dock=""
            hidden={collapsed || composerHidden}
            className={`${collapsed || composerHidden ? "hidden" : "flex"} min-h-0 shrink flex-col border-t border-[#e6ddd2] bg-[#f7f4ef] px-2 pb-2 pt-2`}
          >
            {/*
              输入框正上方那一条（第二期 2c，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面」，`ProposalBar`）：~~协作栏最上面那一行 live 胶囊条（`head`）~~。
              画在这一截里、框的上面，跟着框一起藏（收起、说明页）。
            */}
            {bar}
            <div ref={slotRef} data-collab-slot="composer" className="flex min-h-0 flex-col" />
          </div>
        </>,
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
    （~~`settings/CollabPanel.tsx`~~：开关 10-15 拿掉、那一格单 32 拿掉）；协作栏这一格从此只放协作那一块，不再多一条横边。
  */
  return <div ref={ref} data-collab-slot="pane" className="flex min-h-0 flex-1 flex-col" />;
}

/**
 * 收起之后那颗浮动按钮（作者 09-18：「变为一个小的 FAB button，icon 为铅笔周围有一些小星星……可以四处拖动，点击后在原位置还原
 * 之前的底边协作栏」）。
 *
 * - **拖法和浮窗那颗按钮是同一份**（`fabDrag.ts` 的 `useFabDrag`）：挪过 `DRAG_THRESHOLD` 才算拖、拖过的那一下补发的 `click`
 *   不算点（键盘按的永远算点）、拖动中和窗口缩放后都夹回可视区（`clampFab`）。
 * - **点一下恢复的是底部那一条**，不在按钮这里展开：按钮只是收起时的把手，底栏的位置由 `CollabDock` 那一层定。
 * - `position: fixed`，`LAYER.dock`：和底栏同一档；浮窗、弹层、确认框、设置框、拖动中跟手的那一样在它上面。
 * - `touch-action: none`：触控板 / 触屏上按住拖不被浏览器拿去滚页面。
 */
function CollabFab({
  position,
  rightInset,
  onMove,
  onRestore,
}: {
  position: FabPosition | null;
  /** 主内容区的右边离窗口右边多远（`defaultFab`）。 */
  rightInset: number;
  onMove: (next: FabPosition) => void;
  onRestore: () => void;
}) {
  const viewport = useViewportSize();
  const at =
    position === null
      ? defaultFab(viewport.width, viewport.height, rightInset)
      : clampFab(position, viewport.width, viewport.height);

  const drag = useFabDrag({ origin: () => at, onMove, onPress: onRestore });

  return (
    <button
      type="button"
      data-collab-fab=""
      aria-label="展开协作栏"
      title="展开协作栏（按住可以拖开）"
      {...drag}
      style={{ left: at.left, top: at.top, touchAction: "none" }}
      // 那一身皮和正文界面的浮窗按钮是同一份（`ACTION_FAB_CLASS`）；这里只加定位和「能拖」的光标。
      className={`fixed ${LAYER.dock} cursor-grab active:cursor-grabbing ${ACTION_FAB_CLASS}`}
    >
      <Glyph name="aiWrite" />
    </button>
  );
}
