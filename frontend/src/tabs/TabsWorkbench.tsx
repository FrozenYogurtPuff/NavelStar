import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { fitGroupWidth, getAppearance, setAppearance, useGroupWidth, useSwapKeepLayoutWidth } from "../appearance";
import { cardTitle } from "../cardTemplates";
import { useDeveloperMode } from "../developerMode";
import { useViewportSize } from "../fabDrag";
import { createWindowWith, FLOAT_DRAG_THRESHOLD, fitRect, updateFloatLayout } from "../floatLayout";
import { LAYER } from "../layers";
import { PageMemoryProvider } from "../pageMemory";
import { SessionNavOverride, useSession, type Session } from "../session";
import { Chevron, Glyph } from "../ui";
import { ListColumn, ListColumnGate, ListColumnInFloat } from "../variants/LeftRail";
import { ResizeHandle, TabSwapButton, type GroupWidth } from "../variants/ResizeHandle";
import { FloatListToggle } from "./FloatListToggle";
import { floatFormOf } from "./floatTabs";
import { ListStripView, STRIP_WIDTH, stripItemClass, type StripList } from "./ListStrip";
import { InTabsContext, TabFocusedContext, TabFocusHandoffContext, TabSideContext } from "./inTabs";
import { floatDropRect, followPointer, inTabGroups, setDragChip, setDragGhost, setDropMark, swallowNextClick, tabBarHit, useDragChip, useDragGhost, useDropMark } from "./tabDrag";
import { activeTab, collabTarget, findFloating, fixedGroup, otherSide, pairedGroups, swapGroups, swapWidthPatch, type GroupSide, type Tab, type TabKind } from "./tabModel";
import { applySwapSnapshot, captureFocusSnapshot, captureSwapSnapshot, type FocusSnapshot, type SwapSnapshot } from "./swapAnchor";
import { useThreadTitle } from "../agent/threadTitles";
import { TitleText } from "../agent/TitleText";
import { TAB_GLYPH, tabFullTitle, tabTitle } from "./tabPlaces";
import { useGroupSlotsFlipped, useTabs } from "./TabsProvider";

const viewportNow = () => ({ width: window.innerWidth, height: window.innerHeight });

/**
 * 两组标签页那一整块（作者 11-15 批，单子 order-tabs 第 1、2、4 节；状态在 `TabsProvider.tsx`）：[列表栏（能收起）][左组][分隔线 + 互换钮][右组]。
 * 每组最上面一条标签栏，下面是当前那个标签的页。各页照旧自己画中间那一块、往列表栏 portal 左栏；**不再自己画右边那一栏**（协作是一个标签，
 * `InTabsContext`），也不换位置（左右互换是两组整组对换）。
 */

/**
 * 另一组那一页拿到的会话里另外换掉的几样：正文那一格不往全局登记滚动、不吃全局的「滚回哪」，几样一次性的跳转（跳到正文某一处、live 落地、去改纲目）
 * 只给刚操作的那一组——两组同时开着正文时不互相顶掉、不两边一起跳。
 */
const OTHER_GROUP_PATCH: Partial<Session> = {
  registerManuscriptScroll: () => {},
  manuscriptRestore: null,
  writingTarget: null,
  manuscriptJump: null,
  formalLanding: null,
  outlineTarget: null,
};

const GROUP_LABEL: Record<GroupSide, string> = { left: "左边标签页", right: "右边标签页" };
/** 最小化以后那一条竖条多宽（同侧栏收起后那一条，`ListStrip.tsx`）。 */
export const MINIMIZED_STRIP_WIDTH = STRIP_WIDTH;

/** 侧栏收着时那一条竖条（列表栏那一层调它，`ListColumn` 的 `renderStrip`）：一个不变的函数。 */
const renderListStrip = (list: StripList | null): ReactNode => <ListStripView list={list} />;

export function TabsShell({ listHead, notices, renderPage }: { listHead: ReactNode; notices: ReactNode; renderPage: (tab: Tab) => ReactNode }) {
  const api = useTabs();
  /*
    点 / 打字落在列表栏里（第三期）：刚操作的是浮窗里那一页时，列表栏照旧跟着组（作者定的「点在浮窗里时左边列表栏不跟」），那一刻它画的是那一组那一页的快照——
    按下去先把焦点给列表栏跟的那一组（会话摆回那一页），点击本身照旧走会话那一套（同点另一组，`TabGroupView` 的原生捕获）。
  */
  const apiRef = useRef(api);
  apiRef.current = api;
  useEffect(() => {
    const take = (event: Event) => {
      // 侧栏收着时那一条竖条（`[data-list-strip]`）同列表栏：它画的也是列表栏跟的那一组那一页的。
      if (!(event.target instanceof Element) || event.target.closest("[data-list-column], [data-list-strip]") === null) return;
      const held = apiRef.current;
      if ((held.state.floatFocus ?? null) === null || held.listOwner === null) return;
      held.focus(held.listOwner);
    };
    document.addEventListener("pointerdown", take, true);
    document.addEventListener("focusin", take, true);
    return () => {
      document.removeEventListener("pointerdown", take, true);
      document.removeEventListener("focusin", take, true);
    };
  }, []);
  const main = (
    <div data-main-column="" className="flex min-w-0 flex-1 flex-col">
      {notices}
      <TabGroups renderPage={renderPage} />
    </div>
  );
  /*
    侧栏收着时留一条细竖条（作者 11-21，单子 order-sidebar-strip）：列表栏那一层照挂，收着时画竖条（`renderListStrip`）。~~收着时不套 `ListColumn`、直接摆 `main`~~：
    开收那一下 `main` 前面那一格换了类型、两组整块重挂（`ListColumn` 头上那条）。
  */
  return (
    <InTabsContext.Provider value>
      <ListColumn
        head={listHead}
        collapsed={api.sidebarCollapsed}
        renderStrip={renderListStrip}
        scrollKey={api.listOwner === null ? undefined : `tabs-${api.listOwner}`}
      >
        {main}
      </ListColumn>
      <TabDragGhost />
      <TabDragChip />
    </InTabsContext.Provider>
  );
}

/**
 * 标签拖到中间时那个虚线框：松手后浮窗在哪、多大。头上一行同原型 6「拖标签」：图标 + 名字，右边一句「松手变成浮窗」；这一页不能放进浮窗（设置）就画成「不行」那一档，
 * 那一行写「「设置」不能放进浮窗」。
 */
function TabDragGhost() {
  const ghost = useDragGhost();
  if (ghost === null) return null;
  return (
    <div
      data-tab-drag-ghost=""
      data-allowed={ghost.allowed ? "" : undefined}
      aria-hidden="true"
      style={{ left: ghost.rect.left, top: ghost.rect.top, width: ghost.rect.width, height: ghost.rect.height }}
      className={`pointer-events-none fixed ${LAYER.drag} overflow-hidden rounded-xl border-2 border-dashed ${ghost.allowed ? "border-(color:--c-8b5716)/70 bg-(color:--c-fffdf9)/85" : "border-(color:--c-c4b5a3)/70 bg-(color:--c-f3eee8)/70"}`}
    >
      <div className={`flex h-[36px] items-center gap-1.5 border-b border-(color:--c-ece5db) px-3 text-[12.5px] ${ghost.allowed ? "text-(color:--c-38332e)" : "text-(color:--c-8d8277)"}`}>
        {ghost.glyph !== null && <Glyph name={ghost.glyph} className={`shrink-0 text-[13px] ${ghost.allowed ? "text-(color:--c-8b5716)" : "text-(color:--c-a1968b)"}`} />}
        {ghost.allowed ? (
          <>
            <span className="min-w-0 truncate font-semibold">{ghost.title}</span>
            <span className="ml-auto shrink-0 pl-3 text-[11.5px] text-(color:--c-a1968b)">松手变成浮窗</span>
          </>
        ) : (
          <span className="min-w-0 truncate">{`「${ghost.title}」不能放进浮窗`}</span>
        )}
      </div>
    </div>
  );
}

