import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getAppearance, setAppearance } from "../appearance";
import { getDeveloperMode, useDeveloperMode } from "../developerMode";
import { useHistoryRequest } from "../history/itemHistoryRequest";
import { allPages, dropMissingPages, getFloatLayout, revealPage, shownPages, updateFloatLayout, useFloatLayout } from "../floatLayout";
import { createPageMemory, type PageMemory } from "../pageMemory";
import { useSession, type NavPoint } from "../session";
import {
  activateTab,
  activeTab,
  closeOthers,
  closeRight,
  closeTab,
  collabBackHome,
  collabTarget,
  collabToDraft,
  draftBecameThread,
  enterThread,
  closeFloating,
  copiesOf,
  copiesOfKind,
  findFloating,
  floatInTab,
  floatingOf,
  floatOutTab,
  focusFloat,
  homeBecameThread,
  moveTabTo,
  placeInAt,
  unfocusFloat,
  labelThread,
  threadLabel,
  nextCollabPlace,
  openCollabHome,
  threadGone,
  threadPlace,
  defaultTabs,
  focusedTab,
  focusSide,
  findTab,
  locateTab,
  minimizeGroup,
  openNewPlace,
  openPlace,
  openSideFor,
  otherSide,
  parseTabs,
  placeKey,
  restoreGroup,
  retargetTab,
  samePlace,
  swapGroups,
  switchToTab,
  type GroupSide,
  type Tab,
  type TabKind,
  type TabPlace,
  type TabsState,
  TABS_STORAGE_PREFIX,
} from "./tabModel";
import { buildNarrativeOrder } from "../model";
import type { Work } from "../types";
import { navForPlace, navOnSwitch, placeExists, placeOfNav } from "./tabPlaces";
import { threadTitleNow, useThreadTitlesVersion } from "../agent/threadTitles";
import type { OpenCopy } from "./OpenCopiesMenu";
import { collectWriteSpots, loadWriteSpots, saveWriteSpots, seedWriteSpot } from "./writeSpots";

/**
 * 标签页那一层（作者 11-15 批：「所有页面现在都存放管理在标签页容器中」，单子 order-tabs 第 1 节；模型在 `tabModel.ts`）。
 *
 * ## 和会话那一份导航怎么对上
 * 会话里「在哪一页、哪一章、哪一格选着谁」只有一份。它跟着**刚操作的那一组**的当前标签走：
 * - 切标签、换组：把那个标签存着的快照摆回会话（`session.applyNav`）。
 * - 会话里那一份变了（各处入口照旧改它：章树点一章、清单点一张卡、图标栏换页、↗、live 落点……）：
 *   - 「那一个东西」没变（同一章里挪光标、换节拍、拨此刻）→ 只更新当前标签的快照；
 *   - 变了、那一处没开着 → 新开一个标签（`openPlace`），原来那个标签留着它最后那一份快照。「要换页面的点击默认开新标签」因此不用一处处改入口。
 *   - 变了、那一处已经开着（多开以后可能不止一个，作者 11-19，单子 order-1119-layout-text D）→ 摆到最前、不挪（`openFront`：要开在的那一组当前就是它就是它，不然最近用过的
 *     那一份；折叠的栏展开、最小化的浮窗打开——作者 11-21，单子 order-copies-active「补 2」）。~~作者点出来的（`lastGesture.ts`）会话摆回刚才那一页、贴着点的那一处弹小列表
 *     （`OpenCopiesMenu`），挑了才切过去 / 新开~~（TABS4 D 第 2 条，作者 11-21 推翻：那张选择的列表只留在图标栏悬停）。~~照「只有一份」切过去 / 从另一组挪过来~~。
 *   - 当前标签还没落到哪一个东西上（空书上的正文、没选卡的设定卡页）、那一处没开着：就地换（`retargetTab`），不另开一个。
 * - 协作标签不带导航：刚操作的是协作时，会话照旧停在另一组那个标签上（协作的上下文跟着它）；这时候会话里那一份变了（图标栏、提议卡上的 ↗）照样开在
 *   刚操作的那一组。
 *
 * ## 另一组照样画
 * 另一组的当前页外面包一层 `SessionNavOverride`，导航换成那个标签的快照（`navOf`）。往另一组里点 / 打字：`pointerdown` / `focusin` 的捕获阶段先把
 * 它变成刚操作的（`focus`），点击本身照旧走会话那一套。
 *
 * ## 每个标签各记各的
 * 一个标签一份 `PageMemory`（`memoryOf`）+ 一份导航快照；页面照旧切走就卸（`pageMemory.tsx` 头上那条：常挂的页每打一个字都要扫），同时只挂两页。
 *
 * ## 重开恢复
 * 每本书一份（`navelstar.tabs.v1:<包名>`，存在这台电脑上）：两组标签、先后、各组当前、最小化、侧栏收没收、每个标签的导航快照。读回来时书里已经没有的
 * 章 / 卡对应的标签跳过（`parseTabs` + `placeExists`）。
 */
