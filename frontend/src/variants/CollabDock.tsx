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
import { SessionNavOverride, useSession, type Session } from "../session";
import type { ThreadPin } from "../agent/activeThread";
import { ThreadScope } from "../agent/threadScope";
import { collabTarget, floatingOf, type Tab, type TabsState } from "../tabs/tabModel";

const NO_SHOWN: ReadonlySet<string> = new Set();
import { AnsweringThreads, type AnsweringThread } from "../agent/answering";
import { useOptionalTabs } from "../tabs/TabsProvider";
import { ACTION_FAB_CLASS, Glyph } from "../ui";
import { BarJoinContext } from "./barJoin";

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
/**
 * ## 每个协作标签一份（不同对话同时回答，作者 11-16，单子 order-dual-run；推翻第二期 2a）
 *
 * ~~协作格只挂一份~~：一轮的回包断开就是停止（后端 `_ClosingStreamingResponse`，「停止」那颗钮靠的就是它），一轮要跑完，那一条的 runtime 得一直挂着。所以
 * **每个要挂着的协作标签一份**（`CollabInstance`）：看得见的（某一组当前、那一组没最小化）+ 正在回答的（那一份自己报 `noteRunning`）。每一份照旧是
 * 「一个常驻节点、换页不卸」那一套（`Host`：放对话那一格的 `paneHost`、放输入框的 `composerHost`），那个标签那一页的空位置（`CollabPaneSlot tabId`）领走
 * **它自己那个标签**的节点；没被领走的节点不挂在页面上，React 那棵树一个节点都不动，正在跑的那一轮照旧连着。两组当前都是协作标签时两边各领各的，都是完整的对话页。
 * 没挂标签页那一层（单挂几页的测试）只有一份（`SOLO`），同从前。
 *
 * **live 跟哪一份**：标签页那一层的 `liveCollab`（刚操作的那一组当前是协作就是它，不然另一组当前是协作就是它，都不是就没有）。只有 live 的那一份把自己那一条写回
 * 会话、把提议报给会话那一层 live、画输入框上面那一条（`InstanceSession`、`bar`）；别的几份照样能看、能说、能回答，不碰会话上 live 那一层。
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
  /** 输入框那一截先藏起来（`useHideCollabComposer`）。 */
  hideComposer: (hidden: boolean) => void;
  /** 收起成浮动按钮了就展开（别处替作者在框里备好了一句，`useExpandCollab`）。 */
  expand: () => void;
};

/**
 * 一份协作格：挂在哪个协作标签上（没挂标签页那一层是 `null`；关掉了标签、在后台接着答完的那一份是关掉的那个标签）、是不是 live 的那一份。
 * `key` 是这一份自己的钥匙（常驻节点、React 那一份都按它）：缺省就是它那个标签的 id；关掉标签在后台答的那一份被另一个标签接回去（从主页点开它）时，钥匙不变、标签换成新那个。
 */
/**
 * 一份协作格。`live`：live 跟的那一份（看得见的对话标签，`TabsApi.liveCollab`；只有它碰会话上「开着哪条」、提议、预览）。`front`：看得见的那个协作标签那一份（主页也算，`TabsApi.visibleCollab`）——
 * 开书时问后端上次开着哪条、每切一次写一次开着哪条，归它（作者 11-16「回到主页就收掉」以后主页不跟 live，这两件照旧要主页做，order-tabs2-fixups ②A）。
 */
export type CollabInstance = { readonly tabId: string | null; readonly key: string; readonly live: boolean; readonly front: boolean };

const SOLO = "solo";
const InstanceContext = createContext<CollabInstance>({ tabId: null, key: SOLO, live: true, front: true });

/** 这一格是哪一份协作格（`CollabTab` 认自己那个标签、认自己是不是 live 用）。外面没包 `CollabDock` 就是唯一那一份、live。 */
export function useCollabInstance(): CollabInstance {
  return useContext(InstanceContext);
}

/** 正在回答 / 全自动在跑的那几份（按那一份的钥匙，`CollabDock` 的 `running`）。 */
const RunningByKey = createContext<ReadonlyMap<string, CollabRunning>>(new Map());

/**
 * 这一条对话此刻在**另一份**协作格里回答（同一条对话开了两份，作者 11-20 定「能开两份，在答时另一边等着」，单子 order-1119-layout-text「D 第 4 条定了」）：
 * 别的钥匙那一份报着在答这一条。自己这一份在答不算；关掉了标签、在后台答的那一份被这个标签接回去（`bound`）以后它就是自己这一份，也不算——那时候这一份看到的就是正在吐的字。
 * 外面没包 `CollabDock` / 没挂标签页那一层：`false`。
 */