/** 手上跟着的那个标签（原型 6）：同标签栏上当前那个的样子，带一层阴影；不接指针（底下认的是指针在哪，不是它）。 */
function TabDragChip() {
  const chip = useDragChip();
  if (chip === null) return null;
  return (
    <div
      data-tab-drag-chip=""
      aria-hidden="true"
      style={{ left: chip.left, top: chip.top, width: chip.width }}
      className={`pointer-events-none fixed ${LAYER.drag} flex h-[30px] items-center gap-1.5 rounded-[9px] border border-(color:--c-e4ddd5) bg-(color:--c-fffdf9) pl-2.5 pr-2.5 text-[12.5px] text-(color:--c-38332e) shadow-[0_8px_24px_var(--c-r56-40-20-0_25)]`}
    >
      {chip.glyph !== null && <Glyph name={chip.glyph} className="shrink-0 text-[13px] text-(color:--c-8b5716)" />}
      <span className="min-w-0 flex-1 truncate">{chip.title}</span>
    </div>
  );
}

function TabGroups({ renderPage }: { renderPage: (tab: Tab) => ReactNode }) {
  const api = useTabs();
  const viewport = useViewportSize();
  // 谁定宽（协作窄、页面宽，见 `fixedGroup`）；另一组占剩下的。
  const fixed = fixedGroup(api.state);
  const boxRef = useRef<HTMLDivElement>(null);
  /*
    两组放同一种（都是页面 / 都是协作，`pairedGroups`）：两组的上下限同一套，按两组合起来多宽算（`appearance.ts` 的 `pairedRange`，单子 order-1119-layout-text
    B 第 0 条）——互换前摆得出来的，互换后也摆得出来、换回去回到原样。合起来多宽量这一层（量不出来是 0，照旧按右栏那一套夹）。
  */
  const space = useBoxWidth(boxRef);
  const pairSpace = pairedGroups(api.state) ? space : 0;
  // 只订阅这一个数（不订阅整份外观）：拖故事线那几条线时这一层不动（`story-split.test`「大纲那一层一次都不画」）。
  const fixedWidth = useGroupWidth(fixed?.width ?? "collab", viewport.width, pairSpace);
  /* 摆在左边那一组 `order: 0`、右边那一组 `order: 2`，中间那条线 `order: 1`（`GroupDivider`）：DOM 里谁先谁后见下面。 */
  const styleOf = (side: GroupSide): CSSProperties => {
    const order = side === "left" ? 0 : 2;
    if (api.state[side].minimized) return { width: MINIMIZED_STRIP_WIDTH, flex: "none", order };
    if (fixed !== null && fixed.side === side) return { width: fixedWidth, flex: "none", order };
    return { flex: "1 1 0%", minWidth: 0, order };
  };
  /*
    DOM 里两格的先后**不跟着互换变**（作者 11-19 单子 A 第 6 条「保留状态和显示位置」）：前面那一格（键 `a`）没换过时画左组、换过一次画右组——互换是两组整组对调
    （`swapGroups`），换完它画的还是同一组那几个标签，那一页不卸不挂；画到哪一边靠上面的 `order`。~~两格固定画左组 / 右组~~：一换两格里的标签全换了，整页按标签 id 重挂。
    代价同原来协作栏换位置（`variants/paneSwap.ts`「换的是摆法，不是 DOM 次序」）：换过奇数次以后 Tab 键先走右边那一组再走左边，和眼睛看的先后不一致。
  */
  const first: GroupSide = useGroupSlotsFlipped() ? "right" : "left";
  const keepLayoutWidth = useSwapKeepLayoutWidth();
  const prePointerFocusRef = useRef<FocusSnapshot | null>(null);
  const pendingSwapRef = useRef<SwapSnapshot | null>(null);
  const cancelSettleRef = useRef<(() => void) | null>(null);
  const [swapSeq, setSwapSeq] = useState(0);

  /** 指针按下互换按钮（失焦前）捕获原焦点与选区，避免鼠标点击先令编辑器 blur。 */
  const beforeSwapPointer = () => {
    prePointerFocusRef.current = getAppearance().swapKeepLayoutWidth ? captureFocusSnapshot(boxRef.current) : null;
  };

  useLayoutEffect(() => {
    const snapshot = pendingSwapRef.current;
    if (snapshot === null) return;
    pendingSwapRef.current = null;
    cancelSettleRef.current?.();
    cancelSettleRef.current = applySwapSnapshot(snapshot);
  }, [first, swapSeq]);

  useEffect(() => () => {
    cancelSettleRef.current?.();
    cancelSettleRef.current = null;
  }, []);

  /** 点互换：先量两组此刻画多宽；按「交换区域时不修改布局宽度」决定宽度跟着页面换还是原地保持（`swapWidthPatch`），再对调。同一拍里写，两样一起画。 */
  const swap = (info?: { keyboard?: boolean }) => {
    const box = boxRef.current;
    const keep = getAppearance().swapKeepLayoutWidth;
    cancelSettleRef.current?.();
    cancelSettleRef.current = null;
    if (keep) {
      pendingSwapRef.current = captureSwapSnapshot(box, prePointerFocusRef.current, info?.keyboard === true);
      setSwapSeq((count) => count + 1);
    } else {
      pendingSwapRef.current = null;
    }
    prePointerFocusRef.current = null;
    const widthOf = (side: GroupSide) => box?.querySelector<HTMLElement>(`:scope > [data-tab-group="${side}"]`)?.getBoundingClientRect().width ?? null;
    const left = widthOf("left");
    const right = widthOf("right");
    // 量不出宽（没排版，jsdom）就不动宽度，只对调。
    const rawPatch = left === null || right === null || !(left > 0 && right > 0) ? null : swapWidthPatch(api.state, { left, right }, keep);
    if (rawPatch !== null) {
      if (keep) {
        // 保持宽度模式下对写入的新定宽值做一次合法上下限夹紧（如侧栏收起协作极窄 260 / 正文 1136 超过 70% 时夹到 1008），
        // 保证存盘值合法、不溢出窗口且后续互换稳定可逆。
        const nextPairSpace = pairedGroups(swapGroups(api.state)) ? space : 0;
        const held = getAppearance();
        const clamped =
          "rightWidth" in rawPatch
            ? { rightWidth: fitGroupWidth(held, rawPatch.rightWidth, viewport.width, nextPairSpace) }
            : { rightWidthSwapped: fitGroupWidth(held, rawPatch.rightWidthSwapped, viewport.width, nextPairSpace) };
        setAppearance(clamped);
      } else {
        setAppearance(rawPatch);
      }
    }
    api.swap();
  };
  return (
    <div ref={boxRef} data-tab-groups="" className="relative flex min-h-0 min-w-0 flex-1">
      <TabGroupView key="a" side={first} style={styleOf(first)} renderPage={renderPage} />
      {fixed !== null && (
        <GroupDivider
          key="divider"
          group={{ ...fixed, pairSpace }}
          onSwap={swap}
          onBeforeSwapPointer={beforeSwapPointer}
          keepFocusOnPointer={keepLayoutWidth}
        />
      )}
      <TabGroupView key="b" side={otherSide(first)} style={styleOf(otherSide(first))} renderPage={renderPage} />
    </div>
  );
}

