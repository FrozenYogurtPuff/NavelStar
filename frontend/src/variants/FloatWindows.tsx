import { deleteWithUndo } from "../history/deleteUndo";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  FLOAT_LIST_OPEN,
  FLOAT_SLOT_IN_MENU,
  FloatLauncherHost,
  RAIL_ITEM_CLASS,
  RAIL_ITEM_OFF,
  RailItemBody,
  railPopupPlacement,
  type FloatListOpenDetail,
} from "./IconRail";
import { announceRailPopup, onRailPopup, railMenuOpen } from "./railPopup";
import { useAppearance, useRailPosition } from "../appearance";
import { cardGlyph, cardTitle, refKey, sameRef, type CardRef, type CardSource } from "../cardTemplates";
import {
  FLOAT_DRAG_THRESHOLD,
  FLOAT_MIN_OPACITY,
  FLOAT_SIDEBAR_BREAKPOINT,
  FLOAT_TAB_STRIP_HEIGHT,
  FLOAT_TABS_OFFSET,
  NEW_TAB_TITLE,
  activateTab,
  activeTabOf,
  addTab,
  closeTab,
  closeWindow,
  createWindow,
  detachTab,
  fitRect,
  floatOpacities,
  focusWindow,
  forgetFloatBack,
  getFloatLayout,
  isOutsideTabStrip,
  minimizeWindow,
  moveRect,
  moveTab,
  openCardInNewTab,
  openCardInTab,
  popFloatBack,
  pushFloatBack,
  resizeRect,
  setSidebarOpen,
  setWindowOpacity,
  setWindowRect,
  syncTabTitles,
  takeTab,
  updateFloatLayout,
  useFloatLayout,
  type Edges,
  type FloatTab,
  type FloatWindow,
  type Rect,
  type Viewport,
} from "../floatLayout";
import { LAYER } from "../layers";
import { useSession } from "../session";
import type { Work } from "../types";
import { Glyph } from "../ui";
import { FloatPanel, type CardEditing, type OpenGesture } from "./FloatCard";
import type { NoteTreeActions } from "./FloatSidebar";
import { navOfCard, placeOfCard } from "../tabs/floatTabs";
import { setDragChip, setDropMark, tabBarHit, type BarHit } from "../tabs/tabDrag";
import { findFloating, type Tab } from "../tabs/tabModel";
import { TAB_GLYPH, tabFullTitle } from "../tabs/tabPlaces";
import { useOptionalTabs, type TabsApi } from "../tabs/TabsProvider";
import { FloatPagePanel } from "../tabs/TabsWorkbench";
import { FloatListToggle } from "../tabs/FloatListToggle";
import { FLOAT_ALPHA_ATTR } from "../floatAlphaCss";

/**
 * 浮窗——**外壳**：常驻那颗按钮、悬停出来的窗口列表、一个个浮窗（标签页条、拖、缩放、透明度）。每个标签页里放一张卡
 * （`FloatCard.tsx`，卡怎么读在 `cardTemplates.ts`）。规则（多大、夹在哪、怎么拆、怎么记）全在 `floatLayout.ts`，这里只管指针、键盘和画。
 *
 * 布局按书分开记（`useFloatLayout(包名)`）：换一本书就是那本书自己的窗口。
 *
 * **三页都在**（作者 09-29：「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」）：挂在三页外面那一层
 * （`VariantA` 的 `Workbench`），同底栏协作那一格；换页不卸，窗口、标签页、位置、透明度、按钮拖到的位置都不动。书架上没有。
 *
 * ## 摆在哪、盖在谁上面
 *
 * - **按钮**：~~（没拖过时）窗口左下角……能拖~~ → **图标栏左下角那一组里的一项**（作者 11-14 批的左侧导航：「浮窗不再使用圆钮，而是改动到最左侧边栏，
 *   放到最左下角」；`FloatLauncher`）。下面这一段是原来那颗圆钮的摆法，留着看来由：
 *   ~~**窗口左下角**，离窗口左边 24px、离窗口底 24px，几页都一样（作者 10-11：「浮窗那个action button，默认初始化
 *   位置在界面左下角吧，现在在正文区域左下角还是有点遮挡，应默认移动到左侧栏左下角」）。有左栏的页它落在左栏的左下角；年表那一格没有
 *   左栏，也是窗口左下角。底部协作栏在中间那一格、协作栏收起后那颗在右下角（`CollabDock` 的 `defaultFab`）、live 胶囊在顶上正中，和
 *   左下角都不叠；协作栏收起时和那颗一左一右、同样离底 24，看得出是同一类按钮。
 *   - **往上让**（`launcherLift`）：左下角那一竖条里有**左栏底下那一排常驻的控件**（`data-float-rail-foot`：时间轴清单底下「新建时间点 /
 *     新建文件夹」那一排，清单贴着窗口左边时正好在按钮底下）时，按钮底边让到那一排上面 24px，不盖左栏自己的按钮、也不挪出左栏。
 *     **协作栏横着盖到这一竖条时**同样让到它上面——只有年表（没有左栏）换过位置时会：协作栏在中间、从窗口左边铺起。
 *   - 左栏里会滚的那些（章树、故事线 / 卷与章那一栏、时间轴清单、世界观清单）底下多垫一截（`RAIL_SCROLL_END`）：滚到底时最后一行
 *     （「＋ 添加章」之类）停在按钮上面，不被它盖住。
 *   ~~这一页主内容区的左下角，离**这一页的左栏**（`[data-float-rail]`，各页宽度不同，量出来）右沿 24px；没有左栏的那一格（年表）离窗口
 *   左边 24px。底边在底部协作栏上方 24px（`--collab-dock-space`，11-14 起没有这个变量了），协作栏收起时就落到离窗口底 24px；中间那一格挤小糊上了跟着底栏去右边
 *   那一格。横着挪到协作栏左边也不行——正文窄的时候协作栏左沿离这一列左边只有 56px，放不下一颗 44px 的按钮再各留一道缝，所以竖着让到
 *   协作栏上面。~~——作者 10-11 嫌它在正文左下角还是挡字。（上面「窗口左下角」那一整段 11-14 起也不成立了，见这一条开头。~~）
 * - **层级**（几档都在 `layers.ts` 的 `LAYER`，那里有整张次序）：浮窗那一整层是 `LAYER.float`——**压在页面上那些常驻的浮层上面**
 *   （底部协作栏、它收起后那颗、这颗浮窗按钮、live 胶囊，都是 `LAYER.dock`），**在所有临时弹出、要作者当下处理的东西下面**（下拉菜单、
 *   弹层、提示条是 `popup`，各种框是 `modal` / `confirm`，拖动时跟手的那一样是 `drag`）。CONTROL 09-30 定的：浮窗是作者自己摆的。
 *   ~~从前是 `z-[25]`，在协作栏、按钮、顶栏菜单（`z-30`）底下~~——浮窗右上角的 ↗ 挪到 live 胶囊底下点不到，拉低了右下角的缩放角
 *   压在协作栏底下拖不动。正文里那几格（节拍标签、调节拍时「移除范围」那颗小圈……）是页面本身，在浮窗底下。
 * - **按钮平时在浮窗底下，列表开着时整颗抬到 `popup`**：按钮那一格是 `fixed`，自成层叠上下文，列表长在它里面、跑不出它那一档——
 *   要让列表压着浮窗，只能连按钮一起抬，列表收了再落回去。代价：按钮被一扇浮窗整个盖住时指不到它，先把窗挪开（键盘 Tab 照样走得到它，
 *   走到就开列表、整颗抬上来）。
 * - 那一层自己是一个层叠上下文（`fixed inset-0` + `LAYER.float`，不吃指针）：窗口之间的上下层用 `zIndex` 1…n 排，n 多大都跑不出这一层；
 *   窗里弹出来的菜单也在这一层里，跟着它那扇窗走。
 *   **DOM 顺序不跟着上下层变**（按 id 排，也就是按建的先后）：React 挪一个节点等于把它摘下来再插回去，里面有焦点的元素（正在拖的
 *   透明度滑条）会当场失焦。
 *
 * ## 不抢正文的光标
 *
 * 浮窗和列表上按下鼠标**不挪焦点**（`mousedown` 上 `preventDefault`）：作者在正文里打着字，点一下浮窗上的「+」或者拖一下窗口，回来
 * 接着打，光标还在原处。只有透明度滑条例外——原生滑条要拿到焦点才拖得动。拖的时候 `<body>` 上写 `user-select: none`（同
 * `ResizeHandle`），划过正文不刷蓝。键盘照常：Tab 进得来，从列表按回车点开的窗口会把焦点给那个窗口。
 *
 * 拖动的 `pointermove` / `pointerup` 挂在 `window` 上，不用 `setPointerCapture`：拖着一个标签页挪顺序时 React 会挪它的节点，拆出去时
 * 它干脆换到另一个窗口里——被捕获的那个节点一离开文档，捕获就断了。
 */