export function useAnsweredElsewhere(threadId: string | null): boolean {
  const running = useContext(RunningByKey);
  const { key, tabId } = useContext(InstanceContext);
  if (threadId === null || tabId === null) return false;
  for (const [other, run] of running) if (other !== key && run.threadId === threadId) return true;
  return false;
}

/** 一份协作格那两个常驻节点 + 交出去之前记下的滚动位置 + 被几个空位置领着。 */
type Host = { paneHost: HTMLElement; composerHost: HTMLElement; scroll: Map<string, number>; slots: number };

/** 一份协作格报上来的「正在回答 / 全自动在跑」：手上那一条、第一句、说过几轮（协作主页那一行要）。 */
export type CollabRunning = { readonly threadId: string | null; readonly firstMessage: string | null; readonly roundCount: number };

type Hosts = {
  /** 那一份的两个节点（没有就当场建：空位置和那一份谁先挂上都拿得到同一对）。按那一份的钥匙（`CollabInstance.key`）。 */
  hostFor: (key: string) => Host;
  noteSlot: (key: string, delta: 1 | -1) => void;
  /** 那个协作标签此刻挂的是哪一份（钥匙）：缺省就是它自己的 id，接回了在后台答的那一份就是那一份的。 */
  keyOfTab: (tabId: string) => string;
  /** live 那一份的钥匙（没挂标签页那一层是 `SOLO`；一个看得见的协作标签都没有是 `null`）。 */
  liveKey: string | null;
  /** 那一份正在回答 / 全自动在跑（看不见了、关掉了标签也得挂着，不然那一轮停了）；`null` 是停了。 */
  noteRunning: (key: string, running: CollabRunning | null) => void;
};

const HostsContext = createContext<Hosts | null>(null);
const DockContext = createContext<Dock | null>(null);

function useDock(): Dock {
  const dock = useContext(DockContext);
  if (dock === null) {
    throw new Error("协作格的位置只能摆在 CollabDock 里面（VariantA 那一层包着三个页面）");
  }
  return dock;
}

/**
 * 这一拍协作那一格不该让人往这条对话里发话：输入框那一截藏起来（藏不是卸：框里的字、runtime 都还在）。~~正在回答时切到别的对话标签那一页说明~~（第二期 2a，
 * 作者 11-16 推翻：不同对话同时回答）。外面没包 `CollabDock`（单挂协作格的测试）什么都不做。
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

/**
 * 「在协作栏里看这一条」。主界面上每一处 diff 点下去走的都是它（L7x）。
 *
 * 外面那一层（`useRevealLiveItem`）负责说「点中的是哪一条」——**那个 id 从 live 手上
 * 正画着的那一条来，不从 DOM 上猜**。在哪一份协作格里找：live 的那一份（主界面上画的就是它那一条的改动）。
 */
export function useRevealItem(): (itemId: string) => void {
  return useDock().revealItem;
}

/**
 * 协作栏收起成浮动按钮了就展开（「让 AI 收尾这一章」备好输入框那一下，`wrapUp.ts`：框藏着，作者看不见备好了什么）。外面没包 `CollabDock` 什么都不做。
 */
export function useExpandCollab(): () => void {
  return useContext(DockContext)?.expand ?? noop;
}

function noop(): void {}

/**
 * 这一份协作格把「正在回答 / 全自动在跑」报给外面那一层：看不见了、关掉了标签也接着挂着（作者 11-16 定（丙）），协作主页那一行照它写「正在回答」。外面没包 `CollabDock` 什么都不做。
 * `running` 为 `null` 是没在答。
 */