/** 这一格此刻多宽（取整）：挂上那一拍先量一次（画之前），之后跟着 `ResizeObserver`。量不出来（没排版，jsdom）是 0。 */
function useBoxWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null) return;
    const measure = () => setWidth(Math.round(box.getBoundingClientRect().width));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function TabGroupView({ side, style, renderPage }: { side: GroupSide; style: CSSProperties; renderPage: (tab: Tab) => ReactNode }) {
  const api = useTabs();
  const group = api.state[side];
  // 刚操作的是浮窗里那一页时，哪一组都不是刚操作的（第三期）。
  const focused = api.state.focus === side && (api.state.floatFocus ?? null) === null;
  /*
    点 / 打字落在这一组：先变成刚操作的那一组（捕获阶段，点击本身照旧走会话那一套，见 `TabsProvider` 头上「另一组照样画」）。**挂原生的监听**，~~`onPointerDownCapture` /
    `onFocusCapture`~~：协作那一格是 portal 进来的（`CollabDock` 常驻节点被这一组的空位置领走），React 的合成事件顺着 React 那棵树走、不经过这一层，点协作那一格里头
    这一组变不成刚操作的——两组都是对话标签时「点另一组，live 换成另一条」（作者 11-16，单子 order-dual-run）就点不过去。原生的顺着 DOM 走，领进来的节点在这一组里头就算。
  */
  const focusRef = useRef(api.focus);
  focusRef.current = api.focus;
  const boxRef = useRef<HTMLDivElement>(null);
  const minimized = group.minimized;
  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const take = () => focusRef.current(side);
    box.addEventListener("pointerdown", take, true);
    box.addEventListener("focusin", take, true);
    return () => {
      box.removeEventListener("pointerdown", take, true);
      box.removeEventListener("focusin", take, true);
    };
  }, [side, minimized]);
  if (group.minimized) return <MinimizedStrip side={side} style={style} />;
  const tab = activeTab(group);
  return (
    // 不当一个 region：页面上那几块地标（正文、统一侧边栏……）是一页里头的，两组只是装它们的格子；起名的话「页面上几块地标」那几条要多数出两块来。
    <div
      ref={boxRef}
      data-tab-group={side}
      data-tab-focused={focused ? "" : undefined}
      style={style}
      className="relative flex min-h-0 min-w-0 flex-col bg-(color:--c-fffdf9)"
    >
      <TabBar side={side} />
      {/*
        竖着排（`flex-col`）：各页最外那一层宽度是横向拉满（交叉轴），不按里面内容的最小宽度撑——~~横着排~~时各页那一层是主轴上的一项，没写 `min-w-0` 的
        （正文那一页）缩不到比内容窄，协作那一格拉到 70% 时正文那一列卡在 392 宽、糊不上（e2e squeeze-notice，F1 @940c88e）。原来各页也是挂在竖排的那一层里。
      */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {tab === null ? <EmptyGroup side={side} /> : <TabBody tab={tab} side={side} focused={focused} renderPage={renderPage} />}
      </div>
    </div>
  );
}

/**
 * 一个标签那一页。`memo`：拖两组中间那条线时上面那几层每一帧都重画（宽变了），这一页不跟着画——同原来拖协作栏宽时正文不重画
 * （`appearance.ts` 的 `usePanesSwapped` 头上、e2e `beat-label-remeasure`「拖一次只量个位数趟」）。会话、标签状态变了照样画（订阅的是 context）。
 */
const TabBody = memo(function TabBodyView({ tab, side, focused, renderPage }: { tab: Tab; side: GroupSide; focused: boolean; renderPage: (tab: Tab) => ReactNode }) {
  const api = useTabs();
  /*
    协作不带导航（跟着会话那一份走）；跟着会话的那一页（`listOwner`：刚操作的那一组是一页就是它，那一组当前是协作就是另一组那一页——会话本来就跟着它，
    `TabsProvider` 开书那一下、「会话 → 标签」都这么认）用会话那一份；其余换成它那个标签的快照、一次性的跳转不给（`OTHER_GROUP_PATCH`）。
    ~~刚操作的那一组用会话那一份~~：作者点一下「协作」那个标签（焦点到协作那一组），正文那一页就成了「另一组」，回复里点「第3章第 5 段」那一跳被拿掉、
    正文不动——main 上好好的（TABS-1-FIX5，CONTROL 11-16）。第二期起在协作里发一句、进一条对话、点协作那一格里头都会把焦点给协作那一组，更常碰到
    （e2e handoff-dialog「点要照应的前文那一处」，第二期全量 @980cf00，fe-tabs 6a79f85）。
  */
  /*
    第三期起认 `sessionTab`（~~`api.listOwner === side`~~）：刚操作的是浮窗里那一页时会话跟它走，列表栏那一组这一页也套自己的快照（它画的不再是会话那一份）。
  */
  const nav = tab.kind === "collab" || api.sessionTab === tab.id ? null : api.navOf(tab);
  const focusHandoff = api.focusHandoff;
  const takesFocus = useCallback(() => focusHandoff(tab.id), [focusHandoff, tab.id]);
  const page = (
    <PageMemoryProvider key={tab.id} memory={api.memoryOf(tab.id)}>
      {renderPage(tab)}
    </PageMemoryProvider>
  );
  return (
    <SessionNavOverride nav={nav} patch={nav === null ? undefined : OTHER_GROUP_PATCH}>
      <TabFocusedContext.Provider value={focused}>
        <TabSideContext.Provider value={side}>
          <TabFocusHandoffContext.Provider value={takesFocus}>
            {/*
              是不是列表栏的主人：同一个元素、只换值（~~`page` / `<ListColumnOff>{page}</ListColumnOff>` 两种~~：换主人那一下整页重挂，`ListColumnGate`）。侧栏收着时主人照旧是它，
              外面那一份是竖条的（这一页交条目清单，`LeftRail` 的 `strip`）——~~`&& !api.sidebarCollapsed`~~。
            */}
            <ListColumnGate on={api.listOwner === side}>{page}</ListColumnGate>
          </TabFocusHandoffContext.Provider>
        </TabSideContext.Provider>
      </TabFocusedContext.Provider>
    </SessionNavOverride>
  );
});