export type TabsApi = {
  state: TabsState;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (next: boolean) => void;
  open: (place: TabPlace, side?: GroupSide) => void;
  /**
   * 标签栏 [+]（作者 11-19，单子 order-1119-layout-text D 第 5 条）：在 `side` 那一组新开那一种页，开着也照开（多开）。正文开这一组正在看的那一章，没有就最近看过的那一章，
   * 再没有就第一章（CONTROL 定）；设定卡、参考资料开列表页（没选中哪一张）；协作开一个新的协作主页；故事线这几页、历史（全书）、设置、调试开那一页。
   */
  newTab: (kind: TabKind, side: GroupSide) => void;
  /**
   * 图标栏悬停那张列表里的「新建页面」（作者 11-20「移动上去就弹列表」，单子 order-rail-hover 第 4 条）：在正在操作的那一组（`openSideFor`，同一处没开着时开在哪）新开一个
   * 这一种页面，开着几个都照开；开哪一章 / 哪一页同 `newTab`（标签栏 [+]）——一个口径（CONTROL 定）。点图标栏按钮本身开着时不新开，见 `openOrSwitch`。
   */
  openNew: (kind: TabKind) => void;
  /**
   * 点图标栏按钮本身（鼠标、回车 / 空格；挪进「更多」里的那几行同）：这一种页面开着（左右栏、浮窗里任何一个，同悬停那张列表的行）→ 切到**最近用过的**那一份、摆到最前
   * （`recentCopyOf`：在某一栏后台就切成那一栏当前、那一栏成刚操作的，那一栏折叠着先展开；在浮窗里就把那扇浮窗摆到最上面，最小化了先打开）；一个都没开 → 同 `openNew`
   * 新开（作者 11-21「点击按钮的逻辑改成：如果之前已打开的页面中有，就切换到对应页面最前；否则再新建页面吧。」，单子 order-copies-active「补」）。
   * ~~开着几个都照开（`openNew`）~~：作者 11-20「点了直接在当前栏目新建标签页开新标签」那一版（RAILHOVER）。
   */
  openOrSwitch: (kind: TabKind) => void;
  /** 图标栏悬停那张列表点一行：切到那个开着的标签（组里的那一组切过去，浮窗里的那个浮窗摆到眼前），不挪。不在了就不动。 */
  switchTo: (id: string) => void;
  /** 那张列表里一行的 ×：关那个标签（浮窗里的连那个浮窗标签页一起拿掉）——同点出来那张小列表的 ×。 */
  closeCopy: (copy: OpenCopy) => void;
  activate: (side: GroupSide, id: string) => void;
  close: (side: GroupSide, id: string) => void;
  closeOthers: (side: GroupSide, id: string) => void;
  closeRight: (side: GroupSide, id: string) => void;
  minimize: (side: GroupSide) => void;
  restore: (side: GroupSide, id?: string) => void;
  swap: () => void;
  /** 点 / 打字落在这一组：变成刚操作的那一组。 */
  focus: (side: GroupSide) => void;
  /** 标签栏里拖一个标签、松手在 `toSide` 那一组第 `index` 个位置（第三期；`index` 不算它自己）。 */
  moveTab: (fromSide: GroupSide, id: string, toSide: GroupSide, index: number) => void;
  /** 一个整页标签拖到中间变成浮窗（浮窗那一边先建好装着它的那个标签页，再调这个）。 */
  floatOut: (side: GroupSide, id: string) => void;
  /** 浮窗里的整页标签拖回标签栏（浮窗那一边把那个标签页拿走）。 */
  floatIn: (id: string, side: GroupSide, index: number) => void;
  /**
   * 浮窗里一张卡拖回标签栏：换成 `place` 那一页的标签插在那里（开着就挪那个过来），落在这张卡上（`nav`：选中那条线 / 那个节点 / 那一节拍……，`floatTabs.ts` 的 `navOfCard`）。
   */
  dropPlace: (place: TabPlace, side: GroupSide, index: number, nav?: Partial<NavPoint>) => void;
  /** 浮窗里的整页标签关掉了（关了那个标签页 / 整个浮窗）。 */
  closeFloating: (id: string) => void;
  /** 点 / 打字落在浮窗里那一页（整页）：刚操作的换成它，会话跟它走。 */
  focusFloat: (id: string) => void;
  /** 那个浮窗整页看不见了（最小化、切到别的标签页）：刚操作的换回组。 */
  unfocusFloat: (id: string) => void;
  /**
   * 会话那一份此刻跟着哪个标签（那一页直接读会话，别的页套自己那一份快照）：刚操作的是浮窗里那一页就是它（协作不带导航，不算）；不然是列表栏跟的那一组的当前标签。
   */
  sessionTab: string | null;
  /** 浮窗里此刻看得见的整页标签（没最小化的浮窗当前那一页；浮窗那一边算）。协作那一层据此认浮窗里的协作标签看不看得见。 */
  floatShown: ReadonlySet<string>;
  /** 那个标签存着的导航快照；还没有就照它的地方摆一份。 */
  navOf: (tab: Tab) => NavPoint;
  memoryOf: (id: string) => PageMemory;
  /** 列表栏跟哪一组（单子第 4 节）：刚操作的那一组的当前标签；它是协作就换另一组；另一组最小化了 / 没有页就空着。 */
  listOwner: GroupSide | null;
  /** 这个标签挂上时要不要把焦点接过来（只读，见 `inTabs.ts` 的 `TabFocusHandoffContext`）。 */
  focusHandoff: (id: string) => boolean;
  /**
   * live 跟哪一个协作标签（`liveCollabOf`）：看得见的对话标签，刚操作的那一组优先；协作主页不算（作者 11-16「回到主页就收掉」）；一个都没有是 `null`（不跟任何一条）。
   * ~~协作那一格此刻挂在哪个协作标签上（协作那一格只挂一份）~~——不同对话同时回答（作者 11-16）起每个协作标签一份协作格，这一格只说 live 跟谁。
   */
  liveCollab: { side: GroupSide | null; tab: Tab } | null;
  /** 看得见的那个协作标签（主页也算，`visibleCollabOf`）：开书时问后端上次开着哪条、每切一次写一次开着哪条，归这个标签那一份协作格（`CollabInstance.front`）。 */
  visibleCollab: { side: GroupSide | null; tab: Tab } | null;
  /** 这一回的标签是从这台电脑上的记录读回来的（`false` = 没记过，照新书摆的）。协作那一格据此决定开页时要不要问后端上次开着哪条。 */
  fromRecord: boolean;
  /** 协作那几下（第二期）。除了 `openHome` / `openNew`，都作用在 `liveCollab` 那个标签上（外面那几处——图标栏、页边卡——按的是看得见 / 聚焦的那一条）。 */
  collab: CollabApi;
  /**
   * 同 `collab`，作用在 `tabId` 那个协作标签上（不同对话同时回答，作者 11-16，单子 order-dual-run）：每个协作标签一份协作格（`CollabDock`），那一份里点的
   * 「‹ 列表」、目录里一行、「＋ 新对话」、发出第一句……改的是它自己那个标签，不管它是不是 live 的那一个。~~协作那一格只挂在 `liveCollab` 上~~。
   * 新开的标签开在它那一组。那个标签没了（刚关掉）就什么都不做。
   */
  collabFor: (tabId: string) => CollabApi;
};

export type CollabApi = {
  /** ~~图标栏「协作」~~：刚操作的那一组里有主页就切过去，没有就新开一个。图标栏「协作」作者 11-20 起点了新开一个、11-21 起开着就切到最近用过的那一个协作标签（`TabsApi.openOrSwitch`，单子 order-copies-active「补」），现在没有入口调它。 */
  openHome: () => void;
  /** 新开一个协作主页 / 一条新对话（空状态「协作」、「＋ 新对话」）；不给 `side` 开在挂着协作的那一组（没有就是刚操作的那一组）。 */
  openNew: (what: "home" | "draft", side?: GroupSide) => void;
  /** 主页里点一条：这个标签变成那条对话；那条在别处开着就挪过来、切过去，这个主页不动。 */
  enterThread: (threadId: string, label?: string) => void;
  /** 「‹ 列表」：这个标签变回主页。 */
  backHome: () => void;
  /** 这个标签变成一条还没建的新对话（只给开页那一下用：没有标签记录、后端记着上次开着的是新对话）。 */
  toDraft: () => void;
  /** 开一条对话在一个新标签里、切过去（这一个标签不动）：正在回答时目录里点了别的一行。 */
  openThread: (threadId: string, label?: string) => void;
  /**
   * 在主页上发了一句、开了一条新对话：这个主页标签就地变成那一条、左边原位补一个新主页（屏幕上同「开在新标签里、切过去，主页不动」；~~`openThread`~~——正在答的那一份
   * 协作格跟着标签走，`tabModel` 的 `homeBecameThread`）。
   */
  homeBecame: (threadId: string, label?: string) => void;
  /** 新对话那个标签里第一句发出去、那条对话建起来了：这个标签改指那一条。 */
  draftBecame: (threadId: string, label?: string) => void;
  /** 记下一条对话标签上写的那句（第一轮问的）。 */
  label: (threadId: string, label: string) => void;
  /** 一条对话删掉了：指着它的标签变回主页。 */
  gone: (threadId: string) => void;
  /** 切到一条对话的标签（页边卡拟好的那一句、协作对话管理里「在侧栏打开」；~~说明页「切到正在回答的那一条」~~ 那一页 11-16 删了）：开着就切过去（另一组的挪过来），没开就在挂着协作的那一组新开一个。 */
  focusThread: (threadId: string, label?: string) => void;
};

const TabsContext = createContext<TabsApi | null>(null);

/**
 * 两组在 DOM 里谁先谁后换没换过（作者 11-19 单子 A 第 6 条「互换两栏时……保留状态和显示位置」）：`false` 是左组那一份在前；点一次互换（`swap`）翻一次。
 * 互换是两组整组对换（`swapGroups`：`left` / `right` 两份对调），**DOM 次序不跟着换**——`TabsWorkbench` 的 `TabGroups` 照这一位认「前面那一格现在画哪一组」，
 * 摆位用 CSS `order`：同一个标签那一页一直挂在同一个节点里，不卸不挂，滚到哪、光标、选区、展开收起、没发出去的字都在。~~两组按 `left` / `right` 各画在固定的那一格~~：
 * 那样一换，两格里的标签都换了一个、整页按标签 id 重挂，滚动、光标靠页记忆补回来。不存盘：重开时本来就是新挂的，从哪一份起都一样。
 */
const GroupSlotsFlipped = createContext(false);

/** 两组在 DOM 里谁在前换没换过（`GroupSlotsFlipped`）。没挂标签页那一层时是 `false`。 */
export function useGroupSlotsFlipped(): boolean {
  return useContext(GroupSlotsFlipped);
}

export function useTabs(): TabsApi {
  const api = useContext(TabsContext);
  if (api === null) throw new Error("标签页那一层没挂（TabsProvider）");
  return api;
}

export function useOptionalTabs(): TabsApi | null {
  return useContext(TabsContext);
}

const STORAGE_PREFIX = TABS_STORAGE_PREFIX;
const SAVE_DELAY = 400;
/** 正文标签停在哪（`writeSpots.ts`）：滚动 / 挪光标停多久写一次本机。 */
const SPOT_DELAY = 800;
/**
 * 只按一个东西记、换了标签不该接过去的那几格（`inheritMemory`）。`collab:draft`：那个协作标签那一枚还没建的新对话 id（`CollabDock` 的 `DRAFT_KEY`）——协作格开出来的
 * 新标签接这个标签的记忆（`collabFor` 的 `commitFrom`），这一格接过去，两个标签拿着同一枚：先发的那个建起来，后发的那一句进了别人那一条。
 */
// `write:reopened-caret`：重开书塞回来的光标那一格的记号（FINDWRITE 第 3 节，`writeSpots.ts`），跟着 `write:caret` 走。
const PER_ITEM_KEYS = new Set(["write:caret", "write:reopened-caret", "write:overview", "collab:draft"]);
/** 一个动作的那几格（章树上刚建的那一章、它的改名框）：接过去以后原来那个标签里清掉，不然切回去又冒出来（`inheritMemory`）。 */
const MOVED_KEYS = new Set(["write:renaming", "write:chapter-draft", "write:just-created"]);