/** 离开按钮和列表之后，列表再等这么久才收起：从按钮挪到列表的路上、手抖出去一下，列表不该没了。 */
const LIST_CLOSE_DELAY = 250;
/** 从列表点开 / 新建之后，窗口那一圈提示亮多久。 */
const FLASH_MS = 900;
/*
  ~~`LAUNCHER_MARGIN`、`LAUNCHER_OBSTACLES`、`launcherLift`（浮窗按钮没拖过时离窗口左下角 24、往上让开左栏底下那一排和协作栏）~~——作者 11-14
  批的左侧导航：浮窗挪进了图标栏左下角那一组（`FloatLauncher`），不浮、不让。
*/

function viewportNow(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

function useViewport(): Viewport {
  const [viewport, setViewport] = useState(viewportNow);
  useEffect(() => {
    const resize = () => setViewport(viewportNow());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return viewport;
}

function holdBody(cursor: string): void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
}

function releaseBody(): void {
  document.body.style.userSelect = "";
  document.body.style.cursor = "";
}

/** 能打字的地方：按下去要拿到焦点、放下光标（F3′：卡上那一格正文的 textarea、章正文的编辑区；透明度滑条、目录搜索框）。 */
const TYPABLE = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';

/**
 * 按下鼠标不挪焦点、不开始选字（见文件头「不抢正文的光标」）。放行两处：
 *
 * - **能打字的地方**（`TYPABLE`：input、textarea、select、可编辑的正文）——要拿到焦点才用得了，哪个键按的都放（右键要出菜单）；
 * - **卡上的字**（`[data-float-selectable]` 里、不是按在按钮上，左键）：作者要能选中、复制卡上的字（F2）。按下去浏览器照常开始选字，
 *   正文编辑器那时会失焦——那是作者自己在选浮窗里的字。选中的那一段**不进**主界面的选区（`session.selection` 只认正文编辑器，
 *   浮窗里那块正文不接 `onSelectionChange`），底栏引用条不会出来。按钮（链接小签、←、☰）、标签条、边框照旧不抢焦点。
 */
function keepFocus(event: ReactMouseEvent): void {
  if (event.target instanceof Element) {
    if (event.target.closest(TYPABLE) !== null) return;
    // 浮窗里的一整页（第三期）：同在组里一样，点哪儿焦点就去哪儿（树里一行、清单里一格要拿得到焦点、键盘才接得上）。
    if (event.target.closest("[data-float-page]") !== null) return;
    if (
      event.button === 0 &&
      event.target.closest("[data-float-selectable]") !== null &&
      event.target.closest("button") === null
    ) {
      return;
    }
  }
  event.preventDefault();
}

/** 这一下要不要后台新开一个标签页（同 Chrome）：⌘ / Ctrl 点、中键点。 */
function inBackground(gesture: OpenGesture | undefined): boolean {
  return gesture !== undefined && (gesture.metaKey || gesture.ctrlKey || gesture.button === 1);
}

/** 这个窗口此刻够不够宽让侧栏挤内容（按画出来的那个大小，`fitRect` 之后）。 */
function isWide(win: FloatWindow): boolean {
  return fitRect(win, viewportNow()).width >= FLOAT_SIDEBAR_BREAKPOINT;
}

type Tracker = {
  move: (event: PointerEvent) => void;
  end: (event: PointerEvent, cancelled: boolean) => void;
};

/**
 * 一次拖动：从按下那一刻起，把这一个指针的 `pointermove` / `pointerup` / `pointercancel` 接到 `window` 上，松手就摘掉。返回「现在就
 * 停」——组件拖到一半被卸掉（换页）时要调它，否则 `<body>` 上那两笔永远撤不掉，整个应用从此选不中字。
 */
function track(start: ReactPointerEvent, cursor: string, tracker: Tracker): () => void {
  const pointerId = start.pointerId;
  holdBody(cursor);
  const stop = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    releaseBody();
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    tracker.move(event);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    tracker.end(event, false);
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    tracker.end(event, true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  return stop;
}

/** 建的先后（ULID 按时间排）——列表的行序、DOM 顺序都用它，不随上下层变。 */
function byCreation(windows: readonly FloatWindow[]): FloatWindow[] {
  return [...windows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

type Ghost = { rect: Rect; title: string };

/** 标签页此刻怎么叫：开着卡的**现取**卡的标题；卡不在了用它最后一次看到的名字，画淡、划掉（设计 §8）。 */
export type TabLabel = { text: string; glyph: string | null; gone: boolean };

function tabLabelOf(work: Work, tab: FloatTab, tabs: TabsApi | null): TabLabel {
  // 整页标签（第三期）：名字同标签栏上那一个；标签页那一层已经没有它了，用记下的名字、划掉。
  if (tab.page !== undefined) {
    const page = tabs === null ? null : findFloating(tabs.state, tab.page);
    return page === null ? { text: tab.title, glyph: null, gone: true } : { text: tabFullTitle(work, page), glyph: TAB_GLYPH[page.kind], gone: false };
  }
  if (tab.card === null) return { text: tab.title, glyph: null, gone: false };
  const title = cardTitle(work, tab.card);
  return title === undefined
    ? { text: tab.title, glyph: cardGlyph(tab.card.kind), gone: true }
    : { text: title, glyph: cardGlyph(tab.card.kind), gone: false };
}

/**
 * `renderPage`：一个整页标签画哪一页（第三期，同标签页那一层 `TabsShell` 那一份，`VariantA` 的 `Workbench` 递进来）。没给（单挂浮窗的测试）整页标签那一页画一句「这一页已经关了」。
 */
export function FloatWindows({ renderPage }: { renderPage?: (tab: Tab) => ReactNode } = {}) {
  const session = useSession();
  const tabs = useOptionalTabs();
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const work = session.planWork;
  const layout = useFloatLayout(work.packageName);
  const viewport = useViewport();
  const source = useMemo<CardSource>(
    () => ({ work, drafts: session.drafts, nowTimeId: session.nowTimeId }),
    [work, session.drafts, session.nowTimeId],
  );
  const labelOf = (tab: FloatTab) => tabLabelOf(work, tab, tabs);
  // 卡上那一格正文往哪写、此刻锁没锁：写入函数就是 session 上主界面在用的那几个（不另造一份）。
  const edit: CardEditing = {
    writers: session,
    liveLocked: session.writeLocked,
    // 设定卡上的字段值（C2）：live 正画着改那几格时，浮窗那一块也画旧的划掉、新的绿（`FloatCard` 的 `TensedView`）。
    liveLayers: session.liveLayers,
    frozenChapters: session.frozenChapters,
    // 主界面只有创作页在写正文；在故事计划 / 世界观页时没有哪一章「正在正文里写」，浮窗开哪一章都能写（回到创作页那一章就变镜像）。
    mainChapterId: session.surface === "write" ? session.chapterId : null,
  };
  const [flash, setFlash] = useState<{ id: string; at: number } | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  /**
   * 刚新建的那张笔记：它那个标签页的卡一挂上，光标就落进正文（像 Apple Notes，点了「新建」直接写）。放进去之后清掉，只放这一次——
   * 换个标签页再回来不该又把光标拽进去。
   */
  const [focusBody, setFocusBody] = useState<{ tabId: string; key: string } | null>(null);
  const frames = useRef(new Map<string, HTMLElement>());
  /** 键盘从列表点开的那一个：画出来之后把焦点给它。 */
  const pendingFocus = useRef<string | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      if (stopDrag.current === null) return;
      stopDrag.current();
      // 拖到一半整层卸掉（关书）：竖线、手上那个标签收掉。
      setDropMark(null);
      setDragChip(null);
    },
    [],
  );

  // 标签页记下的名字跟上卡此刻的名字：卡改了名，下次它被删了，占位上说的是最后那个名字（`syncTabTitles`，名字都对得上就不写）。
  const tabsState = tabs?.state ?? null;
  useEffect(() => {
    const pageTitle = (page: string) => {
      const tab = tabsState === null ? null : findFloating(tabsState, page);
      return tab === null ? undefined : tabFullTitle(work, tab);
    };
    updateFloatLayout((current) => syncTabTitles(current, (card) => cardTitle(work, card), pageTitle));
  }, [work, layout, tabsState]);

  /**
   * 在这个标签页里换成 `next`（设计 §4：点一下 = 在当前标签页打开）。离开的那一张记进这个标签页的「←」。⌘ / Ctrl 点、中键点是
   * **后台新标签页**：当前这一页不动、不切过去、「←」也不记（`openCardInNewTab`）。
   *
   * 侧栏跟着换：换回空白标签页 → 打开目录（空白页要挑卡）；窄窗口里开了一张卡 → 收起抽屉（它盖着卡）；宽窗口里不动。
   */
  const openInTab = (windowId: string, tabId: string, next: CardRef | null, gesture?: OpenGesture) => {
    const win = getFloatLayout().windows.find((one) => one.id === windowId);
    const tab = win?.tabs.find((one) => one.id === tabId);
    if (win === undefined || tab === undefined) return;
    const titleOf = (card: CardRef | null) => (card === null ? NEW_TAB_TITLE : (cardTitle(work, card) ?? NEW_TAB_TITLE));
    if (next !== null && inBackground(gesture)) {
      updateFloatLayout((current) => openCardInNewTab(current, windowId, next, titleOf(next)));
      return;
    }
    if (sameRef(tab.card, next)) return;
    pushFloatBack(tabId, tab.card);
    updateFloatLayout((current) => landInTab(openCardInTab(current, windowId, tabId, next, titleOf(next)), win, next));
  };

  /** 换完这一页之后侧栏怎么放（见 `openInTab`）。 */
  const landInTab = (layout: ReturnType<typeof getFloatLayout>, win: FloatWindow, next: CardRef | null) => {
    if (next === null) return setSidebarOpen(layout, win.id, true);
    return isWide(win) ? layout : setSidebarOpen(layout, win.id, false);
  };

  /**
   * 目录「笔记」那一组的「新建笔记」（N2；组头「＋ 新建」下拉里那一项建在最外层，文件夹行上那颗「＋」建在那个文件夹里）：建一张空笔记
   * （`session.insertNote`，id 同一拍交回）→ **在当前标签页打开**（同点目录里一行：这一页换成它，离开的那一张记进「←」）→ 光标落进正文。
   */
  const createNote = (windowId: string, tabId: string, folderId: string | null) => {
    const id = session.insertNote(folderId);
    const note: CardRef = { kind: "note", id };
    openInTab(windowId, tabId, note);
    setFocusBody({ tabId, key: refKey(note) });
  };

  /** 「笔记」那一组的文件夹那几样：就是 session 上的写入函数（和别处一样走写入队列、失败回滚）。 */
  const folderWriters: Omit<NoteTreeActions, "createNote"> = {
    createFolder: (parentId) => session.insertNoteFolder(parentId),
    renameFolder: session.renameNoteFolder,
    moveNote: session.moveNote,
    moveFolder: session.moveNoteFolder,
    // 带墓碑删、记一笔（单 31 第一步）：删完底下「撤回删除」/ ⌘Z。
    deleteFolder: (id) =>
      void deleteWithUndo(session.planWork.noteFolders.find((one) => one.id === id)?.title ?? "笔记文件夹", (option) => {
        session.deleteNoteFolder(id, option);
        return true;
      }),
  };

  const goBack = (windowId: string, tabId: string) => {
    const win = getFloatLayout().windows.find((one) => one.id === windowId);
    if (win === undefined) return;
    const previous = popFloatBack(tabId);
    if (previous === undefined) return;
    const title = previous === null ? NEW_TAB_TITLE : (cardTitle(work, previous) ?? NEW_TAB_TITLE);
    updateFloatLayout((current) => landInTab(openCardInTab(current, windowId, tabId, previous, title), win, previous));
  };

  // 关掉装着整页标签的标签页 / 窗口：那个标签一起关（同点 × 关标签，第三期）。
  const closeOneTab = (windowId: string, tabId: string) => {
    const page = getFloatLayout().windows.find((win) => win.id === windowId)?.tabs.find((tab) => tab.id === tabId)?.page;
    updateFloatLayout((current) => closeTab(current, windowId, tabId));
    forgetFloatBack([tabId]);
    if (page !== undefined) tabsRef.current?.closeFloating(page);
  };

  const closeOneWindow = (windowId: string) => {
    const held = getFloatLayout().windows.find((win) => win.id === windowId)?.tabs ?? [];
    updateFloatLayout((current) => closeWindow(current, windowId));
    forgetFloatBack(held.map((tab) => tab.id));
    for (const tab of held) if (tab.page !== undefined) tabsRef.current?.closeFloating(tab.page);
  };

  /**
   * 浮窗里一个标签页拖到标签栏上松手（第三期，单子第 6 节「浮窗拖到标签栏上松手：变回标签」）：整页标签挪回那一组（同一个标签）；一张卡换成它那一页的标签插在那里、落在这张卡上
   * （`placeOfCard` / `navOfCard`）。这个标签页从浮窗里拿走（最后一个连窗口一起没了）。笔记、写作守则、空白标签页拖不进去（`canDock`）。
   */
  const dock = (windowId: string, tabId: string, hit: BarHit) => {
    const api = tabsRef.current;
    const tab = getFloatLayout().windows.find((win) => win.id === windowId)?.tabs.find((one) => one.id === tabId);
    if (api === null || tab === undefined || !canDock(tab)) return;
    updateFloatLayout((current) => takeTab(current, windowId, tabId));
    forgetFloatBack([tabId]);
    if (tab.page !== undefined) {
      api.floatIn(tab.page, hit.side, hit.index);
      return;
    }
    const place = tab.card === null ? null : placeOfCard(tab.card, work);
    if (place !== null && tab.card !== null) api.dropPlace(place, hit.side, hit.index, navOfCard(tab.card));
  };
  /** 这个标签页能不能拖回标签栏：整页标签能；卡要有对应的那一页（笔记、写作守则没有）；空白标签页不能。没有标签页那一层（单挂浮窗）都不能。 */
  const canDock = (tab: FloatTab) => tabsRef.current !== null && (tab.page !== undefined || (tab.card !== null && placeOfCard(tab.card, work) !== null));

  useEffect(() => {
    if (flash === null) return;
    const timer = window.setTimeout(() => setFlash(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    frames.current.get(id)?.focus({ preventScroll: true });
  }, [layout, flash]);

  const reveal = (windowId: string, moveFocus: boolean) => {
    if (moveFocus) pendingFocus.current = windowId;
    updateFloatLayout((current) => focusWindow(current, windowId));
    setFlash({ id: windowId, at: Date.now() });
  };

  const create = (moveFocus: boolean) => {
    let created: string | null = null;
    updateFloatLayout((current) => {
      const next = createWindow(current, viewportNow());
      created = next.windowId;
      return next.layout;
    });
    if (created !== null) reveal(created, moveFocus);
  };

  const beginDrag = (event: ReactPointerEvent, cursor: string, tracker: Tracker) => {
    stopDrag.current?.();
    const stop = track(event, cursor, {
      move: tracker.move,
      end: (end, cancelled) => {
        stopDrag.current = null;
        tracker.end(end, cancelled);
      },
    });
    stopDrag.current = stop;
  };

  const ordered = byCreation(layout.windows);
  const stackOf = new Map(layout.windows.map((win, index) => [win.id, index + 1]));

  return (
    <>
      <div
        data-float-layer=""
        className={`pointer-events-none fixed inset-0 ${LAYER.float}`}
      >
        {ordered.map((win) => (
          <FloatWindowFrame
            key={win.id}
            win={win}
            rect={fitRect(win, viewport)}
            stack={stackOf.get(win.id) ?? 1}
            flashing={flash?.id === win.id}
            frameRef={(node) => {
              if (node === null) frames.current.delete(win.id);
              else frames.current.set(win.id, node);
            }}
            beginDrag={beginDrag}
            onGhost={setGhost}
            source={source}
            edit={edit}
            labelOf={labelOf}
            onOpenCard={(tabId, next, gesture) => openInTab(win.id, tabId, next, gesture)}
            onToggleSidebar={() => updateFloatLayout((current) => setSidebarOpen(current, win.id, !win.sidebarOpen))}
            onReveal={(card) => session.revealCard(card)}
            onCreateNote={(tabId, folderId) => createNote(win.id, tabId, folderId)}
            folderWriters={folderWriters}
            focusBody={focusBody}
            onBodyFocused={() => setFocusBody(null)}
            onBack={(tabId) => goBack(win.id, tabId)}
            onCloseTab={(tabId) => closeOneTab(win.id, tabId)}
            onCloseWindow={() => closeOneWindow(win.id)}
            canDock={canDock}
            onDock={(tabId, hit) => dock(win.id, tabId, hit)}
            renderPage={renderPage}
          />
        ))}
        {ghost !== null && (
          <div
            data-float-ghost=""
            aria-hidden="true"
            style={{
              left: ghost.rect.left,
              top: ghost.rect.top,
              width: ghost.rect.width,
              height: ghost.rect.height,
              zIndex: layout.windows.length + 1,
            }}
            className="absolute rounded-xl border-2 border-dashed border-(color:--c-b87819)/60 bg-white/45"
          >
            <div
              style={{ marginLeft: FLOAT_TABS_OFFSET - 2, height: FLOAT_TAB_STRIP_HEIGHT - 2 }}
              className="flex items-center"
            >
              <span className="rounded-md bg-white px-2 py-0.5 text-[12px] text-(color:--c-38332e) shadow-[0_1px_2px_var(--c-r73-58-43-0_12)]">
                {ghost.title}
              </span>
            </div>
          </div>
        )}
      </div>
      <FloatLauncher
        windows={ordered}
        labelOf={labelOf}
        onReveal={reveal}
        onCreate={create}
        onMinimize={(windowId) => updateFloatLayout((current) => minimizeWindow(current, windowId))}
        onClose={closeOneWindow}
      />
    </>
  );
}

/** 八个缩放热区：四条边、四个角。右下角那一块小一圈，给透明度滑条让地方（滑条也往里让了 `pr-4`）。 */
const RESIZE_HANDLES: readonly { key: string; edges: Edges; cursor: string; className: string }[] = [
  { key: "top", edges: { top: true }, cursor: "ns-resize", className: "-top-1 left-3 right-3 h-2" },
  { key: "bottom", edges: { bottom: true }, cursor: "ns-resize", className: "-bottom-1 left-3 right-3 h-2" },
  { key: "left", edges: { left: true }, cursor: "ew-resize", className: "-left-1 bottom-3 top-3 w-2" },
  { key: "right", edges: { right: true }, cursor: "ew-resize", className: "-right-1 bottom-3 top-3 w-2" },
  { key: "top-left", edges: { top: true, left: true }, cursor: "nwse-resize", className: "-left-1 -top-1 h-3 w-3" },
  { key: "top-right", edges: { top: true, right: true }, cursor: "nesw-resize", className: "-right-1 -top-1 h-3 w-3" },
  { key: "bottom-left", edges: { bottom: true, left: true }, cursor: "nesw-resize", className: "-bottom-1 -left-1 h-3 w-3" },
  { key: "bottom-right", edges: { bottom: true, right: true }, cursor: "nwse-resize", className: "-bottom-1 -right-1 h-2.5 w-2.5" },
];

function FloatWindowFrame({
  win,
  rect,
  stack,
  flashing,
  frameRef,
  beginDrag,
  onGhost,
  source,
  edit,
  labelOf,
  onOpenCard,
  onToggleSidebar,
  onReveal,
  onCreateNote,
  folderWriters,
  focusBody,
  onBodyFocused,
  onBack,
  onCloseTab,
  onCloseWindow,
  canDock,
  onDock,
  renderPage,
}: {
  win: FloatWindow;
  /** 这一刻画在哪：记下的位置大小夹进当前可视区域之后的那一份（`fitRect`）。拖、缩放都从它起算。 */
  rect: Rect;
  stack: number;
  flashing: boolean;
  frameRef: (node: HTMLElement | null) => void;
  beginDrag: (event: ReactPointerEvent, cursor: string, tracker: Tracker) => void;
  onGhost: (ghost: Ghost | null) => void;
  source: CardSource;
  edit: CardEditing;
  labelOf: (tab: FloatTab) => TabLabel;
  onOpenCard: (tabId: string, next: CardRef | null, gesture?: OpenGesture) => void;
  onToggleSidebar: () => void;
  onReveal: (card: CardRef) => void;
  onCreateNote: (tabId: string, folderId: string | null) => void;
  folderWriters: Omit<NoteTreeActions, "createNote">;
  /** 刚新建的笔记在哪个标签页：那一页的卡一挂上就把光标放进正文。 */
  focusBody: { tabId: string; key: string } | null;
  onBodyFocused: () => void;
  onBack: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseWindow: () => void;
  canDock: (tab: FloatTab) => boolean;
  onDock: (tabId: string, hit: BarHit) => void;
  renderPage?: (tab: Tab) => ReactNode;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeTab = activeTabOf(win);
  const activeLabel = labelOf(activeTab);
  // 整页那一种收起了它那一栏、那一页留着竖条（`FloatPagePanel`）：开 / 收那一颗在竖条最上面，标签条上不画。协作那一种、这一页已经关了的没有竖条。
  const tabs = useOptionalTabs();
  const pageKind = activeTab.page === undefined || tabs === null ? null : (findFloating(tabs.state, activeTab.page)?.kind ?? null);
  const listInStrip = renderPage !== undefined && !win.sidebarOpen && pageKind !== null && pageKind !== "collab";
  const percent = Math.round(win.opacity * 100);
  const layers = floatOpacities(win.opacity);

  // 当前那个标签页滚进视野（刚用「+」开的那个在最右边，一排放不下时会在外面）。只改这一格的 `scrollLeft`，不用 `scrollIntoView`：
  // 那个会顺着祖先一路滚，把正文也带走。
  useEffect(() => {
    const listBox = tabListRef.current;
    const chip = listBox?.querySelector<HTMLElement>(`[data-float-tab="${win.activeTabId}"]`);
    if (listBox == null || chip == null) return;
    // 这一格是 `relative`：标签页的 `offsetLeft` 就是它在这一格内容里的位置，不随滚动变。
    const start = chip.offsetLeft;
    const end = start + chip.offsetWidth;
    if (start < listBox.scrollLeft) listBox.scrollLeft = start;
    else if (end > listBox.scrollLeft + listBox.clientWidth) listBox.scrollLeft = end - listBox.clientWidth;
  }, [win.activeTabId, win.tabs.length]);

  /** 按住标签条的空白处：拖整个窗口。按在按钮、标签页上的不算——那些各有各的事。 */
  const onStripPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, [data-float-tab]") !== null) return;
    event.preventDefault();
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    beginDrag(event, "grabbing", {
      move: (move) =>
        updateFloatLayout((current) =>
          setWindowRect(current, win.id, moveRect(origin, move.clientX - startX, move.clientY - startY, viewportNow())),
        ),
      end: () => {},
    });
  };

  const onResizePointerDown = (event: ReactPointerEvent, edges: Edges, cursor: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    beginDrag(event, cursor, {
      move: (move) =>
        updateFloatLayout((current) =>
          setWindowRect(
            current,
            win.id,
            resizeRect(origin, edges, move.clientX - startX, move.clientY - startY, viewportNow()),
          ),
        ),
      end: () => {},
    });
  };

  /**
   * 按住一个标签页：先切到它（同 Chrome，按下就切）。挪过 `FLOAT_DRAG_THRESHOLD` 才算拖，拖起来分两种：
   *
   * - **这个窗口只剩这一个标签页**：拖它 = 拖整个窗口，不拆。
   * - 不止一个：在标签条附近左右挪 = 调顺序；拖出标签条超过 `FLOAT_DETACH_DISTANCE`，画一个虚线框说「松手新窗口在这里」，松手就拆成
   *   新窗口（大小同这个窗口，标签页摆回指针底下）；拖回条里就取消。
   */
  const onTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>, tabId: string, title: string, glyph: string | null) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-float-tab-close]") !== null) return;
    event.preventDefault();
    updateFloatLayout((current) => activateTab(current, win.id, tabId));
    const origin = rect;
    const startX = event.clientX;
    const startY = event.clientY;
    // 指针按在这个标签页的哪一处：拆出去之后把新窗口摆得让它还在指针底下（量不到就当按在最左边）。
    const tabBox = event.currentTarget.getBoundingClientRect();
    const grab = Math.min(Math.max(0, startX - tabBox.left), 60);
    /** 拖回标签栏时手上跟着这个标签页（同标签栏上拖一个标签，原型 6）；拆新窗口那一档有虚线框带着它，不另画。 */
    const follow = (x: number, y: number) =>
      setDragChip({ left: x - (startX - tabBox.left), top: y - (startY - tabBox.top), width: Math.max(tabBox.width, 112), title, glyph });
    const landing = (x: number, y: number) =>
      fitRect(
        {
          left: x - FLOAT_TABS_OFFSET - grab,
          top: y - FLOAT_TAB_STRIP_HEIGHT / 2,
          width: origin.width,
          height: origin.height,
        },
        viewportNow(),
      );
    let mode: "pending" | "window" | "tab" = "pending";
    const tab = win.tabs.find((one) => one.id === tabId);
    const dockable = tab !== undefined && canDock(tab);
    /** 指针在一条标签栏上（第三期：拖回标签栏）。这个标签页拖不进去（笔记、写作守则）：不画竖线、光标是「不行」。 */
    const barAt = (x: number, y: number): BarHit | null => {
      const hit = tabBarHit(x, y, null);
      setDropMark(dockable ? hit : null);
      document.body.style.cursor = hit !== null && !dockable ? "not-allowed" : "grabbing";
      return dockable ? hit : null;
    };
    beginDrag(event, "grabbing", {
      move: (move) => {
        const dx = move.clientX - startX;
        const dy = move.clientY - startY;
        if (mode === "pending") {
          if (Math.hypot(dx, dy) < FLOAT_DRAG_THRESHOLD) return;
          const live = getFloatLayout().windows.find((one) => one.id === win.id);
          mode = live !== undefined && live.tabs.length > 1 ? "tab" : "window";
        }
        const docking = barAt(move.clientX, move.clientY);
        if (mode === "window") {
          updateFloatLayout((current) => setWindowRect(current, win.id, moveRect(origin, dx, dy, viewportNow())));
          return;
        }
        if (docking !== null) {
          onGhost(null);
          follow(move.clientX, move.clientY);
          return;
        }
        setDragChip(null);
        if (isOutsideTabStrip(origin, move.clientX, move.clientY)) {
          onGhost({ rect: landing(move.clientX, move.clientY), title });
          return;
        }
        onGhost(null);
        const to = tabIndexAt(stripRef.current, tabId, move.clientX);
        if (to !== null) updateFloatLayout((current) => moveTab(current, win.id, tabId, to));
      },
      end: (end, cancelled) => {
        onGhost(null);
        setDropMark(null);
        setDragChip(null);
        const docking = cancelled || mode === "pending" || !dockable ? null : tabBarHit(end.clientX, end.clientY, null);
        if (docking !== null) {
          onDock(tabId, docking);
          return;
        }
        if (cancelled || mode !== "tab" || !isOutsideTabStrip(origin, end.clientX, end.clientY)) return;
        const at = landing(end.clientX, end.clientY);
        updateFloatLayout((current) => detachTab(current, win.id, tabId, at, viewportNow()).layout);
      },
    });
  };

  return (
    <section
      ref={frameRef}
      data-float-window={win.id}
      data-flash={flashing ? "" : undefined}
      aria-label={`浮窗：${activeLabel.text}`}
      tabIndex={-1}
      onPointerDownCapture={() => updateFloatLayout((current) => focusWindow(current, win.id))}
      onMouseDown={keepFocus}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        zIndex: stack,
        /*
          ~~透明度作用在**整个窗口这一层**（`opacity: s`）~~——作者 09-29：文字的衰减是背景的一半（`floatOpacities`）。整窗一层 opacity
          会乘到所有子元素上，文字没法比窗口更不透明，所以拆开：两个数挂成这一层的 CSS 变量，窗口自己的底色 / 描边 / 投影用带透明度的
          颜色（= s），标签条、卡片顶上那一条、滑条那一行按 `--float-shell`，卡片区和侧栏里的字按 `--float-text`。这一层**不挂 opacity**。
        */
        ["--float-shell" as string]: String(layers.shell),
        ["--float-text" as string]: String(layers.text),
        ["--float-bg-in-text" as string]: String(layers.backgroundInText),
        ["--float-window-shadow" as string]: `rgba(73, 58, 43, ${0.18 * layers.shell})`,
        background: `rgba(255, 255, 255, ${layers.shell})`,
        borderColor: `rgba(219, 208, 194, ${layers.shell})`,
        display: win.minimized ? "none" : undefined,
      }}
      className={`pointer-events-auto absolute flex flex-col rounded-xl border text-(color:--c-38332e) shadow-[0_12px_32px_var(--float-window-shadow)] outline-none transition-[box-shadow] focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)/50 ${
        flashing ? "ring-[3px] ring-(color:--c-d49a3d)/80" : ""
      }`}
    >
      <div
        ref={stripRef}
        data-float-tabstrip=""
        onPointerDown={onStripPointerDown}
        style={{ height: FLOAT_TAB_STRIP_HEIGHT, touchAction: "none", opacity: "var(--float-shell)" }}
        className="flex shrink-0 cursor-grab select-none items-center gap-0.5 rounded-t-xl border-b border-(color:--c-e8e0d6) bg-(color:--c-f4f0ea) px-1.5"
      >
        <StripButton
          label="最小化"
          glyph="minimize"
          onClick={() => updateFloatLayout((current) => minimizeWindow(current, win.id))}
        />
        <StripButton label="关闭窗口" glyph="close" onClick={onCloseWindow} />
        {/*
          标签页多到一排放不下：先一起变窄（见下面每个标签页上那一段），窄到底了就在这一格里横着滚（滚动条藏起来，触控板 / 滚轮照滚），
          当前那个总滚进视野里（上面那个 effect）。「+」和右边那截拖动用的空白不跟着滚，永远在。
        */}
        <div
          ref={tabListRef}
          role="tablist"
          aria-label="标签页"
          className="relative ml-1.5 flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        >
          {win.tabs.map((tab) => {
            const active = tab.id === win.activeTabId;
            const label = labelOf(tab);
            return (
              <div
                key={tab.id}
                data-float-tab={tab.id}
                data-active={active ? "" : undefined}
                data-gone={label.gone ? "" : undefined}
                onPointerDown={(event) => onTabPointerDown(event, tab.id, label.text, label.glyph)}
                style={{ touchAction: "none" }}
                /*
                  一排放不下时标签页一起变窄（同 Chrome）：当前那个最窄 64px，别的最窄 40px；别的那几个窄到 72px 以下就把小叉藏起来，
                  让出来的地方给名字（`@container` + `@min-[72px]:`，量的是这个标签页自己多宽）。再窄就在这一排里横着滚。

                  **放得下时是 150px**：写死宽度（`w-[150px]`，可缩），外面那一排就按 150 × 个数去要地方，不够再一起缩。~~`flex-1 basis-[150px]
                  max-w-[150px]`~~——那一排按内容定宽时不认 basis，量下来标签页永远停在最窄那一档（一个标签页的 288 宽窗口里标签 64px、右边
                  拖动空白 130px），开了卡之后标签名只剩一两个字（F1 e2e 量的）。
                */
                className={`@container flex h-[26px] w-[150px] cursor-default items-center rounded-md pl-2 pr-0.5 text-[12px] ${
                  active
                    ? "min-w-[64px] bg-white text-(color:--c-38332e) shadow-[0_1px_2px_var(--c-r73-58-43-0_14)]"
                    : "min-w-[40px] text-(color:--c-8d8277) hover:bg-white/60"
                }`}
              >
                {/* 类的小图标在名字按钮**外面**：同名的卡（章和它的章纲）靠它分得清；名字按钮里只有名字。 */}
                {label.glyph !== null && (
                  <Glyph name={label.glyph} className={`mr-1 shrink-0 text-[11px] ${label.gone ? "text-(color:--c-cfc5ba)" : "text-(color:--c-a0958a)"}`} />
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  // 变窄之后名字只剩一两个字，悬停看全名（同 Chrome）。
                  title={label.gone ? `${label.text}（已经不在了）` : label.text}
                  onClick={() => updateFloatLayout((current) => activateTab(current, win.id, tab.id))}
                  className={`min-w-0 flex-1 cursor-default truncate text-left ${label.gone ? "text-(color:--c-b7aca1) line-through" : ""}`}
                >
                  {label.text}
                </button>
                <button
                  type="button"
                  data-float-tab-close=""
                  aria-label="关闭标签页"
                  title="关闭标签页"
                  onClick={() => onCloseTab(tab.id)}
                  className={`${active ? "grid" : "hidden @min-[72px]:grid"} h-5 w-5 shrink-0 place-items-center rounded text-[13px] text-(color:--c-a0958a) hover:bg-(color:--c-efe8df) hover:text-(color:--c-5c554e)`}
                >
                  <Glyph name="close" />
                </button>
              </div>
            );
          })}
        </div>
        <StripButton
          label="新标签页"
          glyph="plus"
          onClick={() => updateFloatLayout((current) => addTab(current, win.id))}
        />
        {/*
          整页标签（第三期）：这一页自己那一栏（章树之外那几页的清单）在浮窗里开 / 收——那一页的列表不进左边列表栏。收起时那一页留一条竖条，这一颗挪进竖条最上面
          （`listInStrip`，单子 order-float-strip，`FloatListToggle.tsx`）；协作那一种、这一页已经关了的不出竖条，这一颗照旧在这里。
        */}
        {activeTab.page !== undefined && !listInStrip && <FloatListToggle open={win.sidebarOpen} onToggle={onToggleSidebar} size="tab" />}
        {/* 标签右边那一截空白：按住它拖整个窗口（`onStripPointerDown`）。至少留这么宽，标签页再多也挤不没。 */}
        <div data-float-drag="" aria-hidden="true" className="h-full min-w-7 flex-1" />
      </div>
      {/*
        当前那个标签页：顶上一条（☰ / ← / 类型 / 在主界面打开）、目录侧栏、这一页的卡。侧栏是这个窗口的，不跟着标签页重挂（不给 key）。
        按在这里拖不动窗口。
      */}
      {/*
        整页那一种（第三期）跟着透明度走（作者 11-17「里面也跟着透」，单子 order-float-page-alpha）：这一格是文字那一层（`--float-text`），
        里面每一块的底色 / 描边 / 投影由 `floatAlphaCss.ts` 那几条孪生规则乘上 `--float-bg-in-text`（= s / text），乘出来是 s。
        滑条拉满时两样都不挂：一条孪生规则都对不上，和原来一个像素都不差。
      */}
      <div
        role="tabpanel"
        aria-label={activeLabel.text}
        data-float-body=""
        {...(activeTab.page !== undefined && layers.shell < 1 ? { [FLOAT_ALPHA_ATTR]: "" } : {})}
        style={activeTab.page !== undefined && layers.shell < 1 ? { opacity: "var(--float-text)" } : undefined}
        className="min-h-0 flex-1"
      >
        {activeTab.page !== undefined ? (
          renderPage === undefined ? (
            <div className="grid h-full place-items-center text-[13px] text-(color:--c-8d8277)">这一页已经关了。</div>
          ) : (
            <FloatPagePanel pageId={activeTab.page} renderPage={renderPage} listOpen={win.sidebarOpen} onShowList={onToggleSidebar} width={rect.width} />
          )
        ) : (
        <FloatPanel
          tab={activeTab}
          source={source}
          edit={edit}
          recent={win.recent}
          sidebarOpen={win.sidebarOpen}
          wide={rect.width >= FLOAT_SIDEBAR_BREAKPOINT}
          onToggleSidebar={onToggleSidebar}
          onOpen={(next, gesture) => onOpenCard(activeTab.id, next, gesture)}
          onBack={() => onBack(activeTab.id)}
          onCloseTab={() => onCloseTab(activeTab.id)}
          onReveal={onReveal}
          notes={{ ...folderWriters, createNote: (folderId) => onCreateNote(activeTab.id, folderId) }}
          focusBody={
            focusBody !== null &&
            focusBody.tabId === activeTab.id &&
            activeTab.card !== null &&
            refKey(activeTab.card) === focusBody.key
          }
          onBodyFocused={onBodyFocused}
        />
        )}
      </div>
      <div data-float-slider-row="" style={{ opacity: "var(--float-shell)" }} className="flex h-[26px] shrink-0 items-center justify-end rounded-b-xl pr-4">
        <input
          type="range"
          min={Math.round(FLOAT_MIN_OPACITY * 100)}
          max={100}
          step={5}
          value={percent}
          aria-label="透明度"
          aria-valuetext={`透明度 ${percent}%`}
          title={`透明度 ${percent}%`}
          onChange={(event) =>
            updateFloatLayout((current) => setWindowOpacity(current, win.id, Number(event.target.value) / 100))
          }
          className="h-1 w-[88px] cursor-pointer accent-(color:--c-172c2a)"
        />
      </div>
      {RESIZE_HANDLES.map((handle) => (
        <div
          key={handle.key}
          data-float-resize={handle.key}
          aria-hidden="true"
          onPointerDown={(event) => onResizePointerDown(event, handle.edges, handle.cursor)}
          style={{ cursor: handle.cursor, touchAction: "none" }}
          className={`absolute ${handle.className}`}
        />
      ))}
    </section>
  );
}

/**
 * 在标签条里左右拖时，指针在第几个位置：数一数**别的**标签页里中线在指针左边的有几个。量的是 DOM；量不出来（没排版，jsdom）就
 * 不挪。
 */
function tabIndexAt(strip: HTMLElement | null, draggedId: string, x: number): number | null {
  if (strip === null) return null;
  const others = [...strip.querySelectorAll<HTMLElement>("[data-float-tab]")].filter(
    (chip) => chip.dataset.floatTab !== draggedId,
  );
  const boxes = others.map((chip) => chip.getBoundingClientRect());
  if (boxes.length === 0 || boxes.every((box) => box.width === 0)) return null;
  return boxes.filter((box) => box.left + box.width / 2 < x).length;
}

function StripButton({ label, glyph, onClick }: { label: string; glyph: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] text-(color:--c-8d8277) hover:bg-(color:--c-e9e2d8) hover:text-(color:--c-4d4742)"
    >
      <Glyph name={glyph} />
    </button>
  );
}

/**
 * 浮窗那一项 + 悬停出来的窗口列表（作者第 3 段：「hover 在上面时会弹出 tooltip 显示所有浮窗窗口的情况，参考 windows 的任务栏折叠
 * 显示同一应用的 item」）。
 *
 * **在图标栏左下角那一组里**（作者 11-14 批的左侧导航：「浮窗不再使用圆钮，而是改动到最左侧边栏，放到最左下角。最左下角有：浮窗、设置和更多」）：
 * portal 进 `IconRail` 给的那一格（`FloatLauncherHost`），样子同图标栏别的项。~~常驻那颗圆钮：没拖过时在窗口左下角（作者 10-11）、左栏底下那一排
 * 和协作栏横着盖过来时往上让（`launcherLift`）；能拖（作者 09-29「浮窗的action button也应该像协作的一样能随意拖动」，`useFabDrag`，拖过的那一下
 * 不算点）；列表贴着按钮弹、上面放不下翻到下面（`floatListPlacement`）~~——单子：「圆钮原来会的（点开、悬停弹出全部浮窗的列表）都搬过来；
 * 不再能拖」。没有那一格（单挂 `FloatWindows`）就原地画同一样，不浮、不拖。
 *
 * - 鼠标停上去（键盘 Tab 到它也算）→ 列表出来；鼠标离开这一项和列表 `LIST_CLOSE_DELAY` 之后收起；Esc 收起；点列表外面收起。
 *   列表和这一项之间那道缝是列表自己的 `pl-2`：鼠标从这一项往右挪，一路都在这一格里，不会中途收起。
 * - **点一下 = 开 / 收列表**（给键盘和触控用）。触控的「悬停」不算：那一下紧跟着就是点，算了的话一点就开了又关。
 * - 每一行：`(这个窗口有几个标签页) 当前那个标签页的名字`，后面「最小化」（开着时）/「放大」（最小化了时）和「关闭」。点这一行本身
 *   → 最小化了的先打开，放到最上面、亮一下那一圈。最下面固定一行「新建窗口」。
 * - 行序是建的先后，不跟着上下层变：点一下哪个窗口，列表里的行不跳。
 * - **列表往右弹、底边对齐**：这一项在图标栏左下角，往右是页面、往上有地方长；图标栏不裁它（`IconRail` 那一条不写 `overflow`）。
 * - 列表开着时连这一项一起抬到 `popup`：列表压着浮窗（文件头「层级」）。
 * - **图标栏上同一时间只有一张**（作者 11-21，单子 order-rail-one-popup，`railPopup.ts`）：旁边那几颗的悬停列表弹出来，这张当场收、不等 `LIST_CLOSE_DELAY`；
 *   这张弹出来，那张也当场收。「更多」菜单开着时这张不弹（从菜单里那一行点开的除外）。
 */
function FloatLauncher({
  windows,
  labelOf,
  onReveal,
  onCreate,
  onMinimize,
  onClose,
}: {
  windows: readonly FloatWindow[];
  labelOf: (tab: FloatTab) => TabLabel;
  onReveal: (windowId: string, moveFocus: boolean) => void;
  onCreate: (moveFocus: boolean) => void;
  onMinimize: (windowId: string) => void;
  onClose: (windowId: string) => void;
}) {
  const railHost = useContext(FloatLauncherHost);
  const railPosition = useRailPosition();
  /*
    图标栏放不下、「浮窗」挪进了「更多」（作者 11-17，单子 order-rail-overflow；挂点带 `FLOAT_SLOT_IN_MENU`，挪到「更多」那一格里）：不画自己那颗按钮，
    列表从「更多」里那一行点开（`FLOAT_LIST_OPEN`），照旧往右弹、底边对齐——贴着的是「更多」那一颗。悬停、Esc、点外面收起同原来。
  */
  const inMenu = railHost?.dataset.railFloatSlot === FLOAT_SLOT_IN_MENU;
  const listId = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hovering = useRef(false);
  const quietFocus = useRef(false);
  const closeTimer = useRef<number | null>(null);
  /** 从「更多」里点开时：Esc 收起后焦点还给谁；键盘点开的要把焦点交给列表第一项。 */
  const returnFocus = useRef<(() => void) | null>(null);
  const focusListOnOpen = useRef(false);

  const cancelClose = () => {
    if (closeTimer.current === null) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);
  /**
   * 弹出来（单子 order-rail-one-popup，`railPopup.ts`）：图标栏那几颗的悬停列表开着就当场收，不等它那 250ms；「更多」菜单开着时不弹（菜单留着）——
   * 从「更多」里那一行点开的除外（`fromMenu`：那一下菜单正在收）。
   */
  const openList = (fromMenu = false) => {
    if (!fromMenu && railMenuOpen()) return;
    announceRailPopup("float");
    cancelClose();
    setOpen(true);
  };
  // 悬停列表弹出来、「更多」点开：这张当场收（连离开以后那 250ms 的计时一起）。
  useEffect(
    () =>
      onRailPopup((who) => {
        if (who === "float") return;
        cancelClose();
        setOpen(false);
      }),
    [],
  );

  useEffect(() => {
    if (railHost === null || !inMenu) return;
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<FloatListOpenDetail>).detail;
      returnFocus.current = detail.returnFocus;
      focusListOnOpen.current = detail.keyboard;
      openList(true);
    };
    railHost.addEventListener(FLOAT_LIST_OPEN, onOpen);
    return () => railHost.removeEventListener(FLOAT_LIST_OPEN, onOpen);
  }, [railHost, inMenu]);

  useEffect(() => {
    if (!open || !focusListOnOpen.current) return;
    focusListOnOpen.current = false;
    listRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      if (rootRef.current?.contains(document.activeElement) !== true) return;
      // 焦点在列表里时还给这一项（挪进了「更多」：还给「更多」那一颗）。还给它这一下别又把列表开起来（下面 `onFocus`）。
      quietFocus.current = true;
      if (buttonRef.current !== null) buttonRef.current.focus();
      else returnFocus.current?.();
      quietFocus.current = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  const listBox = (
          <div
            ref={listRef}
            id={listId}
            role="group"
            aria-label="浮窗列表"
            data-float-list=""
            className="w-[264px] rounded-xl border border-(color:--c-dbd0c2) bg-white p-1.5 text-[13px] text-(color:--c-4d4742) shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]"
          >
            {windows.map((win) => {
              const title = labelOf(activeTabOf(win)).text;
              return (
                <div
                  key={win.id}
                  data-float-row={win.id}
                  data-minimized={win.minimized ? "" : undefined}
                  className="flex items-center gap-0.5 rounded-lg hover:bg-(color:--c-f5f1eb)"
                >
                  <button
                    type="button"
                    data-float-row-main=""
                    onClick={(event) => {
                      setOpen(false);
                      // 键盘按的（`detail` 是 0）把焦点交给那个窗口；鼠标点的不挪焦点，作者回正文接着打字。
                      onReveal(win.id, event.detail === 0);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-2 pl-2.5 text-left"
                  >
                    <span data-float-row-count="" className="shrink-0 tabular-nums text-(color:--c-a0958a)">
                      ({win.tabs.length})
                    </span>
                    <span
                      data-float-row-title=""
                      className={`truncate ${win.minimized ? "text-(color:--c-a0958a)" : "text-(color:--c-38332e)"}`}
                    >
                      {title}
                    </span>
                    {win.minimized && <span className="sr-only">（已最小化）</span>}
                  </button>
                  {win.minimized ? (
                    <RowButton label="放大" glyph="restore" onClick={() => onReveal(win.id, false)} />
                  ) : (
                    <RowButton label="最小化" glyph="minimize" onClick={() => onMinimize(win.id)} />
                  )}
                  <RowButton label="关闭" glyph="close" onClick={() => onClose(win.id)} />
                </div>
              );
            })}
            <button
              type="button"
              data-float-new=""
              onClick={(event) => {
                setOpen(false);
                onCreate(event.detail === 0);
              }}
              className={`flex w-full items-center gap-2 rounded-lg border border-dashed border-(color:--c-d8cfc4) px-2.5 py-2 text-left text-(color:--c-8d8277) transition-colors hover:border-(color:--c-c4b5a3) hover:bg-(color:--c-faf7f3) hover:text-(color:--c-5c554e) ${
                windows.length > 0 ? "mt-1" : ""
              }`}
            >
              <Glyph name="plus" className="text-[15px]" />
              新建窗口
            </button>
          </div>
  );
  const body = (
    <div
      ref={rootRef}
      data-float-launcher=""
      data-float-launcher-place={railHost === null ? "inline" : inMenu ? "more" : "rail"}
      className={`relative ${open ? LAYER.popup : ""}`}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = true;
        openList();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType !== "mouse") return;
        hovering.current = false;
        cancelClose();
        closeTimer.current = window.setTimeout(() => {
          closeTimer.current = null;
          setOpen(false);
        }, LIST_CLOSE_DELAY);
      }}
      onFocus={() => {
        if (quietFocus.current) return;
        openList();
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && rootRef.current?.contains(event.relatedTarget) === true) return;
        if (!hovering.current) setOpen(false);
      }}
      onMouseDown={keepFocus}
    >
      {!inMenu && (
      <button
        ref={buttonRef}
        type="button"
        data-float-launcher-button=""
        aria-label="浮窗"
        title="浮窗"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          cancelClose();
          if (open) setOpen(false);
          else openList();
        }}
        className={`${RAIL_ITEM_CLASS} ${RAIL_ITEM_OFF}`}
      >
        <RailItemBody glyph="railWindows" label="浮窗" on={false} />
      </button>
      )}
      {/*
        贴着这一项往窗口里面弹（挪进「更多」时贴着「更多」那一颗）：图标栏在左时往右、底边对齐（这一项在左下角，往上长）；在右镜像往左；在上往下、在下往上，
        右边对齐（那一组在右头）——作者 11-19 图标栏四个位置，`railPopupPlacement`。不在图标栏里（单挂的测试）照原来往右。
      */}
      {open && (
        <div data-float-list-placement="beside" className={`absolute ${railPopupPlacement(railHost === null ? "left" : railPosition)}`}>
          {listBox}
        </div>
      )}
    </div>
  );
  return railHost === null ? body : createPortal(body, railHost);
}

function RowButton({ label, glyph, onClick }: { label: string; glyph: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[15px] text-(color:--c-8d8277) hover:bg-(color:--c-ebe4da) hover:text-(color:--c-4d4742)"
    >
      <Glyph name={glyph} />
    </button>
  );
}