export function useNoteCollabRunning(running: CollabRunning | null) {
  const hosts = useContext(HostsContext);
  const { tabId, key } = useContext(InstanceContext);
  const note = hosts?.noteRunning;
  const threadId = running?.threadId ?? null;
  const firstMessage = running?.firstMessage ?? null;
  const roundCount = running?.roundCount ?? 0;
  const on = running !== null;
  // 挂在标签页那一层里才报（单挂协作格时 `tabId` 是 `null`）。不看是哪个标签：在后台答的那一份被另一个标签接回去，标签换了、这一份没换，不该先报一声「停了」。
  const tabbed = tabId !== null;
  useEffect(() => {
    if (note === undefined || !tabbed) return;
    note(key, on ? { threadId, firstMessage, roundCount } : null);
  }, [note, tabbed, key, on, threadId, firstMessage, roundCount]);
  useEffect(() => {
    if (note === undefined || !tabbed) return;
    return () => note(key, null);
  }, [note, tabbed, key]);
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
 * `CollabBody` 住在 `VariantAWrite.tsx`，而那边要 import 这里的 `CollabPaneSlot`。每一份协作格各画一份 `body`（文件头「每个协作标签一份」）。
 */
export function CollabDock({ body, head, bar, children }: { body: ReactNode; head?: ReactNode; bar?: ReactNode; children: ReactNode }) {
  const session = useSession();
  const appearance = useAppearance();
  const viewport = useViewportSize();
  /** 右边那一格此刻画多宽（存下的 `rightWidth` 按这一刻的窗口夹过，`appearance.ts` 的 `effectiveRightWidth`）。 */
  const rightWidth = effectiveRightWidth(appearance, viewport.width);
  const tabs = useOptionalTabs();
  /*
    ~~底栏、收起后那颗跟着中间那一格；中间那一格挤小糊上了才挪到右边那一格（`useCenterSqueezed`）~~——输入框在协作栏里了（作者 11-14 · A），
    协作栏在哪它就在哪，不再看中间糊没糊。
  */
  const hostsRef = useRef(new Map<string, Host>());
  const hostFor = useCallback((key: string): Host => {
    const held = hostsRef.current.get(key);
    if (held !== undefined) return held;
    const paneHost = document.createElement("div");
    // 和 `CollabPane` 最外一层同一套：侧栏里那个空位置是 flex 列，协作格要占满它。
    paneHost.className = "flex min-h-0 flex-1 flex-col";
    paneHost.dataset.collabHost = "pane";
    const composerHost = document.createElement("div");
    composerHost.dataset.collabHost = "composer";
    // 同下面那一截：可缩的 flex 列，矮窗口里输入框那一截缩的时候一路缩到框上面那一块（`Composer`）。
    composerHost.className = "flex min-h-0 flex-col";
    const made: Host = { paneHost, composerHost, scroll: new Map(), slots: 0 };
    hostsRef.current.set(key, made);
    return made;
  }, []);
  /** 页面上一共领着几个协作格的空位置：没有（空包的创作页、一个协作标签都没开）就不画浮动按钮。 */
  const [paneSlots, setPaneSlots] = useState(0);
  const noteSlot = useCallback(
    (key: string, delta: 1 | -1) => {
      hostFor(key).slots += delta;
      setPaneSlots((count) => count + delta);
    },
    [hostFor],
  );
  /**
   * 正在回答 / 全自动在跑的那几份（按那一份的钥匙）：看不见了也挂着；**关掉了标签也挂着、在后台接着答完**（作者 11-16 定（丙）：「标签关掉，这条对话在后台接着答完，
   * 答完的内容在协作主页那条对话里看得到」——一轮普通回答的停止后端认的就是回包断开，所以那一份不能卸，be 11-16 盘点同说），答完才卸。
   */
  const [running, setRunning] = useState<ReadonlyMap<string, CollabRunning>>(new Map());
  const noteRunning = useCallback((key: string, next: CollabRunning | null) => {
    setRunning((held) => {
      const was = held.get(key);
      if (next === null ? was === undefined : was !== undefined && was.threadId === next.threadId && was.firstMessage === next.firstMessage && was.roundCount === next.roundCount) {
        return held;
      }
      const map = new Map(held);
      if (next === null) map.delete(key);
      else map.set(key, next);
      return map;
    });
  }, []);
  /** 协作标签 → 它接回的那一份的钥匙（缺省就是标签自己的 id，不记）。 */
  const [bindings, setBindings] = useState<ReadonlyMap<string, string>>(new Map());
  /** 每一份上一次挂在哪个标签上：关掉了标签、在后台答的那一份照旧认那个标签（它那几下改标签的都落空，`collabFor` 认不到那个标签）。 */
  const lastTab = useRef(new Map<string, string>());
  const tabsState = tabs?.state ?? null;
  const liveTabId = tabs === null ? null : (tabs.liveCollab?.tab.id ?? null);
  const frontTabId = tabs === null ? null : (tabs.visibleCollab?.tab.id ?? null);
  /*
    每个开着的协作标签挂哪一份：记着的那一份，没记就是它自己那一份（钥匙 = 标签 id）；**指着一条正在后台答的对话（那一份的标签已经关了）就接回那一份**——从主页点开它、
    别处打开它，看到的是正在吐的字（不是库里还没有这一轮的那一份）。那个标签自己手上正在答别的就不接。
  */
  const openTabs = tabsState === null ? [] : collabTabsOf(tabsState);
  const bound = new Map<string, string>();
  for (const tab of openTabs) bound.set(tab.id, bindings.get(tab.id) ?? tab.id);
  const taken = new Set(bound.values());
  for (const tab of openTabs) {
    if (bindings.has(tab.id) || running.has(tab.id)) continue;
    const at = collabTarget(tab);
    if (at?.kind !== "thread") continue;
    const orphan = [...running].find(([key, run]) => run.threadId === at.threadId && !taken.has(key));
    if (orphan === undefined) continue;
    bound.set(tab.id, orphan[0]);
    taken.add(orphan[0]);
  }
  for (const [tabId, key] of bound) lastTab.current.set(key, tabId);
  /** 在后台接着答的那几份：在答、没有开着的标签挂着它。 */
  const orphans = [...running.keys()].filter((key) => !taken.has(key));
  const keyOfTabRef = useRef(bound);
  keyOfTabRef.current = bound;
  const keyOfTab = useCallback((tabId: string) => keyOfTabRef.current.get(tabId) ?? tabId, []);
  /** live 那一份的钥匙。 */
  const liveKey = tabs === null ? SOLO : liveTabId === null ? null : (bound.get(liveTabId) ?? liveTabId);
  /**
   * 要挂着的那几份：看得见的协作标签 + 正在回答的（还开着的）+ 关掉了标签、在后台接着答的。按那一份的钥匙，次序变了、换了标签不重挂。
   */
  const instances: CollabInstance[] =
    tabsState === null
      ? [{ tabId: null, key: SOLO, live: true, front: true }]
      : [
          ...openTabs
            .filter((tab) => visibleCollab(tabsState, tab.id, tabs?.floatShown ?? NO_SHOWN) || running.has(bound.get(tab.id) ?? tab.id))
            .map((tab) => ({ tabId: tab.id, key: bound.get(tab.id) ?? tab.id, live: tab.id === liveTabId, front: tab.id === frontTabId })),
          ...orphans.map((key) => ({ tabId: lastTab.current.get(key) ?? key, key, live: false, front: false })),
        ];
  // 接回的那一份记下来（那一轮答完、不在「在答」里了，这个标签照旧挂它，不换回自己那一份、不重挂）；关掉的标签不记了。
  const boundKey = [...bound].map(([tabId, key]) => `${tabId}:${key}`).join("|");
  useLayoutEffect(() => {
    setBindings((held) => {
      const next = new Map<string, string>();
      for (const [tabId, key] of keyOfTabRef.current) if (key !== tabId) next.set(tabId, key);
      const same = next.size === held.size && [...next].every(([tabId, key]) => held.get(tabId) === key);
      return same ? held : next;
    });
  }, [boundKey]);
  // 不再有人挂的那几份：那一对节点扔掉（关掉的标签、在后台答完的）。
  const orphanKey = orphans.join("|");
  useEffect(() => {
    if (tabsState === null) return;
    const keep = new Set([...keyOfTabRef.current.values(), ...orphanKey.split("|").filter((key) => key !== "")]);
    for (const key of [...hostsRef.current.keys()]) if (key !== SOLO && !keep.has(key)) hostsRef.current.delete(key);
    for (const key of [...lastTab.current.keys()]) if (!keep.has(key)) lastTab.current.delete(key);
  }, [tabsState, orphanKey]);
  /** 此刻正在回答的那几条对话（协作主页那一行写「正在回答」，`answering.ts`）。 */
  const answering = useMemo(() => {
    const map = new Map<string, AnsweringThread>();
    for (const run of running.values()) if (run.threadId !== null) map.set(run.threadId, { firstMessage: run.firstMessage, roundCount: run.roundCount });
    return map;
  }, [running]);
  /*
    **一个看得见的协作标签都没有：不跟任何一条**（单子 order-dual-run 第 2 条）。会话上的钉子清掉：正文上不画哪一条的预览和提议标记（会话那一层 live 按钉子换对话、
    收掉预览；页边提议卡、`LiveDeckHost` 读的也是它）。有一份是 live 的时候由那一份把自己那一条写回去（`InstanceSession`）。
  */
  const pinThread = session.pinThread;
  const noLive = tabs !== null && liveKey === null;
  useLayoutEffect(() => {
    if (noLive) pinThread(null);
  }, [noLive, pinThread]);

  /** 底栏收起着没有。**这次打开期间三页共用，不跨刷新**（CONTROL 2026-09-17）：状态就住在这一层，刷新就回到展开。几份协作格共用这一个。 */
  const [collapsed, setCollapsed] = useState(false);
  /** 浮动按钮拖到了哪（视口坐标）。`null` = 还没拖过，在协作栏右下角（~~主内容区右下角~~，作者 11-14 · A）。同样只活这一次打开。 */
  const [fab, setFab] = useState<FabPosition | null>(null);

  const shown = paneSlots > 0;
  const collapse = useCallback(() => setCollapsed(true), []);
  const expand = useCallback(() => setCollapsed(false), []);
  /*
    收起以后那颗按钮还没拖过时落在协作栏右下角：协作那一格的右边此刻在哪，量 live 那一份（第二期）。~~`appearance.panesSwapped ? rightWidth : 0`~~——标签页里那个开关挂载就清成
    false，协作在左组时按钮落在窗口右下角（页面那一组），不在协作栏下面（TABS-1-FIX2 搜出来的）。标签一动（换组、互换、最小化、关掉另一组）协作那一格可能挪了，
    跟着 `tabs.state` 重量。量不出来（没摆进页面、jsdom）照旧认那个开关。
  */
  const [paneRight, setPaneRight] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!shown || !collapsed || liveKey === null) return;
    const rect = hostFor(liveKey).paneHost.getBoundingClientRect();
    setPaneRight(rect.width > 0 ? rect.right : null);
  }, [shown, collapsed, liveKey, hostFor, tabsState, viewport.width, viewport.height, rightWidth]);
  const fabInset = paneRight === null ? (appearance.panesSwapped ? rightWidth : 0) : Math.max(0, viewport.width - paneRight);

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

  const liveKeyRef = useRef(liveKey);
  liveKeyRef.current = liveKey;
  // `boundKey`：哪个标签挂哪一份变了，空位置要换着领（`CollabPaneSlot` 照 `keyOfTab` 认）。
  const hosts = useMemo<Hosts>(
    () => ({ hostFor, noteSlot, keyOfTab, liveKey, noteRunning }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hostFor, noteSlot, keyOfTab, liveKey, noteRunning, boundKey],
  );
  /*
    外面那一层（主界面上点 diff、页边卡）拿到的那一份：在 live 那一份协作格里找卡（主界面上画的就是它那一条的改动）。一个都没有就只展开。
  */
  const outerDock = useMemo<Dock>(
    () => ({
      get paneHost() {
        return hostFor(liveKeyRef.current ?? SOLO).paneHost;
      },
      revealItem: (itemId: string) => {
        setCollapsed(false);
        const key = liveKeyRef.current;
        if (key !== null) locateIn(hostFor(key).paneHost, itemId);
      },
      hideComposer: () => {},
      expand: () => setCollapsed(false),
    }),
    [hostFor],
  );
  return (
    <HostsContext.Provider value={hosts}>
      <RunningByKey.Provider value={running}>
      <AnsweringThreads.Provider value={answering}>
      <DockContext.Provider value={outerDock}>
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
            协作栏最底下（作者 11-14 · A），下面每一份 portal 里那一截。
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
        {instances.map((instance) => (
          <InstanceHost
            key={instance.key}
            instance={instance}
            body={body}
            head={head}
            bar={bar}
            collapsed={collapsed}
            onCollapse={collapse}
            onExpand={expand}
            revealsQuote={surface === "write"}
          />
        ))}
      </DockContext.Provider>
      </AnsweringThreads.Provider>
      </RunningByKey.Provider>
    </HostsContext.Provider>
  );
}