/*
  标签最窄多宽（作者 11-22，单子 order-tab-overflow 口径 1「最窄留图标 + 两三个字」）：100（~~112~~：不带章号的标签写得下四个字，比要的多一个字；1440 宽时左组标签栏
  800 宽，112 画得下 5 个、100 画得下 6 个；右组缺省 400 宽，两种都是 2 个）。100 是「页面名字整个写得下」的最窄：各种页面的名字（新对话、故事线、设定卡、时间轴……）最长三个字，
  图标 + 三个字 + × 真浏览器里量是 98.5；再窄「新对话」就成了「新…」，几个协作标签分不出来。正文那一种前面多一个章号（一位数章号加空隙约一个字宽），挤到最窄时章名比页面名
  少写一个字（悬停看全名，同原来）；挤不到最窄时照名字的宽画（11-23 量过「3 青绫纸」111）。
*/
const CHIP_MIN = 100;
/** 右头「⌄」那一颗多宽：一个都没藏时照原来（28，只有 ⌄）；藏了几个时带上数（「⌄ 3」），宽 40。两档都是定数：算画几个时要知道「藏了以后」它多宽，不能先画了再量。 */
const LIST_BUTTON_WIDTH = { plain: 28, counted: 40 } as const;
const cssPx = (value: string) => Number.parseFloat(value) || 0;

/**
 * 标签栏画得下几个标签（`null` = 都画得下）。`room` 是标签那一排能用的宽（整条栏减掉两头的空、最小化、[+]、标签那一排自己两头的空；「⌄」那一颗在这里减，
 * 它带不带数宽度不一样）。都画得下就全画、「⌄」不带数；画不下就按「⌄」带着数的宽算，至少一个（当前那个一直在）。
 */
function chipsThatFit(count: number, room: number, gap: number): number | null {
  const need = (n: number) => n * CHIP_MIN + Math.max(0, n - 1) * gap;
  if (count === 0 || need(count) <= room - LIST_BUTTON_WIDTH.plain) return null;
  return Math.max(1, Math.floor((room - LIST_BUTTON_WIDTH.counted + gap) / (CHIP_MIN + gap)));
}

/**
 * 标签栏里画哪几个（单子 order-tab-overflow 口径 2、3）：画得下 `fit` 个就画前 `fit` 个；当前那个排在后面那一截时，它顶掉第 `fit` 个（先后照旧，藏的是它前后那几个）。
 * 没画的那几个（`hidden`）进右头「⌄」。
 */
function tabsInBar(tabs: readonly Tab[], active: string | null, fit: number | null): { shown: Tab[]; hidden: Tab[] } {
  if (fit === null || fit >= tabs.length) return { shown: [...tabs], hidden: [] };
  const at = tabs.findIndex((one) => one.id === active);
  const shown = at < fit ? tabs.slice(0, fit) : [...tabs.slice(0, fit - 1), tabs[at]];
  const drawn = new Set(shown.map((one) => one.id));
  return { shown, hidden: tabs.filter((one) => !drawn.has(one.id)) };
}

/**
 * 标签栏（单子第 2 节）：左组最左、右组最右一颗最小化；中间一个个标签（图标 + 名字 + ×），开多了先变窄（最窄 `CHIP_MIN`），最窄也放不下时排在后面的不画、挪进右头「⌄ N」，
 * 当前那个一直在（作者 11-22，单子 order-tab-overflow；~~放不下时横着滚~~：作者那里滚动条照样画出来、占了高度把标签往上顶，上沿像被切掉）。
 */