/*
  存下来的只有标签本身（哪几个、指着什么、先后、各组当前、左右、哪一组最小化）和侧栏收没收——单子第 1 节「重新打开这本书」列的就是这几样。
  ~~每个标签那一份导航快照也存~~：快照里有选中的节拍（`beatId`）、本轮改用的时点这类只该活在这一回里的东西，重开时摆回去就是一开书就进了「正在调整节拍」
  （e2e history-take-back / inline-edit-proposal 刷新后点不动章树，F1 @940c88e）。重开时每个标签照它指着的那一处现摆（`navForPlace`），快照只在这一回里切标签用。
  `used`：最近用过的标签 id，最近的在前（点图标栏按钮开着时切到哪一份，`recentCopyOf`；作者 11-21，单子 order-copies-active「补」）。跟标签记录存在同一格里，刷新后还在；
  老记录没有这一格当空的（那时照列表先后挑）。只记 id、不记时刻；关掉的标签下一次记的时候顺手去掉，最多 `USED_LIMIT` 个。
*/
type Stored = { tabs: TabsState; sidebarCollapsed: boolean; used?: string[] };

const USED_LIMIT = 64;
/** 只换了刚操作的是哪一组（各组当前那个没换）时，那一个停多久才算用过（见 `usedRef`）：比按下到点击那一下长、比真看一眼短。 */
const FOCUS_DWELL = 600;

/**
 * 开着的这几份里**最近用过的**那一份（作者 11-21「如果之前已打开的页面中有，就切换到对应页面最前」，开着好几份切到最近用过的那一份——CONTROL 定，单子 order-copies-active
 * 「补」「补 2」）：`used`（最近用过的在前）里排得最前的那一个；都没记着（老记录、记录被挤出去了）就照先后头一个（先左组、再右组、再浮窗里的）。一个都没有是 `null`。
 */
function recentOf(copies: readonly OpenCopy[], used: readonly string[]): OpenCopy | null {
  if (copies.length === 0) return null;
  let best = copies[0];
  let bestAt = Number.POSITIVE_INFINITY;
  for (const copy of copies) {
    const at = used.indexOf(copy.tab.id);
    if (at !== -1 && at < bestAt) {
      best = copy;
      bestAt = at;
    }
  }
  return best;
}

/** 点图标栏按钮时切到这一种页面开着的哪一份（「补」）：开着的每一个（`copiesOfKind`：左右栏、浮窗里的，同悬停那张列表的行）里最近用过的那一份。 */
export function recentCopyOf(state: TabsState, kind: TabKind, used: readonly string[]): OpenCopy | null {
  return recentOf(copiesOfKind(state, kind), used);
}

/**
 * 侧栏这几处（章树点一章、清单点一张卡、↗、段落链接、此卡历史、空组「打开正文」、协作主页点一条……）要去的那一处开着时切到哪一份（「补 2」）：要开在的那一组（`side`）
 * 当前那个就是这一处 → 它（眼前就是它，同一组里另有一份也不换走）；不然这一处开着的每一个（`copiesOf`）里最近用过的那一份。没开是 `null`。
 */
export function frontCopyOf(state: TabsState, place: TabPlace, used: readonly string[], side?: GroupSide): OpenCopy | null {
  const copies = copiesOf(state, place);
  if (side !== undefined) {
    const here = copies.find((copy) => copy.side === side && copy.tab.id === state[side].active);
    if (here !== undefined) return here;
  }
  return recentOf(copies, used);
}