/** 全部协作标签（左组先、各组照标签次序，浮窗里的整页协作标签排在最后——第三期）。 */
function collabTabsOf(state: TabsState): Tab[] {
  return [...state.left.tabs, ...state.right.tabs, ...floatingOf(state)].filter((tab) => tab.kind === "collab");
}

/** `id` 那个协作标签此刻看得见：是某一组的当前标签、那一组没最小化；或者在浮窗里、是一个没最小化的浮窗当前那一页（`shown`，第三期）。 */
function visibleCollab(state: TabsState, id: string, shown: ReadonlySet<string>): boolean {
  return (["left", "right"] as const).some((side) => !state[side].minimized && state[side].active === id) || shown.has(id);
}

/**
 * 定位到侧栏那张卡。**走 `revealProposedItem`，不另写第二份**：找卡 + 滚过去 + 闪一下
 * 协作栏内部早就有这一套，卡上的锚点是 `data-proposed-item-id`。
 *
 * 下一帧再定位一次：刚展开那一下版面还在变（底栏占的高度、侧栏的滚动位置），
 * 这一帧算出来的位置下一帧就不对了。**不用定时器估**。
 */
function locateIn(paneHost: HTMLElement, itemId: string) {
  revealProposedItem(paneHost, itemId);
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => revealProposedItem(paneHost, itemId));
}