function TabBar({ side }: { side: GroupSide }) {
  const api = useTabs();
  const group = api.state[side];
  const barRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const padded = !(api.state.left.minimized || api.state.right.minimized);
  /*
    画得下几个：量整条栏多宽、减掉别的几样（量出来的，`data-tab-bar-fixed`），换算成个数——不量标签自己（一个个缩着、宽度跟着名字变），也不量「⌄」（它带不带数宽度不同，
    用定数）。开关几个标签、另一组最小化（这一条两头的空变了）、窗口 / 分隔线拖宽拖窄（`ResizeObserver`）都重算。量不出来（没排版，jsdom）就全画；不调 `getBoundingClientRect`
    （常驻的这一条会混进别处数「量过谁」的探针里，`volumes.test`）。
  */
  const [fit, setFit] = useState<number | null>(null);
  const count = group.tabs.length;
  useLayoutEffect(() => {
    const bar = barRef.current;
    const list = listRef.current;
    if (bar === null || list === null) return;
    const measure = () => {
      const width = bar.clientWidth;
      if (width === 0) {
        setFit(null);
        return;
      }
      const barStyle = getComputedStyle(bar);
      const listStyle = getComputedStyle(list);
      const fixed = [...bar.querySelectorAll<HTMLElement>(":scope > [data-tab-bar-fixed]")].reduce((sum, one) => sum + one.offsetWidth, 0);
      // 减 1：clientWidth / offsetWidth 是取整的，差半个像素也别让最后一个顶出去。
      const room =
        width - cssPx(barStyle.paddingLeft) - cssPx(barStyle.paddingRight) - fixed - cssPx(listStyle.paddingLeft) - cssPx(listStyle.paddingRight) - 1;
      setFit(chipsThatFit(count, room, cssPx(listStyle.columnGap)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [count, padded]);
  const { shown, hidden } = tabsInBar(group.tabs, group.active, fit);
  /*
    收起这一组那一颗：原型那颗「侧边面板」线条图标（作者 11-16「原来原型里面标签页的折叠按钮很好看，现在改成最小化按钮不好看了，请改回去」，order-tabs2-fixups ③F；
    ~~「−」~~）。28 见方圆角、悬停半透明白底，同原型 `.tbtn`；竖着居中在标签那一排里。读屏名照旧（「最小化左边标签栏」）。
  */
  const minimize = (
    <div data-tab-bar-fixed="" className="flex shrink-0 items-center px-1">
      <button
        type="button"
        data-tab-minimize={side}
        aria-label={side === "left" ? "最小化左边标签栏" : "最小化右边标签栏"}
        title="最小化这一栏"
        disabled={api.state[side === "left" ? "right" : "left"].minimized}
        onClick={() => api.minimize(side)}
        className="grid h-7 w-7 place-items-center rounded-[7px] text-[15px] text-(color:--c-81766d) transition hover:bg-(color:--c-fffdf9)/60 hover:text-(color:--c-514840) disabled:cursor-not-allowed disabled:opacity-30"
      >
        <Glyph name={side === "left" ? "groupFoldLeft" : "groupFoldRight"} />
      </button>
    </div>
  );
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** 拖着一个标签（这一组、另一组、浮窗里的）指在这一条栏上：插在哪画一道金色竖线（第三期，`tabDrag.ts`）。 */
  const markX = useDropMark(side);
  /*
    ~~当前那个标签横着滚进视野（自己算 `scrollLeft`）~~：标签栏不再横着滚（作者 11-22），当前那个一直画在栏里（`tabsInBar`）。
  */
  return (
    /*
      两组中间那颗互换钮（24 宽、骑在分隔线上）左右各伸出 12：两组都展开时，标签栏靠里那一边各让出 12，钮不压着「⌄」和右组第一个标签（截图 1、6 看到压着）。
    */
    <div
      ref={barRef}
      data-tab-bar={side}
      className={`relative flex h-9 shrink-0 items-stretch bg-(color:--c-f3eee8) ${padded ? (side === "left" ? "pr-3" : "pl-3") : ""}`}
    >
      {/*
        底下那条线（~~整条栏的 `border-b`~~）：画成垫在标签底下的一道，当前那个标签白底盖住它、和下面那一页连成一片（同原型 `.tab.on::after`）；别的标签自己带一道底边。
        线在 `tablist` 外面：那一层裁着（`overflow-hidden`，~~横着滚的 `overflow-x-auto`~~，连带竖着也裁），标签往下探一像素会被裁掉。
      */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-(color:--c-e4ddd5)" />
      {/* ~~侧栏收起时「展开侧栏」在最左那一组标签栏的最左头、折叠按钮左边（作者 11-20，单子 F 第 2 条）~~：作者 11-21 起收起后留一条竖条，「展开侧栏」在那一条最上面（`ListStrip.tsx`）。 */}
      {side === "left" && minimize}
      {/*
        标签之间要分得开（作者 11-16「标签页之间应该有分隔，现在看着都混到一起了」，order-tabs2-fixups ③G；~~一个挨一个、只隔一道浅竖线~~）：照原型，每个标签自己一块（上面两角圆、
        自己的底色和边），相邻之间空 3px，贴着底下那条线；当前那个白底、盖住底线；悬停浅一档。开多了变窄也照样一个个分得开。
      */}
      {/*
        ~~`flex-1`~~：按标签多宽就多宽（开多了照旧缩——`min-w-0`），后面紧跟 [+]（作者 11-19「标签页栏添加 [+] 按钮」，单子 D 第 5 条「每一组标签栏最后加一个 [+]」：
        同浏览器，挨着最后一个标签），再后面一块空白把「⌄」和收起那一颗推到头。落点算的是整条栏（`tabBarHit`），这一块变窄不影响拖。
        只画 `shown` 那几个（~~全画、放不下横着滚~~）；`data-tab-order` 是它在这一组里排第几（藏了几个以后，栏里第几个 ≠ 这一组里第几个，拖过来插在哪按这个算，`tabBarHit`）。
      */}
      <div ref={listRef} role="tablist" aria-label={`${GROUP_LABEL[side]}的标签`} className="relative flex min-w-0 items-end gap-[3px] overflow-hidden px-1">
        {shown.map((tab) => (
          <TabChip
            key={tab.id}
            tab={tab}
            side={side}
            order={group.tabs.indexOf(tab)}
            active={tab.id === group.active}
            onMenu={(x, y) => setMenu({ id: tab.id, x, y })}
          />
        ))}
      </div>
      <NewTabButton side={side} />
      <div aria-hidden="true" className="min-w-0 flex-1" />
      {group.tabs.length > 0 && <TabListButton side={side} hidden={hidden} />}
      {side === "right" && minimize}
      {markX !== null && (
        <div data-tab-drop-mark="" aria-hidden="true" style={{ left: markX - 1 }} className="pointer-events-none absolute bottom-0 top-[5px] z-[2] w-[3px] rounded-full bg-(color:--c-c8901f)" />
      )}
      {menu !== null && <TabMenu side={side} id={menu.id} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** 点外面 / 按 Esc 收起（「⌄」列表、右键菜单）。 */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (ref.current !== null && event.target instanceof Node && ref.current.contains(event.target)) return;
      close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

/**
 * 右头那颗「⌄」（单子第 2 节「开多了……右头一个「⌄」列出这一组全部标签、点了切过去」）。标签栏里没画下的（`hidden`，作者 11-22 单子 order-tab-overflow）：
 * 钮上带个数（「⌄ 3」，一个都没藏时照原来只有 ⌄）；点开照旧列全部，先列栏里画着的、一道线下面是没画的那几个（各自照这一组的先后）——藏着的正是点开它要找的，
 * 不淡（~~淡一档~~），分开放、一眼看得出哪几个在栏里看不见。
 */
function TabListButton({ side, hidden }: { side: GroupSide; hidden: readonly Tab[] }) {
  const api = useTabs();
  const session = useSession();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const group = api.state[side];
  const away = new Set(hidden.map((one) => one.id));
  const listed = hidden.length === 0 ? group.tabs : [...group.tabs.filter((one) => !away.has(one.id)), ...hidden];
  return (
    <div ref={ref} className="relative flex shrink-0">
      <button
        type="button"
        data-tab-list={side}
        data-tab-hidden-count={hidden.length}
        aria-label={hidden.length === 0 ? "列出这一栏全部标签" : `列出这一栏全部标签（${hidden.length} 个未显示）`}
        aria-expanded={open}
        title={hidden.length === 0 ? "全部标签" : `全部标签（${hidden.length} 个未显示）`}
        onClick={() => setOpen((was) => !was)}
        style={{ width: hidden.length === 0 ? LIST_BUTTON_WIDTH.plain : LIST_BUTTON_WIDTH.counted }}
        className="flex items-center justify-center gap-0.5 text-(color:--c-8d8277) transition hover:bg-(color:--c-ebe4da) hover:text-(color:--c-514840)"
      >
        <Chevron open={open} />
        {hidden.length > 0 && <span className="text-[11.5px] tabular-nums leading-none">{hidden.length}</span>}
      </button>
      {open && (
        <div role="menu" aria-label="这一栏全部标签" className={`absolute right-0 top-full mt-1 ${LAYER.popup} max-h-[60vh] w-64 overflow-y-auto rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl`}>
          {listed.map((tab) => {
            const full = tabFullTitle(session.planWork, tab);
            const active = tab.id === group.active;
            const first = tab.id === hidden[0]?.id;
            return (
              <Fragment key={tab.id}>
                {first && <div role="separator" data-tab-hidden-line="" className="mx-1.5 my-1 h-px bg-(color:--c-e4ddd5)" />}
                <button
                  type="button"
                  role="menuitem"
                  data-tab-id={tab.id}
                  data-tab-hidden={away.has(tab.id) ? "" : undefined}
                  onClick={() => {
                    setOpen(false);
                    api.activate(side, tab.id);
                  }}
                  className={`flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition hover:bg-(color:--c-f2ede5) ${active ? "text-(color:--c-8b5716)" : "text-(color:--c-514840)"}`}
                >
                  <Glyph name={TAB_GLYPH[tab.kind]} className="shrink-0 text-[13px] text-(color:--c-9b9086)" />
                  <span className="min-w-0 flex-1 truncate">{full}</span>
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * 标签栏 [+] 那个下拉（作者 11-19：「标签页栏添加 [+] 按钮，点击时有个简单的dropdown栏可选是添加正文、故事线、大纲、时间轴还是…，总之有个简单的列表，列表也按照现在的section
 * 分别有个简单的分隔。点击后新建页面。」单子 order-1119-layout-text D 第 5 条）：按图标栏的分段，段和段之间一条分隔线。名字、图标同图标栏那一颗。
 */
const NEW_TAB_SECTIONS: readonly (readonly { kind: TabKind; label: string }[])[] = [
  [{ kind: "write", label: "正文" }],
  [
    { kind: "tree", label: "故事线" },
    { kind: "volumes", label: "大纲" },
    { kind: "timeline", label: "时间轴" },
    { kind: "chronology", label: "时序图" },
  ],
  [
    { kind: "setting", label: "设定卡" },
    { kind: "material", label: "参考资料" },
  ],
  [{ kind: "collab", label: "协作" }],
  [
    { kind: "history", label: "历史" },
    { kind: "settings", label: "设置" },
    { kind: "debug", label: "调试" },
  ],
];
const NEW_TAB_MENU_WIDTH = 176;

/**
 * 每一组标签栏最后那颗 [+]（单子 D 第 5 条）：点了一个小下拉，点一项在这一组新开那一页（开着也照开，`TabsApi.newTab`）。挨着最后一个标签（开多了藏进「⌄」的那几个不画，它跟着画着的最后一个）。
 * 下拉挂成 `fixed`、贴着这一颗往下弹、夹在窗口里（右组那一颗靠窗口右边）。调试那一项只在开发者模式开着时有（同图标栏）。键盘：↑ / ↓ 换项，回车开，Esc 收。
 */
function NewTabButton({ side }: { side: GroupSide }) {
  const api = useTabs();
  const developer = useDeveloperMode();
  const [open, setOpen] = useState<{ keyboard: boolean } | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const ref = useDismiss(open !== null, close);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (open === null || button === null || menu === null) {
      setAt(null);
      return;
    }
    const box = button.getBoundingClientRect();
    const left = Math.min(Math.max(8, box.left), Math.max(8, window.innerWidth - NEW_TAB_MENU_WIDTH - 8));
    const top = Math.min(box.bottom + 4, Math.max(8, window.innerHeight - 8 - menu.offsetHeight));
    setAt({ left, top });
  }, [open]);
  // 键盘点开的：摆好（看得见）以后焦点给第一项（摆好之前 `visibility: hidden`，真浏览器里拿不到焦点）。
  const placed = at !== null;
  const byKeyboard = open?.keyboard === true;
  useEffect(() => {
    if (placed && byKeyboard) menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [placed, byKeyboard]);
  const sections = NEW_TAB_SECTIONS.map((items) => items.filter((item) => item.kind !== "debug" || developer)).filter((items) => items.length > 0);
  const move = (event: ReactKeyboardEvent<HTMLButtonElement>, delta: 1 | -1) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
    event.preventDefault();
    const index = items.indexOf(event.currentTarget);
    items[(index + delta + items.length) % items.length]?.focus({ preventScroll: true });
  };
  return (
    <div ref={ref} data-tab-bar-fixed="" className="relative flex shrink-0 items-center pl-0.5 pr-1">
      {/* 挨着最后一个标签：28 见方圆角、悬停半透明白底，同这一条栏上收起那一颗。 */}
      <button
        ref={buttonRef}
        type="button"
        data-tab-new={side}
        aria-label="新建标签页"
        aria-haspopup="menu"
        aria-expanded={open !== null}
        title="新建标签页"
        onClick={(event) => setOpen((was) => (was === null ? { keyboard: event.detail === 0 } : null))}
        className={`grid h-7 w-7 place-items-center rounded-[7px] text-[15px] text-(color:--c-81766d) transition hover:bg-(color:--c-fffdf9)/60 hover:text-(color:--c-514840) ${open !== null ? "bg-(color:--c-fffdf9)/60 text-(color:--c-514840)" : ""}`}
      >
        <Glyph name="plus" />
      </button>
      {open !== null && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="新建标签页"
          data-tab-new-menu={side}
          style={{ left: at?.left ?? 0, top: at?.top ?? 0, width: NEW_TAB_MENU_WIDTH, visibility: at === null ? "hidden" : undefined }}
          className={`fixed ${LAYER.popup} rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl`}
        >
          {sections.map((items, index) => (
            <div key={items[0].kind} role="group" data-tab-new-section="">
              {index > 0 && <div role="separator" className="mx-1.5 my-1 h-px bg-(color:--c-e4ddd5)" />}
              {items.map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  role="menuitem"
                  data-tab-new-kind={item.kind}
                  onClick={() => {
                    setOpen(null);
                    api.newTab(item.kind, side);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") move(event, 1);
                    else if (event.key === "ArrowUp") move(event, -1);
                  }}
                  className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-(color:--c-514840) outline-none transition hover:bg-(color:--c-f2ede5) focus-visible:bg-(color:--c-f2ede5)"
                >
                  <Glyph name={TAB_GLYPH[item.kind]} className="shrink-0 text-[13px] text-(color:--c-9b9086)" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 右键菜单（单子第 2 节「关闭 / 关闭其他 / 关闭右侧」）：摆在鼠标那一处。 */
function TabMenu({ side, id, x, y, onClose }: { side: GroupSide; id: string; x: number; y: number; onClose: () => void }) {
  const api = useTabs();
  const ref = useDismiss(true, onClose);
  const item = (label: string, act: () => void) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => {
        onClose();
        act();
      }}
      className="block w-full rounded-lg px-3 py-1.5 text-left text-[13px] text-(color:--c-514840) transition hover:bg-(color:--c-f2ede5)"
    >
      {label}
    </button>
  );
  return (
    <div ref={ref} role="menu" aria-label="标签菜单" style={{ left: x, top: y }} className={`fixed ${LAYER.popup} w-36 rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl`}>
      {item("关闭", () => api.close(side, id))}
      {item("关闭其他", () => api.closeOthers(side, id))}
      {item("关闭右侧", () => api.closeRight(side, id))}
    </div>
  );
}

function TabChip({ tab, side, order, active, onMenu }: { tab: Tab; side: GroupSide; order: number; active: boolean; onMenu: (x: number, y: number) => void }) {
  const api = useTabs();
  const session = useSession();
  /*
    协作对话那个标签写 AI 起的标题（作者 11-18，单子 order-ai-thread-title fe 第 2 条）：读这一页那一份（`threadTitles.ts`），标题一变当场换——同一条对话在哪个组、
    浮窗里都是这一份；AI 真换了的那一下标签上那几个字先糊后打字（`TitleText`），× 不糊。没有标题照旧写标签记着的那一句（第一句）。
  */
  const thread = collabTarget(tab);
  const { title: aiTitle, change: titleChange } = useThreadTitle(thread?.kind === "thread" ? thread.threadId : null);
  const shown = aiTitle !== null && aiTitle.trim() !== "" ? { ...tab, label: aiTitle } : tab;
  const { number, name } = tabTitle(session.planWork, shown);
  const full = tabFullTitle(session.planWork, shown);
  const [dragging, setDragging] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  // 拖到一半这个标签没了（别处关掉了它）：停下、竖线和虚线框收掉。
  useEffect(
    () => () => {
      if (stopRef.current === null) return;
      stopRef.current();
      setDropMark(null);
      setDragGhost(null);
      setDragChip(null);
    },
    [],
  );
  /*
    拖（第三期，单子第 6 节；作者 11-16「全部都做、设置不做」）：按住挪过 `FLOAT_DRAG_THRESHOLD` 才算拖（点一下照旧是切过去）。拖的时候——
    - 指在一条标签栏上：那一栏插在哪画金色竖线，松手挪过去（本组是排序，另一组是跨组；`moveTabTo`）。
    - 指在中间（两组那一块里、不在标签栏上）：一个虚线框说「松手浮窗在这里」，松手变浮窗——正文那一章、一张设定卡、一份参考资料开成那张卡（作者定的「正文用现有章卡」），
      这个标签关掉；别的整页挪进浮窗（同一个标签，`floatOutTab`）。设置不行（虚线框画成「不行」那一档，松手什么都不变）。
    - 指在别处（图标栏、列表栏）、按 Esc：松手什么都不变。
    拖起来以后手上跟着这个标签（原型 6），原位留一个淡的虚线占位。
    按下去不切（~~按下就切~~）：只是拖的话眼前这一页不换，拖到中间时那一页就停在原处。
  */
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button") !== null)) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const box = event.currentTarget.getBoundingClientRect();
    const grab = { x: startX - box.left, y: startY - box.top, width: box.width };
    const glyph = TAB_GLYPH[tab.kind];
    const form = floatFormOf(tab);
    let started = false;
    stopRef.current?.();
    stopRef.current = followPointer(event.pointerId, "", {
      move: (move) => {
        if (!started) {
          if (Math.hypot(move.clientX - startX, move.clientY - startY) < FLOAT_DRAG_THRESHOLD) return;
          started = true;
          setDragging(true);
        }
        const hit = tabBarHit(move.clientX, move.clientY, tab.id);
        setDropMark(hit);
        const middle = hit === null && inTabGroups(move.clientX, move.clientY);
        setDragGhost(
          middle ? { rect: fitRect(floatDropRect(move.clientX, move.clientY, form.kind === "page", viewportNow()), viewportNow()), title: full, glyph, allowed: form.kind !== "none" } : null,
        );
        setDragChip({ left: move.clientX - grab.x, top: move.clientY - grab.y, width: grab.width, title: full, glyph });
        document.body.style.cursor = middle && form.kind === "none" ? "not-allowed" : "grabbing";
      },
      end: (end, cancelled) => {
        stopRef.current = null;
        setDropMark(null);
        setDragGhost(null);
        setDragChip(null);
        if (!started) return;
        setDragging(false);
        swallowNextClick();
        if (cancelled || end === null) return;
        const hit = tabBarHit(end.clientX, end.clientY, tab.id);
        if (hit !== null) {
          api.moveTab(side, tab.id, hit.side, hit.index);
          return;
        }
        if (!inTabGroups(end.clientX, end.clientY) || form.kind === "none") return;
        const rect = floatDropRect(end.clientX, end.clientY, form.kind === "page", viewportNow());
        if (form.kind === "card") {
          const title = cardTitle(session.planWork, form.card) ?? full;
          updateFloatLayout((layout) => createWindowWith(layout, rect, viewportNow(), { card: form.card, title }).layout);
          api.close(side, tab.id);
          return;
        }
        // 浮窗那一边先装好（装着这个标签的标签页），再把标签挪进浮窗：两边一起变，中间没有一拍是对不上的。
        updateFloatLayout((layout) => createWindowWith(layout, rect, viewportNow(), { card: null, title: full, page: tab.id }).layout);
        api.floatOut(side, tab.id);
      },
    });
  };
  return (
    <div
      role="tab"
      data-tab-id={tab.id}
      data-tab-kind={tab.kind}
      data-tab-order={order}
      data-dragging={dragging ? "" : undefined}
      onPointerDown={onPointerDown}
      aria-selected={active}
      aria-label={full}
      title={full}
      tabIndex={active ? 0 : -1}
      style={{ minWidth: CHIP_MIN }}
      onClick={() => api.activate(side, tab.id)}
      onContextMenu={(event: ReactMouseEvent) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      onAuxClick={(event: ReactMouseEvent) => {
        // 鼠标中键关（单子第 2 节）。
        if (event.button !== 1) return;
        event.preventDefault();
        api.close(side, tab.id);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          api.activate(side, tab.id);
        }
      }}
      // 最窄 `CHIP_MIN`（100，~~112~~，~~72~~：开到 8 个章名就只剩一个字，截图 1；理由在 `CHIP_MIN` 那里）；再多就挪进「⌄」（作者 11-22，~~再多就横着滚~~）。
      // 一块一块（③G，见标签栏那一段）：高 30、上面两角圆 8；当前那个白底、边框、盖住底线（z 高一层、没有底边）；别的浅底、带底边，悬停再浅一档。~~`border-r` 一道浅竖线~~。
      className={`group/tab relative flex h-[30px] max-w-[200px] shrink cursor-pointer touch-none items-center gap-1.5 rounded-t-[8px] border border-(color:--c-e4ddd5) pl-2.5 pr-1 text-[12.5px] outline-none transition focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(color:--c-c59a62) ${
        active ? "z-[1] border-b-transparent bg-(color:--c-fffdf9) text-(color:--c-38332e)" : "bg-(color:--c-f9f5ef) text-(color:--c-7d7268) hover:bg-(color:--c-fffdf9)/70 hover:text-(color:--c-514840)"
      } ${dragging ? "border-dashed opacity-[0.35]" : ""}`}
    >
      <Glyph name={TAB_GLYPH[tab.kind]} className="shrink-0 text-[13px] text-(color:--c-8d8277)" />
      {number !== "" && <span className="shrink-0 tabular-nums text-(color:--c-8d8277)">{number}</span>}
      <TitleText data-tab-name="" text={name} change={titleChange} className="min-w-0 flex-1 truncate" />
      <button
        type="button"
        aria-label={`关闭「${full}」`}
        title="关闭"
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          api.close(side, tab.id);
        }}
        className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[13px] leading-none text-(color:--c-978c82) transition hover:bg-(color:--c-ebe4da) hover:text-(color:--c-514840) ${
          active ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100"
        }`}
      >
        ×
      </button>
    </div>
  );
}

/** 最小化以后那一条竖条（单子第 2 节）：最上面「还原」，下面每个标签「图标 + 首字」（正文是图标 + 章号），当前那个高亮，悬停看全名。 */
function MinimizedStrip({ side, style }: { side: GroupSide; style: CSSProperties }) {
  const api = useTabs();
  const session = useSession();
  const group = api.state[side];
  return (
    <div
      data-tab-group={side}
      data-tab-minimized=""
      style={style}
      className={`flex min-h-0 flex-col items-center gap-1 bg-(color:--c-f3eee8) py-1.5 ${side === "right" ? "border-l" : "border-r"} border-(color:--c-e4ddd5)`}
    >
      {/* ~~最左那一组最小化着、侧栏也收着：「展开侧栏」在这一条最上面~~：侧栏收着时它在侧栏那一条竖条最上面（作者 11-21，`ListStrip.tsx`），两条并排、这一条只管标签。 */}
      <button
        type="button"
        data-tab-restore={side}
        aria-label={side === "left" ? "还原左边标签栏" : "还原右边标签栏"}
        title="还原"
        onClick={() => api.restore(side)}
        className="grid h-8 w-8 place-items-center rounded-[7px] text-[15px] text-(color:--c-7d7268) transition hover:bg-(color:--c-ebe4da) hover:text-(color:--c-38332e)"
      >
        {/* 原型那颗（③F，`proto-tabs.mjs` 的 `maxR`；左边那一条是它翻过来）：~~`restore` 那个字符~~。 */}
        <Glyph name={side === "left" ? "groupUnfoldLeft" : "groupUnfoldRight"} />
      </button>
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {group.tabs.map((tab) => {
          const { number, name } = tabTitle(session.planWork, tab);
          const full = tabFullTitle(session.planWork, tab);
          const mark = tab.kind === "write" && number !== "" ? number : Array.from(name)[0] ?? "";
          const active = tab.id === group.active;
          return (
            <button
              key={tab.id}
              type="button"
              data-tab-id={tab.id}
              aria-label={full}
              aria-current={active ? "true" : undefined}
              title={full}
              onClick={() => api.restore(side, tab.id)}
              // 同侧栏收起后那一条竖条里一颗（`ListStrip.tsx` 的 `stripItemClass`），两条一身皮。
              className={stripItemClass(active)}
            >
              <Glyph name={TAB_GLYPH[tab.kind]} className="text-[13px]" />
              <span className="max-w-full truncate tabular-nums">{mark}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 两组中间那条分隔线（单子第 2 节）：拖它调右组宽度（照旧记住），顶上那颗互换钮常驻、不用悬停。 */
function GroupDivider({
  group,
  onSwap,
  onBeforeSwapPointer,
  keepFocusOnPointer,
}: {
  group: GroupWidth;
  onSwap: (info: { keyboard: boolean }) => void;
  onBeforeSwapPointer: () => void;
  keepFocusOnPointer: boolean;
}) {
  return (
    /*
      分界那一根线**不占宽**（`w-0`），画成一根 1px 的线压在定宽那一组靠里的那一边上：页面那一组和原来正文那一列一样宽（窗口 − 图标栏 − 列表栏 − 协作那一格），
      协作那一格还是存的那个宽、线压在它边上，同原来协作栏自己那一道左边线。~~线占 1px、不算进哪一组~~：页面那一组因此窄了 1px，量宽度的 e2e 全差 1
      （story-split，F1 @940c88e）。
    */
    <div data-group-divider="" style={{ order: 1 }} className="relative z-20 w-0 shrink-0">
      <div aria-hidden="true" className={`pointer-events-none absolute inset-y-0 w-px bg-(color:--c-e4ddd5) ${group.side === "right" ? "left-0" : "-left-px"}`} />
      <div className="absolute inset-y-0 -left-1 w-[9px]">
        <ResizeHandle side="right" fill group={group} />
      </div>
      <TabSwapButton
        group={group}
        onSwap={onSwap}
        onBeforeSwapPointer={onBeforeSwapPointer}
        keepFocusOnPointer={keepFocusOnPointer}
        className={`absolute left-1/2 top-[6px] ${LAYER.popup} grid h-6 w-6 -translate-x-1/2 place-items-center rounded-full bg-white text-[13px] text-(color:--c-8d8277) shadow-[0_2px_8px_var(--c-r73-58-43-0_16)] ring-1 ring-(color:--c-d8cfc4) transition hover:text-(color:--c-b87819) hover:ring-(color:--c-b87819) focus-visible:text-(color:--c-b87819) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)`}
      />
    </div>
  );
}

/** 一组的标签全关了（单子第 2 节）：一句话 + 几个常用入口。 */
function EmptyGroup({ side }: { side: GroupSide }) {
  const api = useTabs();
  const session = useSession();
  return (
    <div data-tab-empty={side} className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-(color:--c-8d8277)">
      <p>这一栏没有打开的页面。</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            api.open({ kind: "write", target: session.chapterId }, side);
          }}
          className="rounded-md border border-(color:--c-e4ddd5) bg-white px-3 py-1.5 text-(color:--c-514840) transition hover:border-(color:--c-c69745)"
        >
          打开正文
        </button>
        <button
          type="button"
          onClick={() => api.collab.openNew("home", side)}
          className="rounded-md border border-(color:--c-e4ddd5) bg-white px-3 py-1.5 text-(color:--c-514840) transition hover:border-(color:--c-c69745)"
        >
          协作
        </button>
      </div>
    </div>
  );
}

/**
 * 浮窗里的一整页（第三期，`design-3.md`「浮窗里的整页」）：同组里那一页一样——这个标签那一份页记忆（`memoryOf`）、不是会话跟着的那一个就套它自己的快照（`sessionTab`，同
 * `TabBody`）、`renderPage` 照画。这一页自己那一栏（`LeftRail`）画在浮窗里头左边（`ListColumnInFloat`）——**不进列表栏**：作者定的「点在浮窗里时左边
 * 列表栏不跟」。点 / 打字落在这一页里（原生捕获，同 `TabGroupView`）：刚操作的换成它，会话跟它走。
 *
 * `listOpen` 收起时那一格不画、**留一条竖条**（单子 order-float-strip）：同主界面侧栏收起后那一条（`ListStripView`），里面是这一页交的条目清单，最上面那颗是「显示列表」
 * （`onShowList`，浮窗标签条上那一颗这时挪到这里，`FloatListToggle`）。竖条在这一格里头（`boxRef` 底下）：点竖条那一下同点那一栏里一行——按下去先经过下面那道原生捕获，
 * 会话换到这一页，再做那一行的事；~~画在这一格外面~~，会话还跟着主界面那一页，点一章动的是主界面那一组。协作那一种照旧什么都不画。
 */
export function FloatPagePanel({
  pageId,
  renderPage,
  listOpen,
  onShowList,
  width,
}: {
  pageId: string;
  renderPage: (tab: Tab) => ReactNode;
  listOpen: boolean;
  /** 竖条最上面那颗「显示列表」点了：展开那一栏（`floatLayout.ts` 的 `setSidebarOpen`）。 */
  onShowList: () => void;
  width: number;
}) {
  const api = useTabs();
  const tab = findFloating(api.state, pageId);
  const focusRef = useRef(api.focusFloat);
  focusRef.current = api.focusFloat;
  const boxRef = useRef<HTMLDivElement>(null);
  const present = tab !== null;
  // 竖条：一个不变的函数、一个不变的「显示列表」（竖条 `memo` 只认清单这一份），点了走最新那一份 `onShowList`。
  const showRef = useRef(onShowList);
  showRef.current = onShowList;
  const showList = useCallback(() => showRef.current(), []);
  const renderStrip = useMemo(() => {
    const head = <FloatListToggle open={false} onToggle={showList} size="strip" />;
    return (list: StripList | null): ReactNode => <ListStripView list={list} head={head} inFloat />;
  }, [showList]);
  useEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const take = () => focusRef.current(pageId);
    box.addEventListener("pointerdown", take, true);
    box.addEventListener("focusin", take, true);
    return () => {
      box.removeEventListener("pointerdown", take, true);
      box.removeEventListener("focusin", take, true);
    };
  }, [pageId, present]);
  const focusHandoff = api.focusHandoff;
  const takesFocus = useCallback(() => focusHandoff(pageId), [focusHandoff, pageId]);
  if (tab === null) {
    return (
      <div data-float-page={pageId} data-float-page-gone="" className="grid h-full place-items-center px-4 text-center text-[13px] text-(color:--c-8d8277)">
        这一页已经关了。
      </div>
    );
  }
  const nav = tab.kind === "collab" || api.sessionTab === tab.id ? null : api.navOf(tab);
  const focused = (api.state.floatFocus ?? null) === tab.id;
  return (
    <div ref={boxRef} data-float-page={tab.id} data-float-page-kind={tab.kind} className="relative flex h-full min-h-0 min-w-0 flex-col bg-(color:--c-fffdf9)">
      <InTabsContext.Provider value>
        <SessionNavOverride nav={nav} patch={nav === null ? undefined : OTHER_GROUP_PATCH}>
          <TabFocusedContext.Provider value={focused}>
            <TabFocusHandoffContext.Provider value={takesFocus}>
              <ListColumnInFloat
                mode={tab.kind === "collab" ? "none" : listOpen ? "list" : "strip"}
                max={Math.max(160, Math.round(width * 0.42))}
                renderStrip={renderStrip}
              >
                <PageMemoryProvider key={tab.id} memory={api.memoryOf(tab.id)}>
                  {renderPage(tab)}
                </PageMemoryProvider>
              </ListColumnInFloat>
            </TabFocusHandoffContext.Provider>
          </TabFocusedContext.Provider>
        </SessionNavOverride>
      </InTabsContext.Provider>
    </div>
  );
}