/** 刚操作的那个标签（`focusedTab`）记成最近用过的、排到最前；已经不在了的去掉。没变就交回原来那一份。 */
function noteUsed(used: readonly string[], state: TabsState): readonly string[] {
  const now = focusedTab(state)?.id ?? null;
  if (now === null || used[0] === now) return used;
  return [now, ...used.filter((id) => id !== now && locateTab(state, id) !== null)].slice(0, USED_LIMIT);
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function load(key: string, exists: (place: TabPlace) => boolean): Stored | null {
  try {
    const raw = storage()?.getItem(key);
    if (raw === null || raw === undefined) return null;
    const value = JSON.parse(raw) as Partial<Stored>;
    const tabs = parseTabs(value.tabs, exists);
    if (tabs === null) return null;
    const used = Array.isArray(value.used) ? value.used.filter((id): id is string => typeof id === "string" && locateTab(tabs, id) !== null).slice(0, USED_LIMIT) : [];
    return { tabs, sidebarCollapsed: value.sidebarCollapsed === true, used };
  } catch {
    return null;
  }
}

/**
 * 看得见的那个协作标签（主页、新对话、一条对话都算）：刚操作的那一组当前是协作就是它，不然另一组（没最小化）当前是协作就是它。`collab` 那几下（图标栏「协作」、
 * 新开协作标签开在哪一组）认它。
 */
export function visibleCollabOf(state: TabsState, shown: ReadonlySet<string> = NO_PAGES): { side: GroupSide | null; tab: Tab } | null {
  return pickCollab(state, shown, (tab) => tab.kind === "collab");
}

const NO_PAGES: ReadonlySet<string> = new Set();

/**
 * 协作标签挑哪一个（`visibleCollabOf` / `liveCollabOf` 共用，第三期起把浮窗算进去，`side` 是 `null` = 在浮窗里）：刚操作的是浮窗里那一页、它合用 → 它；不然刚操作的那一组、
 * 另一组（没最小化）的当前标签；都不合用 → 看得见的浮窗里的（`shown`：没最小化的浮窗当前那一页，浮窗那一边算）头一个。
 */
function pickCollab(state: TabsState, shown: ReadonlySet<string>, fits: (tab: Tab) => boolean): { side: GroupSide | null; tab: Tab } | null {
  const floated = state.floatFocus === undefined || state.floatFocus === null ? null : findFloating(state, state.floatFocus);
  if (floated !== null && shown.has(floated.id) && fits(floated)) return { side: null, tab: floated };
  for (const side of [state.focus, otherSide(state.focus)]) {
    const tab = activeTab(state[side]);
    if (!state[side].minimized && tab !== null && fits(tab)) return { side, tab };
  }
  const visible = floatingOf(state).find((tab) => shown.has(tab.id) && fits(tab));
  return visible === undefined ? null : { side: null, tab: visible };
}

/**
 * live 跟哪一个协作标签（`TabsApi.liveCollab`）：看得见的**对话**标签（一条对话、还没建起来的新对话），刚操作的那一组优先。**协作主页不算**（作者 11-16，order-tabs2-fixups ②A：
 * 「回到主页就收掉」——主页不是哪一条对话，回到主页那一刻这个标签不跟任何一条：提议条、弹出栏、正文上的预览、页边提议卡都收掉，正在预览的退出）；所以一组是主页、
 * 另一组是对话时跟那条对话，不管聚焦在哪一组。~~看得见的协作标签（主页也算）~~：回到主页以后底下还挂着刚才那条对话的提议条、正文上还在预览（exp EXP-BATCH40 q2）。
 */
export function liveCollabOf(state: TabsState, shown: ReadonlySet<string> = NO_PAGES): { side: GroupSide | null; tab: Tab } | null {
  return pickCollab(state, shown, (tab) => {
    const target = collabTarget(tab);
    return target?.kind === "thread" || target?.kind === "draft";
  });
}

/** 会话跟着哪个标签（`TabsApi.sessionTab`）。 */
function sessionTabOf(state: TabsState, listOwner: GroupSide | null): string | null {
  const floated = state.floatFocus === undefined || state.floatFocus === null ? null : findFloating(state, state.floatFocus);
  if (floated !== null && floated.kind !== "collab") return floated.id;
  return listOwner === null ? null : state[listOwner].active;
}

/**
 * 标签栏 [+]「正文」开哪一章（单子 D 第 5 条，CONTROL 定）：这一组正在看的那一章（这一组当前是正文）；没有就最近看过的那一章（`recent`）；再没有就第一章（全书读的次序，
 * `buildNarrativeOrder`）；书里一章都没有是 `null`（空书上的正文）。书里已经没了的章不算。
 */
export function chapterForNewTab(work: Work, state: TabsState, side: GroupSide, recent: string | null): string | null {
  const has = (id: string | null): id is string => id !== null && work.chapters.some((chapter) => chapter.id === id);
  const here = activeTab(state[side]);
  if (here !== null && here.kind === "write" && has(here.target)) return here.target;
  if (has(recent)) return recent;
  let first: string | null = null;
  let best = Number.POSITIVE_INFINITY;
  for (const [id, at] of buildNarrativeOrder(work).chapterOrder) {
    if (at < best) {
      best = at;
      first = id;
    }
  }
  return first;
}

/** 列表栏跟哪一组：一组的当前标签是一页（不是协作、不是空的）才算。 */
function listOwnerOf(state: TabsState): GroupSide | null {
  const isPage = (side: GroupSide) => {
    const tab = activeTab(state[side]);
    return !state[side].minimized && tab !== null && tab.kind !== "collab";
  };
  if (isPage(state.focus)) return state.focus;
  const other = otherSide(state.focus);
  return isPage(other) ? other : null;
}

export function TabsProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const work = session.bookWork;
  const storageKey = `${STORAGE_PREFIX}${work.packageName}`;
  /*
    浮窗那一边（第三期）：哪些整页标签此刻看得见（没最小化的浮窗当前那一页）。协作跟谁、看得见的协作标签认它。只按「哪几个」比（拖浮窗每一帧布局都换一份，
    这一层跟着画一次，但交出去的那一份不变，底下不跟着画）。
  */
  const floatLayout = useFloatLayout(work.packageName);
  const shownKey = [...shownPages(floatLayout)].sort().join("|");
  const shown = useMemo<ReadonlySet<string>>(() => new Set(shownKey === "" ? [] : shownKey.split("|")), [shownKey]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [initial] = useState(() => {
    // 调试标签只在开发者模式开着时读回来（单子 order-debug-mode 第 1 节：关着就没有这一页）。
    const stored = load(storageKey, (place) => placeExists(work, place) && (place.kind !== "debug" || getDeveloperMode()));
    if (stored !== null) return { ...stored, fromRecord: true };
    // 没存过（第一次开、或标签页上线前就有的书）：作者 11-15「新打开一本书时，默认左栏是正文，右栏是协作主页」。左组摆开书那一刻会话停的地方：产品里
    // 会话开书永远停在正文第一章（`App.tsx` 不传 `initialSurface`，会话也不记「上次停在哪一种页面」），所以就是正文；只有测试用 `initialSurface` 从故事计划 /
    // 世界观开书时左组是那一页（e2e `tabs-default.spec.ts` 守产品那条路）。原来「协作栏换到中间」（`panesSwapped`）的那一份照它摆成两组对换，那个开关从此不用了。
    const first = placeOfNav(session, null);
    const fresh = defaultTabs(first.kind === "history" || first.kind === "settings" || first.kind === "debug" ? session.chapterId : first);
    return { tabs: getAppearance().panesSwapped ? swapGroups(fresh) : fresh, sidebarCollapsed: false, used: [] as string[], fromRecord: false };
  });
  const [state, setState] = useState<TabsState>(initial.tabs);
  const stateRef = useRef(state);
  /**
   * 最近用过的标签 id，最近的在前（见 `Stored` 头上；`openOrSwitch` 读）。开书那一刻刚操作的那一个先记上；之后标签状态每换一份（`commit` 和会话那一边直接换的几处都算），
   * 刚操作的那个换了就记一笔——「被切到 / 点进去」就是它成了刚操作的那一个。不另起一次画：只是个 ref，跟着下一次存盘写下去。
   * **只换了「刚操作的是哪一组 / 浮窗里哪一页」、各组当前那个都没换**（点进另一组、按下另一组的标签栏）：那一个要停够 `FOCUS_DWELL` 才记。按下另一组标签栏去点那一组别的
   * 标签时，按下那一刻那一组先成了刚操作的、它当前那个跟着成了「刚操作的」，紧跟着点击才切到点的那一个——不等这一下，按下时眼前那一个就被记成最近用过的、排到真用过的
   * 前面（e2e tabs-multi：右组刚开的第 3 章被左组后面那一份第 3 章挤到第二，章树点第 3 章切去了左组）。
   */
  const usedRef = useRef<readonly string[]>(noteUsed(initial.used ?? [], initial.tabs));
  const usedPrevRef = useRef(initial.tabs);
  const usedTimer = useRef<number | null>(null);
  useEffect(() => {
    const prev = usedPrevRef.current;
    usedPrevRef.current = state;
    if (usedTimer.current !== null) window.clearTimeout(usedTimer.current);
    usedTimer.current = null;
    const onlyFocusMoved =
      prev.left.active === state.left.active && prev.right.active === state.right.active && floatingOf(prev).length === floatingOf(state).length && focusedTab(prev)?.id !== focusedTab(state)?.id;
    if (!onlyFocusMoved) {
      usedRef.current = noteUsed(usedRef.current, state);
      return;
    }
    usedTimer.current = window.setTimeout(() => {
      usedTimer.current = null;
      usedRef.current = noteUsed(usedRef.current, stateRef.current);
    }, FOCUS_DWELL);
  }, [state]);
  useEffect(
    () => () => {
      if (usedTimer.current !== null) window.clearTimeout(usedTimer.current);
    },
    [],
  );
  /**
   * 开着的那一份摆到最前（「补」点图标栏按钮、「补 2」侧栏这几处共用这一处，不另写一套）：组里的切成那一组当前、那一组成刚操作的、折叠着的还原（`switchToTab` →
   * `activateTab`）；浮窗里的当场把那扇浮窗摆到最上面、最小化了先打开、切到装着它的那一页（`revealPage`）——不只靠「刚操作的换成它」那个 effect：它已经是刚操作的那一个时
   * （`floatFocus` 没变）那个 effect 不跑，最小化着的浮窗就摆不回来。交回切过去以后那一份（调用的那一处自己提交）。
   */
  const bringFront = useCallback((held: TabsState, copy: OpenCopy): TabsState => {
    if (copy.side === null) updateFloatLayout((layout) => revealPage(layout, copy.tab.id));
    return switchToTab(held, copy.tab.id);
  }, []);
  /**
   * 打开一处（「补 2」：侧栏、↗、此卡历史、空组「打开正文」这几处，作者 11-21「已经打开过的页面再点击的时候，应该直接切换到那个页面最前；否则新建页面」）：开着 → 摆到最前
   * （`frontCopyOf`：眼前就是它就是它，不然最近用过的那一份）；没开 → 新开在 `side` 那一组。~~作者点出来的先弹小列表（`OpenCopiesMenu`、`lastGesture.ts`）~~：
   * TABS4 D 第 2 条，作者 11-21 推翻——那张选择的列表只留在图标栏悬停。
   */
  const openFront = useCallback(
    (held: TabsState, place: TabPlace, side: GroupSide): TabsState => {
      const pick = frontCopyOf(held, place, usedRef.current, side);
      return pick === null ? openNewPlace(held, place, side) : bringFront(held, pick);
    },
    [bringFront],
  );
  const [slotsFlipped, setSlotsFlipped] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(initial.sidebarCollapsed);
  /** 每个标签那一份导航快照（只在这一回里；不存盘，见 `Stored` 头上）。 */
  const navRef = useRef(new Map<string, NavPoint>());
  const memoryRef = useRef(new Map<string, PageMemory>());
  /*
    重开书回到上次写的地方（单子 FINDWRITE 第 3 节，`writeSpots.ts`）：标签记录读回来的那几个正文标签，先把本机记下的滚动 / 光标塞进各自的页记忆，挂上时照切标签那一套
    摆回去。只在读回标签记录那一次塞（新书、没记录时没有可接的标签 id）。
  */
  const spotsRef = useRef<{ loaded: ReturnType<typeof loadWriteSpots>; last: string | null }>({ loaded: {}, last: null });
  useState(() => {
    if (!initial.fromRecord) return null;
    const loaded = loadWriteSpots(work.packageName);
    spotsRef.current = { loaded, last: JSON.stringify(loaded) };
    for (const tab of [...initial.tabs.left.tabs, ...initial.tabs.right.tabs, ...floatingOf(initial.tabs)]) {
      if (loaded[tab.id] === undefined) continue;
      const memory = createPageMemory();
      seedWriteSpot(tab, loaded[tab.id], memory);
      memoryRef.current.set(tab.id, memory);
    }
    return null;
  });
  /** 上一拍会话那一份导航认成的地方（`placeKey`）：变了才算「去了别处」。 */
  const lastPlaceRef = useRef<string | null>(null);
  /**
   * 刚把一个标签的快照摆回会话（`applyNav`）、会话还没画到那一处：等着的那个地方。从别的 effect 里摆（开书、历史请求）时，同一轮 effect 里下面那个
   * 「会话 → 标签」看到的还是摆之前那一份，不等的话会当成「去了别处」把刚开的标签又切回去。最多等几拍（摆不到就算了）。
   */
  const expectRef = useRef<{ key: string; left: number } | null>(null);
  /**
   * 焦点交给哪个标签（`focusHandoff`）：会话换到另一处、开 / 切到别的标签那一刻焦点在上一个标签的正文 / 输入框里，就记下要接的那个标签。下一次「会话 → 标签」
   * 那一拍（那个标签已经挂上、问过了）标上 `seen`，再下一拍清掉——之后切走切回来不再抢。
   */
  const focusHandoffRef = useRef<{ id: string; seen: boolean } | null>(null);
  const applyTab = useCallback((tab: Tab) => {
    const key = placeKey(tab);
    lastPlaceRef.current = key;
    expectRef.current = { key, left: 3 };
    sessionRef.current.applyNav(navOnSwitch(sessionRef.current.captureNav({ scroll: false }), navOfTabRef.current(tab), tab.kind), { tab: true });
  }, []);
  const saveTimer = useRef<number | null>(null);

  /*
    ~~点到已经开着的那一页（单子 D 第 2 条）：等作者在小列表里挑的那一笔（`copiesRequest`）；作者的那一下手在捕获阶段记（`watchGestures`），入口报一声（`noteOpenRequest`），
    这里认领（`askAbout`）~~——作者 11-21 推翻（单子 order-copies-active「补 2」）：点到已经开着的直接摆到最前（`openFront`），那张选择的列表只留在图标栏悬停；`lastGesture.ts`
    那一套只有这一个用处，一起拆了。
  */
  /** 最近看过的那一章（会话停在正文上时那一章；`newTab`）。 */
  const lastChapterRef = useRef<string | null>(null);

  // 「协作栏换到中间」那个开关退休：标签页布局里不再读它（`usePanesSwapped`），存着的 true 收掉，免得拖宽度时写到另一格（`rightWidthSwapped`）。
  useEffect(() => {
    if (getAppearance().panesSwapped) setAppearance({ panesSwapped: false });
  }, []);

  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;
  /** 现在就写这本书的标签记录（`scheduleSave` 等的那 400ms 到了，或者等不到了：关页面、刷新、这一层卸掉）。 */
  const saveNow = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    try {
      storage()?.setItem(
        storageKeyRef.current,
        JSON.stringify({ tabs: stateRef.current, sidebarCollapsed: sidebarRef.current, used: [...usedRef.current] } satisfies Stored),
      );
    } catch {
      // 存不进去（隐私模式、满了）：这一次不记，下回开书照新书摆。
    }
  }, []);
  const scheduleSave = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(saveNow, SAVE_DELAY);
  }, [saveNow]);
  const sidebarRef = useRef(sidebarCollapsed);
  sidebarRef.current = sidebarCollapsed;
  /*
    还有一笔没写就要走了：当场写掉。关页面、刷新（`pagehide` / `beforeunload`）——~~只靠那 400ms~~：切了标签马上刷新，重开时还是切之前那一个（e2e doc-typography
    「回到正文页 → 刷新」，门槛 @789478b）；这一层卸掉（回书架、换一本书）——~~把那一笔扔掉~~。
  */
  useEffect(() => {
    const flush = () => {
      if (saveTimer.current !== null) saveNow();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [saveNow]);

  /*
    正文标签停在哪（FINDWRITE 第 3 节，`writeSpots.ts`）：滚动、挪光标以后停 `SPOT_DELAY` 写一次（页记忆那一格每滚一下都在变，不每一下都写）；关页面、刷新、这一层卸掉当场写。
    只写本机浏览器，和上一次写的一样就不写。
  */
  const packageRef = useRef(work.packageName);
  packageRef.current = work.packageName;
  useEffect(() => {
    let timer: number | null = null;
    const saveSpots = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      const now = stateRef.current;
      const tabs = [...now.left.tabs, ...now.right.tabs, ...floatingOf(now)];
      const spots = collectWriteSpots(tabs, memoryRef.current, spotsRef.current.loaded);
      spotsRef.current.last = saveWriteSpots(packageRef.current, spots, spotsRef.current.last);
    };
    const later = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(saveSpots, SPOT_DELAY);
    };
    document.addEventListener("scroll", later, true);
    document.addEventListener("selectionchange", later);
    window.addEventListener("pagehide", saveSpots);
    window.addEventListener("beforeunload", saveSpots);
    return () => {
      document.removeEventListener("scroll", later, true);
      document.removeEventListener("selectionchange", later);
      window.removeEventListener("pagehide", saveSpots);
      window.removeEventListener("beforeunload", saveSpots);
      saveSpots();
    };
  }, []);

  const navOfTab = useCallback((tab: Tab): NavPoint => navRef.current.get(tab.id) ?? navForPlace(sessionRef.current.captureNav({ scroll: false }), tab), []);
  const navOfTabRef = useRef(navOfTab);
  /** 记一份快照（只在内存里，每打一个字都会记一次：一个小对象，不比、不存盘）。 */
  const keepNav = useCallback((id: string, point: NavPoint) => {
    navRef.current.set(id, point);
  }, []);

  /**
   * 换一份标签状态。刚操作的那一组的当前标签换了（切标签、换组、关掉了当前那个），把它的快照摆回会话。
   * 刚操作的是协作 / 空着那一组：会话跟着的是另一组当前那一页（`sessionTabOf`），**它换了**也摆一次——小列表挂在 `body` 上（单子 D 第 2 条），点里面的 × 不会把哪一组
   * 变成刚操作的；这时关掉另一组当前那一页，那一组落到的旁边那一页照着会话画，~~不动会话~~画的就是关掉的那一页。
   */
  const commit = useCallback(
    (next: TabsState, options?: { samePages?: boolean }) => {
      const prev = stateRef.current;
      if (next === prev) return;
      stateRef.current = next;
      setState(next);
      scheduleSave();
      const tab = focusedTab(next);
      if (tab === null || tab.kind === "collab") {
        const followed = sessionTabOf(next, listOwnerOf(next));
        const page = followed === null ? null : locateTab(next, followed);
        if (page !== null && page.kind !== "collab" && followed !== sessionTabOf(prev, listOwnerOf(prev))) applyTab(page);
        return;
      }
      const before = focusedTab(prev);
      if (before !== null && before.id === tab.id && prev.focus === next.focus) return;
      // 互换（`samePages`）：刚操作的还是同一个标签、那一页没卸没挂（`GroupSlotsFlipped`），会话本来就是它此刻那一份；再摆一遍快照会把它拉回上一次记下的那一处。
      if (options?.samePages === true && before !== null && before.id === tab.id) return;
      applyTab(tab);
    },
    [applyTab, scheduleSave],
  );
  const commitRef = useRef(commit);
  commitRef.current = commit;

  // 开书那一刻：存着的那一份里刚操作的那个标签不是会话此刻那一处，照它的快照摆回去。
  useLayoutEffect(() => {
    const held = stateRef.current;
    // 刚操作的那一组当前是协作（或空的）：会话跟另一组那个标签。
    const target = [focusedTab(held), activeTab(held[otherSide(held.focus)])].find((tab) => tab !== null && tab.kind !== "collab") ?? null;
    if (target === null) return;
    if (samePlace(target, placeOfNav(sessionRef.current, target))) lastPlaceRef.current = placeKey(target);
    else applyTab(target);
    // 只在开书那一刻。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /*
    开书那一刻两边对一次账（第三期）：标签页这一份和浮窗那一份是分开存的（各自一格 localStorage），上次关页面时一边写了、一边没写（标签页这边要等 400ms）就会对不上——
    浮窗里装着的整页标签这边没有：那个浮窗标签页拿掉；这边记着在浮窗里、浮窗那边没有装着它的：放回刚操作的那一组最后面（不丢）。之后两边一起改，不再对。
  */
  useEffect(() => {
    const held = stateRef.current;
    const pages = allPages(getFloatLayout());
    let next = held;
    for (const tab of floatingOf(held)) if (!pages.has(tab.id)) next = floatInTab(next, tab.id, next.focus, next[next.focus].tabs.length);
    if (next !== held) {
      next = { ...next, focus: held.focus, floatFocus: null };
      stateRef.current = next;
      setState(next);
      scheduleSave();
    }
    const keep = new Set(floatingOf(next).map((tab) => tab.id));
    updateFloatLayout((layout) => dropMissingPages(layout, keep));
    // 只在开书那一刻。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /*
    协作对话标签上记着的那一句跟上 AI 起的标题（作者 11-18，单子 order-ai-thread-title fe 第 2 条）：这一页那一份（`threadTitles.ts`）有了 / 换了标题，指着那条对话
    的标签记成标题——组里的、浮窗里的都是（`labelThread`）。标签栏上那一颗自己就读那一份、当场换；记在标签上是给刷新以后、⌄ 列表、收起来那一条、浮窗标签页那几处用的，
    那条对话的协作格这会儿不在（标签没切过去、关掉了标签在后台答完）也照样记上。写法同协作格那一头（`threadLabel`），不会你改我、我改你。
  */
  const titlesVersion = useThreadTitlesVersion();
  useEffect(() => {
    const held = stateRef.current;
    let next = held;
    for (const tab of [...held.left.tabs, ...held.right.tabs, ...floatingOf(held)]) {
      const at = collabTarget(tab);
      if (at?.kind !== "thread") continue;
      const known = threadTitleNow(at.threadId);
      const title = known === null || !known.known || known.title === null ? "" : threadLabel(known.title);
      if (title !== "" && tab.label !== title) next = labelThread(next, at.threadId, title);
    }
    if (next !== held) commit(next);
  }, [titlesVersion, state, commit]);

  /*
    刚操作的换成了浮窗里那一页（图标栏 / ↗ 要开的那一页就在浮窗里、点在那一页里）：把那个浮窗摆到眼前、切到那个标签页。之后那个浮窗最小化了、切到了别的标签页、关了：
    它不再是刚操作的，换回组（会话跟着摆回去）。读浮窗那一份现读（`getFloatLayout`）：上面那一下刚把它摆出来，这一拍画出来的还是摆之前那一份。
  */
  const floatFocus = state.floatFocus ?? null;
  useEffect(() => {
    if (floatFocus !== null) updateFloatLayout((layout) => revealPage(layout, floatFocus));
  }, [floatFocus]);
  useEffect(() => {
    if (floatFocus === null || shownPages(getFloatLayout()).has(floatFocus)) return;
    commitRef.current(unfocusFloat(stateRef.current, floatFocus));
  }, [floatFocus, shownKey]);

  // 别处要看历史（此卡历史、本章历史、还原回执……，`itemHistoryRequest.ts`）：开一个历史标签（单项按那一项、全书一份），换到历史页。
  const historyRequest = useHistoryRequest();
  const seenRequest = useRef<number | null>(null);
  /*
    `useLayoutEffect`（~~`useEffect`~~）：点「本章历史 / 此卡历史」那一下里就切好，同章树、清单那几处入口（它们直接调标签那一层，点击那一下里就画完）。~~小列表要在那一下里就画好~~
    （`useEffect` 里那一遍画排到下一个调度任务，机器忙时测试点完当场找不到，RAILCENTER 整门槛红过一次）——小列表作者 11-21 拆了，同一下里切好照样要紧。
    请求本身是点击里同步记的（`useSyncExternalStore` 那一遍是同步画），这里跟着在那一遍提交时就办。
  */
  useLayoutEffect(() => {
    if (historyRequest === null || seenRequest.current === historyRequest.at) return;
    seenRequest.current = historyRequest.at;
    const place: TabPlace = { kind: "history", target: historyRequest.mode === "item" ? `${historyRequest.kind}:${historyRequest.id}` : null };
    const held = stateRef.current;
    // 那一项的历史已经开着（此卡历史、本章历史……）：摆到最前（「补 2」，~~弹小列表~~）；没开新开。
    const next = openFront(held, place, openSideFor(held, place));
    const opened = focusedTab(next);
    stateRef.current = next;
    setState(next);
    scheduleSave();
    if (opened !== null) applyTab(opened);
  }, [historyRequest, applyTab, scheduleSave, openFront]);

  /*
    书里删掉的章 / 卡：开着的那个标签跟着关（`bookWork`：只认真的书，live 预览画出来的那一份不算）。**刚操作的那一组当前那个不关**：删的多半就是眼前这一张，
    那一页里还挂着「撤回删除」/ ⌘Z（`card-categories.test`「删一张带 2 条关系的卡 → ⌘Z」），关了那一页一卸就没了；会话删完换到下一张，下面那个
    「会话 → 标签」把这个标签改指过去（同一个标签、那一页不重挂）。
  */
  useEffect(() => {
    let next = stateRef.current;
    const keep = focusedTab(next)?.id ?? null;
    for (const side of ["left", "right"] as const) {
      for (const tab of next[side].tabs) if (tab.id !== keep && !placeExists(work, tab)) next = closeTab(next, side, tab.id);
    }
    // 浮窗里的整页标签同样（第三期）：那个浮窗标签页一起拿掉。
    const closedFloating = floatingOf(next).filter((tab) => tab.id !== keep && !placeExists(work, tab)).map((tab) => tab.id);
    for (const id of closedFloating) next = closeFloating(next, id);
    if (next !== stateRef.current) {
      dropGone(next);
      stateRef.current = next;
      setState(next);
      scheduleSave();
      if (closedFloating.length > 0) {
        const kept = new Set(floatingOf(next).map((tab) => tab.id));
        updateFloatLayout((layout) => dropMissingPages(layout, kept));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `dropGone` 只读 ref
  }, [work, scheduleSave]);

  /*
    会话那一份导航 → 标签（每一拍都对一次：只比几格字，快照是一个小对象）。
    在画出来之前对（`useLayoutEffect`，~~`useEffect`~~）：在一页里点去别处（清单点另一张卡、章树点另一章），会话先换、这里才开 / 切到那个标签。
    `useEffect` 里切，切标签那一笔是另起的一拍（React 把 effect 里的 setState 排到下一个任务），中间那一段**上一个标签那一页画着新那张卡**——标签栏还亮着
    上一个，那一页的样子（版本轴折着哪几组、滚到哪）也是上一个标签的；机器忙的时候这一段有几十毫秒（CONTROL 整门槛 @90be8ac 的 trace：点「青绫纸」以后
    29ms 里「沈砚」那个标签画着青绫纸、版本轴照沈砚那一份展开着，之后换成新开的「青绫纸」、折回去）。在这里切，同一下点击里就换好、只画一次。
  */
  useLayoutEffect(() => {
    const handoff = focusHandoffRef.current;
    if (handoff !== null) {
      if (handoff.seen) focusHandoffRef.current = null;
      else handoff.seen = true;
    }
    // 最近看过的那一章（标签栏 [+]「正文」那一组没在看哪一章时开它，`newTab`）：会话停在正文上就是那一章。
    if (session.page === "write" && session.chapterId !== null) lastChapterRef.current = session.chapterId;
    const now = stateRef.current;
    const current = focusedTab(now);
    const place = placeOfNav(session, current);
    const key = placeKey(place);
    const expected = expectRef.current;
    if (expected !== null) {
      // 刚摆回去的那一处会话还没画到：这一拍看到的是摆之前那一份，不算数。
      if (expected.key !== key && expected.left > 0) {
        expectRef.current = { key: expected.key, left: expected.left - 1 };
        return;
      }
      expectRef.current = null;
    }
    const before = lastPlaceRef.current;
    lastPlaceRef.current = key;
    if (current !== null && current.kind !== "collab" && samePlace(current, place)) {
      keepNav(current.id, session.captureNav({ scroll: false }));
      return;
    }
    if (before === null || key === before) return;
    // 当前那个标签指的东西书里没了（刚删掉，见上面那个 effect 为什么留着它）：会话换到同一种的别处就改指过去，换到别种就关掉它。
    const gone = current !== null && current.kind !== "collab" && current.target !== null && !placeExists(work, current);
    /*
      ~~那一处已经开着、是作者点出来的（单子 D 第 2 条）：会话摆回刚才那一页，贴着点的那一处弹小列表，挑了才切 / 新开~~——作者 11-21 推翻（单子 order-copies-active「补 2」）：
      开着就摆到最前（最后那一支 `openFront`：眼前就是它就是它，不然最近用过的那一份；折叠的栏展开、最小化的浮窗打开），没开照旧新开。
    */
    const open = copiesOf(now, place).length > 0;
    let next: TabsState;
    if (current !== null && current.kind === place.kind && gone) {
      /*
        眼前这一页指的东西没了、会话换到同一种的另一处：**这一页留着、改指过去**。这一页里刚做的那一下还挂着——拆出来的那一章里按「撤销」合回去，「已撤销拆分」那一句
        就在这一页上（e2e author-split-merge）；~~切到那一处原来那个标签、关掉这一个~~：那一个标签里的页还停在拆分之前，回执是旧的那一句。
        ~~那一处要是另有一个标签开着，关掉那一个~~（只有一份那时候）：多开以后（作者 11-19）别处开着的那一个是作者自己开的，不替作者关。
      */
      next = retargetTab(now, current.id, place);
      dropGone(next);
    } else if (current !== null && current.kind !== "collab" && current.kind === place.kind && findFloating(now, current.id) !== null && !open) {
      // 刚操作的是浮窗里那一页、在那一页里换到同一种的另一处（历史换一项、设定卡那一页里点另一张卡）：那个浮窗标签就地改过去（第三期，design-3「会话 → 标签」）；别处开着那一处
      // 就摆到最前（下一支），换到别种页照旧开在组里。
      next = retargetTab(now, current.id, place);
    } else if (current !== null && current.kind === place.kind && current.target === null && !open) next = retargetTab(now, current.id, place);
    else next = openFront(now, place, openSideFor(now, place));
    if (gone && current !== null && current.kind !== place.kind) {
      // 换到了别种页（删掉以后落到别处）：没了的那个标签关掉。
      const at = findTab(next, current.id);
      if (at !== null) next = closeTab(next, at.side, current.id);
      dropGone(next);
    }
    stateRef.current = next;
    setState(next);
    const landed = focusedTab(next);
    if (landed !== null && landed.kind !== "collab") keepNav(landed.id, session.captureNav({ scroll: false }));
    // 换到另一个标签那一刻焦点在上一页的正文 / 输入框里（这一页还挂着）：那个标签挂上时把焦点接过去。
    const typing = document.activeElement;
    if (
      landed !== null &&
      landed.id !== current?.id &&
      typing instanceof HTMLElement &&
      (typing.isContentEditable || typing.tagName === "TEXTAREA" || typing.tagName === "INPUT") &&
      typing.closest(`[data-tab-group="${now.focus}"]`) !== null
    )
      focusHandoffRef.current = { id: landed.id, seen: false };
    if (current !== null && landed !== null && landed.id !== current.id && landed.kind === current.kind) inheritMemory(current.id, landed.id);
    scheduleSave();
  });

  const setSidebarCollapsed = useCallback(
    (next: boolean) => {
      sidebarRef.current = next;
      setSidebarCollapsedState(next);
      scheduleSave();
    },
    [scheduleSave],
  );

  const memoryOf = useCallback((id: string) => {
    let memory = memoryRef.current.get(id);
    if (memory === undefined) {
      memory = createPageMemory();
      memoryRef.current.set(id, memory);
    }
    return memory;
  }, []);

  /**
   * 在一页里点去同一种页的另一个东西（章树点另一章、清单点另一张卡）开出来 / 切过去的那个标签，接上一个标签的记忆：列表栏那一截（卷折没折、节拍收没收、
   * 树滚到哪、刚建的那一章正改着名字——这一格是挪过去的，`MOVED_KEYS`）是同一棵树，换个标签不该从头来。只按一个东西记的那几格不接（`write:caret` 光标、`write:overview` 本章总览开着
   * 哪一章；正文滚到哪的键里本来就带着章 id，各是各的）。
   */
  const inheritMemory = useCallback(
    (fromId: string, toId: string) => {
      const from = memoryRef.current.get(fromId);
      if (from === undefined) return;
      // 只接给新开的那个（还没有记忆的）：~~已经开着的也接~~——切回一个开着的标签，它那一页是它自己的样子（版本轴折着哪几组、单编开没开……），拿别的
      // 标签那一份盖掉就是丢了它的样子（e2e locks-ui「卡 → 版本」：从 k3 点回 k1，k1 的版本轴被 k3 那一份折上了）。
      if (memoryRef.current.has(toId)) return;
      const to = memoryOf(toId);
      for (const [key, value] of from.values) if (!PER_ITEM_KEYS.has(key)) to.values.set(key, value);
      for (const key of MOVED_KEYS) from.values.delete(key);
      for (const [key, top] of from.scrolls) if (!to.scrolls.has(key) || !key.startsWith("write:manuscript:")) to.scrolls.set(key, top);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `memoryOf` 只读 ref
    [],
  );

  /** 关掉的标签：记忆、快照一起扔（单子「关掉就丢」）。 */
  const dropGone = useCallback((next: TabsState) => {
    const kept = new Set([...next.left.tabs, ...next.right.tabs, ...floatingOf(next)].map((tab) => tab.id));
    for (const id of [...memoryRef.current.keys()]) if (!kept.has(id)) memoryRef.current.delete(id);
    for (const id of [...navRef.current.keys()]) if (!kept.has(id)) navRef.current.delete(id);
  }, []);

  /*
    开发者模式关掉：开着的调试标签跟着关（单子 order-debug-mode 第 1 节「关掉就不显示，开着的调试标签跟着关掉」）。刚操作的那一组当前就是它的话，那一组换到旁边那个标签、会话
    跟着摆过去（`commit`）。存着的那一份里带着调试标签、开书时开发者模式没开：读回来那一下就跳过（`load` 的 `exists`），这里不用再管。
  */
  const developer = useDeveloperMode();
  useEffect(() => {
    if (developer) return;
    let next = stateRef.current;
    for (const side of ["left", "right"] as const) for (const tab of next[side].tabs) if (tab.kind === "debug") next = closeTab(next, side, tab.id);
    if (next === stateRef.current) return;
    dropGone(next);
    commit(next);
  }, [developer, commit, dropGone]);

  /**
   * 协作主页里点一条（「回到正在说的那一条」、对话管理「在侧栏打开」同）、那一条已经在别的标签开着：摆到最前（最近用过的那一份，`bringFront`；作者 11-21，单子 order-copies-active
   * 「补 2」），这个主页不动。切了交回 `true`；没开着交回 `false`（调用的那一处让这个主页就地变成那一条）。~~贴着点的那一行弹小列表，挑开着的那一个切过去、「新建页面」是这个主页
   * 就地变成那一条~~（作者 11-20 定同一条对话能开两份那时候，单子 order-1119-layout-text「D 第 4 条定了」）；~~那一条开着就挪过来 / 切过去~~（一条对话只开一份那时候）。
   */
  const frontThread = useCallback(
    (threadId: string): boolean => {
      const held = stateRef.current;
      const pick = frontCopyOf(held, threadPlace(threadId), usedRef.current);
      if (pick === null) return false;
      commit(bringFront(held, pick));
      return true;
    },
    [commit, bringFront],
  );

  const collabApi = useMemo<CollabApi>(() => {
    // 看得见的那个协作标签（主页也算）：这几下改的是它（~~`liveCollabOf`~~：主页不跟 live 以后，从主页点一条要改的还是这个主页标签）。
    const live = () => visibleCollabOf(stateRef.current, shownRef.current);
    /** 新开协作标签开在哪一组：挂着协作的那一组；没有就是刚操作的那一组。 */
    const collabSide = () => live()?.side ?? stateRef.current.focus;
    return {
      openHome: () => commit(openCollabHome(stateRef.current)),
      openNew: (what, side) => commit(openPlace(stateRef.current, nextCollabPlace(stateRef.current, what), side ?? collabSide())),
      enterThread: (threadId, label) => {
        const at = live();
        if (at === null) return;
        if (frontThread(threadId)) return;
        commit(enterThread(stateRef.current, at.tab.id, threadId, label));
      },
      backHome: () => {
        const at = live();
        if (at !== null) commit(collabBackHome(stateRef.current, at.tab.id));
      },
      toDraft: () => {
        const at = live();
        if (at !== null) commit(collabToDraft(stateRef.current, at.tab.id));
      },
      openThread: (threadId, label) => {
        const opened = openPlace(stateRef.current, threadPlace(threadId), collabSide());
        commit(label === undefined ? opened : labelThread(opened, threadId, label));
      },
      draftBecame: (threadId, label) => {
        const at = live();
        if (at !== null) commit(draftBecameThread(stateRef.current, at.tab.id, threadId, label));
      },
      homeBecame: (threadId, label) => {
        const at = live();
        if (at !== null) commit(homeBecameThread(stateRef.current, at.tab.id, threadId, label));
      },
      label: (threadId, label) => commit(labelThread(stateRef.current, threadId, label)),
      gone: (threadId) => commit(threadGone(stateRef.current, threadId)),
      focusThread: (threadId, label) => {
        const opened = openPlace(stateRef.current, threadPlace(threadId), collabSide());
        commit(label === undefined ? opened : labelThread(opened, threadId, label));
      },
    };
  }, [commit, frontThread]);

  /** 每个协作标签那一份（`collabFor`），同一个标签拿到的是同一份（它在 effect 依赖里）。 */
  const collabForCache = useRef(new Map<string, CollabApi>());
  const collabFor = useCallback(
    (tabId: string): CollabApi => {
      const held = collabForCache.current.get(tabId);
      if (held !== undefined) return held;
      const own = () => findTab(stateRef.current, tabId);
      /** 那个标签还在（组里或浮窗里——第三期：浮窗里的协作标签点主页一条、「‹ 列表」、发第一句……照样改它自己）。新开的标签开在它那一组，在浮窗里就开在刚操作的那一组。 */
      const exists = () => locateTab(stateRef.current, tabId) !== null;
      const side = () => own()?.side ?? stateRef.current.focus;
      /*
        这一份开出来的新标签（「＋ 新对话」、开在新标签里、主页就地变成对话时左边补的那个新主页）接上这个标签的记忆（`inheritMemory`，同正文那几页「新标签接上一个标签的
        记忆」）：目录滚到哪儿（`collab:directory`）跟过去，同从前一个协作格里「＋ 新对话」再回目录回到原处。新对话那一枚（`collab:draft`）不接（`PER_ITEM_KEYS`）。
        新开的那个标签 id 是 `t<seq>`（`openPlace` / `homeBecameThread` 照 `seq` 发）。
      */
      const commitFrom = (next: TabsState) => {
        const seq = stateRef.current.seq;
        commit(next);
        if (next.seq !== seq) inheritMemory(tabId, `t${seq}`);
      };
      const on = (change: (state: TabsState, id: string) => TabsState) => {
        if (exists()) commitFrom(change(stateRef.current, tabId));
      };
      const made: CollabApi = {
        openHome: collabApi.openHome,
        openNew: (what, at) => commitFrom(openPlace(stateRef.current, nextCollabPlace(stateRef.current, what), at ?? side())),
        enterThread: (threadId, label) => {
          if (exists() && frontThread(threadId)) return;
          on((state, id) => enterThread(state, id, threadId, label));
        },
        backHome: () => on(collabBackHome),
        toDraft: () => on(collabToDraft),
        openThread: (threadId, label) => {
          const opened = openPlace(stateRef.current, threadPlace(threadId), side());
          commitFrom(label === undefined ? opened : labelThread(opened, threadId, label));
        },
        draftBecame: (threadId, label) => on((state, id) => draftBecameThread(state, id, threadId, label)),
        homeBecame: (threadId, label) => on((state, id) => homeBecameThread(state, id, threadId, label)),
        label: collabApi.label,
        gone: collabApi.gone,
        focusThread: (threadId, label) => {
          const opened = openPlace(stateRef.current, threadPlace(threadId), side());
          commitFrom(label === undefined ? opened : labelThread(opened, threadId, label));
        },
      };
      collabForCache.current.set(tabId, made);
      return made;
    },
    [collabApi, commit, inheritMemory, frontThread],
  );

  /*
    图标栏悬停那张列表里一行的 ×：关那个标签（浮窗里的连那个浮窗标签页一起拿掉），列表不收。~~点出来那张小列表里挑一个 / 「新建页面」（`pickCopy` / `createCopy`）~~：
    那张作者 11-21 拆了（单子 order-copies-active「补 2」）。
  */
  const closeCopy = useCallback(
    (copy: OpenCopy) => {
      const held = stateRef.current;
      const next = copy.side === null ? closeFloating(held, copy.tab.id) : closeTab(held, copy.side, copy.tab.id);
      if (next === held) return;
      dropGone(next);
      commit(next);
      if (copy.side === null) {
        const kept = new Set(floatingOf(next).map((tab) => tab.id));
        updateFloatLayout((layout) => dropMissingPages(layout, kept));
      }
    },
    [commit, dropGone],
  );
  /** 在 `side` 那一组新开一个 `kind` 那一种页（标签栏 [+]、图标栏悬停那张「新建页面」、点图标栏按钮那一种没开着时共用，见 `TabsApi` 的 `newTab` / `openNew` / `openOrSwitch`）。 */
  const newTabAt = useCallback(
    (kind: TabKind, side: GroupSide) => {
      const held = stateRef.current;
      if (kind === "collab") {
        commit(openNewPlace(held, nextCollabPlace(held, "home"), side));
        return;
      }
      commit(openNewPlace(held, { kind, target: kind === "write" ? chapterForNewTab(sessionRef.current.bookWork, held, side, lastChapterRef.current) : null }, side));
    },
    [commit],
  );

  const api = useMemo<TabsApi>(
    () => ({
      state,
      sidebarCollapsed,
      setSidebarCollapsed,
      open: (place, side) => {
        const held = stateRef.current;
        // 那一页已经开着（空着那一组里「打开正文」……）：摆到最前（「补 2」，~~弹小列表~~）；没开新开在 `at` 那一组。
        commit(openFront(held, place, side ?? openSideFor(held, place)));
      },
      newTab: newTabAt,
      openNew: (kind) => newTabAt(kind, openSideFor(stateRef.current, { kind, target: null })),
      openOrSwitch: (kind) => {
        const held = stateRef.current;
        const pick = recentCopyOf(held, kind, usedRef.current);
        if (pick === null) newTabAt(kind, openSideFor(held, { kind, target: null }));
        else commit(bringFront(held, pick));
      },
      switchTo: (id) => {
        const held = stateRef.current;
        if (locateTab(held, id) === null) return;
        commit(switchToTab(held, id));
      },
      closeCopy,
      activate: (side, id) => commit(activateTab(stateRef.current, side, id)),
      close: (side, id) => {
        const next = closeTab(stateRef.current, side, id);
        dropGone(next);
        commit(next);
      },
      closeOthers: (side, id) => {
        const next = closeOthers(stateRef.current, side, id);
        dropGone(next);
        commit(next);
      },
      closeRight: (side, id) => {
        const next = closeRight(stateRef.current, side, id);
        dropGone(next);
        commit(next);
      },
      minimize: (side) => commit(minimizeGroup(stateRef.current, side)),
      restore: (side, id) => commit(restoreGroup(stateRef.current, side, id)),
      swap: () => {
        // 两组对调、DOM 次序不动（`GroupSlotsFlipped`，作者 11-19）：同一拍里翻那一位，两样一起画，页面不卸。
        setSlotsFlipped((was) => !was);
        commit(swapGroups(stateRef.current), { samePages: true });
      },
      focus: (side) => {
        const held = stateRef.current;
        if (held.focus === side && (held.floatFocus ?? null) === null) return;
        commit(focusSide(held, side));
      },
      moveTab: (fromSide, id, toSide, index) => commit(moveTabTo(stateRef.current, fromSide, id, toSide, index)),
      floatOut: (side, id) => commit(floatOutTab(stateRef.current, side, id)),
      floatIn: (id, side, index) => commit(floatInTab(stateRef.current, id, side, index)),
      dropPlace: (place, side, index, nav) => {
        const held = stateRef.current;
        const next = placeInAt(held, place, side, index);
        const landed = focusedTab(next);
        if (landed === null) return;
        if (nav !== undefined) keepNav(landed.id, { ...navOfTab(landed), ...nav });
        const before = focusedTab(held);
        commit(next);
        // 落到的就是刚才那一个（卡指的那一页本来就是眼前这一页）：`commit` 不重摆，这里把卡上那一处摆上去。
        if (nav !== undefined && before !== null && before.id === landed.id && held.focus === next.focus && landed.kind !== "collab") applyTab(landed);
      },
      closeFloating: (id) => {
        const next = closeFloating(stateRef.current, id);
        dropGone(next);
        commit(next);
      },
      focusFloat: (id) => commit(focusFloat(stateRef.current, id)),
      unfocusFloat: (id) => commit(unfocusFloat(stateRef.current, id)),
      sessionTab: sessionTabOf(state, listOwnerOf(state)),
      floatShown: shown,
      navOf: navOfTab,
      memoryOf,
      listOwner: listOwnerOf(state),
      focusHandoff: (id: string) => focusHandoffRef.current?.id === id,
      liveCollab: liveCollabOf(state, shown),
      visibleCollab: visibleCollabOf(state, shown),
      fromRecord: initial.fromRecord,
      collab: collabApi,
      collabFor,
    }),
    [state, shown, sidebarCollapsed, setSidebarCollapsed, commit, applyTab, keepNav, dropGone, navOfTab, memoryOf, collabApi, collabFor, initial.fromRecord, newTabAt, bringFront, openFront, closeCopy],
  );
  return (
    <TabsContext.Provider value={api}>
      <GroupSlotsFlipped.Provider value={slotsFlipped}>{children}</GroupSlotsFlipped.Provider>
    </TabsContext.Provider>
  );
}