/** 一份协作格：两个常驻节点里画 `body`（`CollabBody`）和输入框那一截；会话换成这一份自己那一条（`InstanceSession`）。 */
function InstanceHost({
  instance,
  body,
  head,
  bar,
  collapsed,
  onCollapse,
  onExpand,
  revealsQuote,
}: {
  instance: CollabInstance;
  body: ReactNode;
  head?: ReactNode;
  bar?: ReactNode;
  collapsed: boolean;
  onCollapse: () => void;
  onExpand: () => void;
  revealsQuote: boolean;
}) {
  const session = useSession();
  const hosts = useContext(HostsContext);
  if (hosts === null) throw new Error("InstanceHost 只在 CollabDock 里画");
  const host = hosts.hostFor(instance.key);
  /** 输入框那一截这一拍藏着（`useHideCollabComposer`）：同收起那一样藏、不卸，只是不出浮动按钮。 */
  const [composerHidden, setComposerHidden] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  /** 输入框上面那一条画着没有（`ProposalBar` 报上来，`barJoin.ts`）：画着时输入框白框上边接上它（③D）。 */
  const [barShown, setBarShown] = useState(false);

  /*
    输入框那个常驻节点挂进协作栏最底下那一截（`data-collab-slot="composer"`），只挂一次：那一截和协作格画在同一个常驻节点里，跟着它
    一起被各页领走，自己从不换爹——`createPortal` 的容器一换 React 会把框整棵重挂，框里的字、正在跑的那一轮照丢（文件头那一节）。
  */
  const composerHost = host.composerHost;
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (slot === null) return;
    slot.appendChild(composerHost);
    return () => {
      if (composerHost.parentNode === slot) slot.removeChild(composerHost);
    };
  }, [composerHost]);

  /*
    **协作历史跟着 live 光标走**（作者 2026-10-11：「livemode胶囊上点击采纳，跳转到下一条的时候，下方协作历史也应该移动到下一条所在的位置」，
    切版本同理）。哪几路要跟、哪几路不跟由会话那一层定（`session.liveFollow`），这里只照着找卡、滚过去、闪一下——**同一条
    `revealProposedItem`**（`locateIn`），不另写滚动；卡已经在视野里它自己不写 `scrollTop`，照样闪一下，作者眼睛找得到落点。只 live 那一份跟（光标在它那一条上）。

    **不展开底下的输入框**（`revealItem` 那一步 `onExpand`，主界面点 diff 那一路要的）：卡在侧栏的协作历史里，不在底栏里，
    作者收起输入框是他自己的选择，胶囊上点一下 ✓ 不该把它弹回来。
  */
  const paneHost = host.paneHost;
  const liveFollow = session.liveFollow;
  useEffect(() => {
    if (liveFollow === null || !instance.live) return;
    locateIn(paneHost, liveFollow.itemId);
  }, [liveFollow, paneHost, instance.live]);

  const dock = useMemo<Dock>(
    () => ({
      paneHost,
      revealItem: (itemId: string) => {
        onExpand();
        locateIn(paneHost, itemId);
      },
      hideComposer: setComposerHidden,
      expand: onExpand,
    }),
    [paneHost, onExpand],
  );
  return (
    <InstanceContext.Provider value={instance}>
      <DockContext.Provider value={dock}>
        <InstanceSession instance={instance}>
          {createPortal(
            <>
              {/*
                协作栏最上面那一行（作者 11-14 批的左侧导航）：live 胶囊条从拆掉的顶栏挪到这里（`VariantA` 递进来的 `head`）。画在常驻节点里，
                同协作格、同输入框：换页不重挂。高同原来副标题那一行（`h-9`），底下一条细线。只 live 那一份画。
              */}
              {head !== undefined && instance.live && (
                <div data-collab-head="" className="flex h-9 shrink-0 border-b border-(color:--c-ece5db)">
                  {head}
                </div>
              )}
              <ComposerSlotProvider slot={composerHost} floating revealsQuote={revealsQuote} onCollapse={onCollapse}>
                {body}
              </ComposerSlotProvider>
              {/*
                协作栏最底下那一截：输入框的挂点（作者 11-14 · A：「挪到右栏最底下、排在对话下面，占自己那一截高度」）。排在协作格后面、
                同一个常驻节点里，所以对话那一片（`flex-1`）让出它的高度，滚到底最后一张卡落在它上面，谁也不压谁。
                `data-collab-dock` 照旧是「输入框那一截」的名字（浮窗按钮让开它、e2e 认它）。收着时 `hidden`（藏不是卸：输入框那个节点和
                框里的字都还在）。~~`shrink-0`~~：可缩的 flex 列（CONTROL 11-15 整门槛 @0171895），框上面那一块先缩，框和底下那一排不缩。
              */}
              <div
                data-collab-dock=""
                // 那一条画着时标上（③D）：输入框白框认这一格把上边接上去（`group/dock`，`CollabThread` 的 `Composer`）。
                data-bar-joined={instance.live && barShown ? "" : undefined}
                hidden={collapsed || composerHidden}
                className={`group/dock ${collapsed || composerHidden ? "hidden" : "flex"} min-h-0 shrink flex-col border-t border-(color:--c-e6ddd2) bg-(color:--c-f7f4ef) px-2 pb-2 pt-2`}
              >
                {/*
                  输入框正上方那一条（第二期 2c，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面」，`ProposalBar`）：~~协作栏最上面那一行 live 胶囊条（`head`）~~。
                  画在这一截里、框的上面，跟着框一起藏。**只 live 那一份画**（单子 order-dual-run 第 2 条：输入框上面那一条的数跟着 live 那一条），别的几份没有这一条。
                */}
                <BarJoinContext.Provider value={setBarShown}>{instance.live && bar}</BarJoinContext.Provider>
                <div ref={slotRef} data-collab-slot="composer" className="flex min-h-0 flex-col" />
              </div>
            </>,
            paneHost,
          )}
        </InstanceSession>
      </DockContext.Provider>
    </InstanceContext.Provider>
  );
}

/**
 * 侧栏里放对话的空位置。挂上时领走那一份协作格的常驻节点，卸下时交还。`tabId`：领哪个协作标签那一份（标签页里那个协作标签那一页，`CollabTabPage`）；
 * 不给（没挂标签页那一层的几页）领 live 那一份。
 *
 * 用 `useLayoutEffect`：换页那一次提交里，旧那一页的清理（交还）一定跑在新那一页领走之前，而且都在浏览器画之前——
 * 作者看不见协作格空着的那一帧。
 */
export function CollabPaneSlot({ tabId }: { tabId?: string } = {}) {
  const hosts = useContext(HostsContext);
  if (hosts === null) throw new Error("协作格的位置只能摆在 CollabDock 里面（VariantA 那一层包着三个页面）");
  // 那个标签此刻挂的是哪一份（接回了在后台答的那一份就是那一份的钥匙）；不给就领 live 那一份。
  const key = tabId === undefined ? hosts.liveKey : hosts.keyOfTab(tabId);
  const ref = useRef<HTMLDivElement>(null);
  const { hostFor, noteSlot } = hosts;
  useLayoutEffect(() => {
    const slot = ref.current;
    if (slot === null || key === null) return;
    const host = hostFor(key);
    const paneHost = host.paneHost;
    slot.appendChild(paneHost);
    restoreScroll(paneHost, host.scroll);
    noteSlot(key, 1);
    return () => {
      host.scroll = scrollOffsets(paneHost);
      if (paneHost.parentNode === slot) slot.removeChild(paneHost);
      noteSlot(key, -1);
    };
  }, [key, hostFor, noteSlot]);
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

/**
 * 不是 live 的那几份协作格不往会话上 live 那一层报的那几样（换成什么都不做）：提议到了 / 读到了 / 有了结论、一轮完了、卡片次序、轮号、落定中、忘掉几条、页边卡拟好的那一句。
 * **批阅入口照常登记**（~~`registerLiveDeck` 也换成什么都不做~~）：AI 替这条对话采纳（`noteAiDecision`、全自动 `decideForAuto`）从那张登记表里取入口，不登记就找不到、
 * 等满 30 秒回「没采纳」（be 11-16 盘点第 17 行）。登记表按提议 id 记，胶囊只取光标停着的那一条（live 那一条的），别的对话的登记碍不着它。
 */
const QUIET: Partial<Session> = {
  noteProposalArrived: () => {},
  reportProposalList: () => {},
  noteProposalLocated: () => {},
  noteProposalSettled: () => {},
  noteRoundEnd: () => {},
  noteCardOrder: () => {},
  noteRoundOrdinals: () => {},
  noteLiveSettling: () => {},
  forgetProposals: () => {},
  pendingAsk: null,
  clearPendingAsk: () => {},
};

/** 新对话那个标签那一枚还没建的对话 id 记在那个标签的页记忆里这一格（标签在它就在：这一份卸了又挂、挂了又卸都是同一枚）。 */
const DRAFT_KEY = "collab:draft";

/**
 * 一份协作格里的会话（不同对话同时回答，单子 order-dual-run）：**正在说哪一条是这一份自己的**——钉子（`threadPin`）、还没建的那一枚（`draftThread`）和改它们的
 * 那几下都换成这一份自己的（`CollabTab` 里那一套照旧读写 `session.threadPin` / `pinThread`……，不用改）。~~会话上那一份就是协作格那一份~~：几份同时挂着，各说各的。
 *
 * - **live 的那一份**把自己那一条写回会话（页边提议卡、`LiveDeckHost`、接续规则、正文上方那一句读的都是会话上那一份）：会话按钉子换对话、收掉上一条的预览
 *   （`session.tsx` 换对话那一段）；刚变成 live 时记一笔 `noteCollabActivity`，这一条的提议卡重读、把卡重新报给会话（不是 live 时没报）。
 * - **不是 live 的那几份**往会话上 live 那一层报的那几样换成什么都不做（`QUIET`）：照样显示、能说、能回答，提议照样进库、画在卡上。
 *
 * 没挂标签页那一层（`tabId` 为 `null`）原样往下递，同从前。
 */
function InstanceSession({ instance, children }: { instance: CollabInstance; children: ReactNode }) {
  if (instance.tabId === null) return <>{children}</>;
  return (
    <TabInstanceSession tabId={instance.tabId} live={instance.live}>
      {children}
    </TabInstanceSession>
  );
}

function TabInstanceSession({ tabId, live, children }: { tabId: string; live: boolean; children: ReactNode }) {
  const session = useSession();
  const tabs = useOptionalTabs();
  const memory = tabs === null ? null : tabs.memoryOf(tabId);
  const [pin, setPin] = useState<ThreadPin | null>(null);
  const [draft, setDraft] = useState<ThreadPin | null>(() => (memory?.values.get(DRAFT_KEY) as ThreadPin | undefined) ?? null);
  const remember = useCallback(
    (next: ThreadPin) => {
      memory?.values.set(DRAFT_KEY, next);
    },
    [memory],
  );
  const pinThread = useCallback((next: ThreadPin | null) => setPin(next), []);
  const pinThreadIfUnpinned = useCallback((next: ThreadPin) => setPin((held) => held ?? next), []);
  const setDraftThread = useCallback(
    (next: ThreadPin) => {
      remember(next);
      setDraft(next);
    },
    [remember],
  );
  const setDraftThreadIfAbsent = useCallback(
    (next: ThreadPin) =>
      setDraft((held) => {
        if (held !== null) return held;
        remember(next);
        return next;
      }),
    [remember],
  );

  /*
    live 那一份：自己那一条写回会话（会话上不一样才写）。在画出来之前写：会话换对话、收掉上一条的预览那一段也是 layout effect（`session.tsx`）。
    **只在这一份自己那一条换了、或刚变成 live 的那一下写**，~~会话上那一格一变就盖回去~~：产品里改会话钉子的只有协作格自己（这一份的那几下都换成了自己的）和
    「一个都看不见就清掉」（`CollabDock`），会话自己从不改它；从会话那几个口子进去的测试（`live-queue-recompute.test`）钉一条，live 那一层照那一条走，不被当场拽回来。
  */
  const realRef = useRef({ pin: session.threadPin?.threadId ?? null, draft: session.draftThread?.threadId ?? null });
  realRef.current = { pin: session.threadPin?.threadId ?? null, draft: session.draftThread?.threadId ?? null };
  const sessionPin = session.pinThread;
  const sessionDraft = session.setDraftThread;
  /** 上一次照着写的那一拍：live 没变时只写换了的那一格（新对话那一枚晚一拍铸出来，不连带把钉子也写一遍）。 */
  const synced = useRef<{ live: boolean; pin: ThreadPin | null; draft: ThreadPin | null } | null>(null);
  useLayoutEffect(() => {
    const was = synced.current;
    synced.current = { live, pin, draft };
    if (!live) return;
    const fresh = was === null || !was.live;
    const real = realRef.current;
    if ((fresh || was.draft !== draft) && draft !== null && real.draft !== draft.threadId) sessionDraft(draft);
    if ((fresh || was.pin !== pin) && real.pin !== (pin?.threadId ?? null)) sessionPin(pin);
  }, [live, pin, draft, sessionPin, sessionDraft]);
  // 刚变成 live：这一条的提议卡重读一遍、把卡重新报给会话（不是 live 时报的那几样是空的）。
  const noteCollabActivity = session.noteCollabActivity;
  const wasLive = useRef(live);
  useEffect(() => {
    if (live && !wasLive.current) noteCollabActivity();
    wasLive.current = live;
  }, [live, noteCollabActivity]);

  const patch = useMemo<Partial<Session>>(
    () => ({
      threadPin: pin,
      draftThread: draft,
      pinThread,
      pinThreadIfUnpinned,
      setDraftThread,
      setDraftThreadIfAbsent,
      ...(live ? {} : QUIET),
    }),
    [pin, draft, pinThread, pinThreadIfUnpinned, setDraftThread, setDraftThreadIfAbsent, live],
  );
  /*
    这一份手上那一条往下递（`ThreadScope`）：「全自动在跑」「有一轮还在回答」只看这一条——A 在答、在跑全自动时，B 这一份的卡、胶囊、方向块照常按得下去，
    B 换一条对话也不被 A 挡着（~~有一处在跑就全灰~~，`threadScope.ts`）。
  */
  return (
    <SessionNavOverride nav={null} patch={patch}>
      <ThreadScope.Provider value={(pin ?? draft)?.threadId ?? null}>{children}</ThreadScope.Provider>
    </SessionNavOverride>
  );
}
