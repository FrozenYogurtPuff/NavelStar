import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getAppearance, setAppearance } from "../appearance";
import { useHistoryRequest } from "../history/itemHistoryRequest";
import { createPageMemory, type PageMemory } from "../pageMemory";
import { useSession, type NavPoint } from "../session";
import {
  activateTab,
  activeTab,
  closeOthers,
  closeRight,
  closeTab,
  defaultTabs,
  focusedTab,
  focusSide,
  findPlace,
  findTab,
  minimizeGroup,
  openPlace,
  openSideFor,
  otherSide,
  parseTabs,
  placeKey,
  restoreGroup,
  retargetTab,
  samePlace,
  swapGroups,
  type GroupSide,
  type Tab,
  type TabPlace,
  type TabsState,
  TABS_STORAGE_PREFIX,
} from "./tabModel";
import { navForPlace, navOnSwitch, placeExists, placeOfNav } from "./tabPlaces";

/**
 * 标签页那一层（作者 11-15 批：「所有页面现在都存放管理在标签页容器中」，单子 order-tabs 第 1 节；模型在 `tabModel.ts`）。
 *
 * ## 和会话那一份导航怎么对上
 * 会话里「在哪一页、哪一章、哪一格选着谁」只有一份。它跟着**刚操作的那一组**的当前标签走：
 * - 切标签、换组：把那个标签存着的快照摆回会话（`session.applyNav`）。
 * - 会话里那一份变了（各处入口照旧改它：章树点一章、清单点一张卡、图标栏换页、↗、live 落点……）：
 *   - 「那一个东西」没变（同一章里挪光标、换节拍、拨此刻）→ 只更新当前标签的快照；
 *   - 变了 → 照「只有一份」开 / 挪 / 切标签（`openPlace`），原来那个标签留着它最后那一份快照。「要换页面的点击默认开新标签」因此不用一处处改入口。
 *   - 当前标签还没落到哪一个东西上（空书上的正文、没选卡的设定卡页）就地换（`retargetTab`），不另开一个。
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
  activate: (side: GroupSide, id: string) => void;
  close: (side: GroupSide, id: string) => void;
  closeOthers: (side: GroupSide, id: string) => void;
  closeRight: (side: GroupSide, id: string) => void;
  minimize: (side: GroupSide) => void;
  restore: (side: GroupSide, id?: string) => void;
  swap: () => void;
  /** 点 / 打字落在这一组：变成刚操作的那一组。 */
  focus: (side: GroupSide) => void;
  /** 那个标签存着的导航快照；还没有就照它的地方摆一份。 */
  navOf: (tab: Tab) => NavPoint;
  memoryOf: (id: string) => PageMemory;
  /** 列表栏跟哪一组（单子第 4 节）：刚操作的那一组的当前标签；它是协作就换另一组；另一组最小化了 / 没有页就空着。 */
  listOwner: GroupSide | null;
};

const TabsContext = createContext<TabsApi | null>(null);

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
/** 只按一个东西记、换了标签不该接过去的那几格（`inheritMemory`）。 */
const PER_ITEM_KEYS = new Set(["write:caret", "write:overview"]);
/** 一个动作的那几格（章树上刚建的那一章、它的改名框）：接过去以后原来那个标签里清掉，不然切回去又冒出来（`inheritMemory`）。 */
const MOVED_KEYS = new Set(["write:renaming", "write:chapter-draft", "write:just-created"]);

type Stored = { tabs: TabsState; nav: Record<string, NavPoint>; sidebarCollapsed: boolean };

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
    const nav: Record<string, NavPoint> = {};
    const kept = new Set([...tabs.left.tabs, ...tabs.right.tabs].map((tab) => tab.id));
    for (const [id, point] of Object.entries(value.nav ?? {})) {
      if (kept.has(id) && typeof point === "object" && point !== null && typeof (point as NavPoint).page === "string") nav[id] = { ...(point as NavPoint), manuscript: null };
    }
    return { tabs, nav, sidebarCollapsed: value.sidebarCollapsed === true };
  } catch {
    return null;
  }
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
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [initial] = useState(() => {
    const stored = load(storageKey, (place) => placeExists(work, place));
    if (stored !== null) return stored;
    // 没存过（第一次开、或标签页上线前就有的书）：作者 11-15「新打开一本书时，默认左栏是正文，右栏是协作主页」。左组摆开书那一刻会话停的地方：产品里
    // 会话开书永远停在正文第一章（`App.tsx` 不传 `initialSurface`，会话也不记「上次停在哪一种页面」），所以就是正文；只有测试用 `initialSurface` 从故事计划 /
    // 世界观开书时左组是那一页（e2e `tabs-default.spec.ts` 守产品那条路）。原来「协作栏换到中间」（`panesSwapped`）的那一份照它摆成两组对换，那个开关从此不用了。
    const first = placeOfNav(session, null);
    const fresh = defaultTabs(first.kind === "history" || first.kind === "settings" ? session.chapterId : first);
    return { tabs: getAppearance().panesSwapped ? swapGroups(fresh) : fresh, nav: {}, sidebarCollapsed: false };
  });
  const [state, setState] = useState<TabsState>(initial.tabs);
  const stateRef = useRef(state);
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(initial.sidebarCollapsed);
  const navRef = useRef(new Map<string, NavPoint>(Object.entries(initial.nav)));
  const memoryRef = useRef(new Map<string, PageMemory>());
  /** 上一拍会话那一份导航认成的地方（`placeKey`）：变了才算「去了别处」。 */
  const lastPlaceRef = useRef<string | null>(null);
  /**
   * 刚把一个标签的快照摆回会话（`applyNav`）、会话还没画到那一处：等着的那个地方。从别的 effect 里摆（开书、历史请求）时，同一轮 effect 里下面那个
   * 「会话 → 标签」看到的还是摆之前那一份，不等的话会当成「去了别处」把刚开的标签又切回去。最多等几拍（摆不到就算了）。
   */
  const expectRef = useRef<{ key: string; left: number } | null>(null);
  const applyTab = useCallback((tab: Tab) => {
    const key = placeKey(tab);
    lastPlaceRef.current = key;
    expectRef.current = { key, left: 3 };
    sessionRef.current.applyNav(navOnSwitch(sessionRef.current.captureNav({ scroll: false }), navOfTabRef.current(tab), tab.kind), { tab: true });
  }, []);
  const saveTimer = useRef<number | null>(null);

  // 「协作栏换到中间」那个开关退休：标签页布局里不再读它（`usePanesSwapped`），存着的 true 收掉，免得拖宽度时写到另一格（`rightWidthSwapped`）。
  useEffect(() => {
    if (getAppearance().panesSwapped) setAppearance({ panesSwapped: false });
  }, []);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      const tabs = stateRef.current;
      const ids = new Set([...tabs.left.tabs, ...tabs.right.tabs].map((tab) => tab.id));
      const nav: Record<string, NavPoint> = {};
      for (const [id, point] of navRef.current) if (ids.has(id)) nav[id] = { ...point, manuscript: null };
      try {
        storage()?.setItem(storageKey, JSON.stringify({ tabs, nav, sidebarCollapsed: sidebarRef.current } satisfies Stored));
      } catch {
        // 存不进去（隐私模式、满了）：这一次不记，下回开书照新书摆。
      }
    }, SAVE_DELAY);
  }, [storageKey]);
  const sidebarRef = useRef(sidebarCollapsed);
  sidebarRef.current = sidebarCollapsed;
  useEffect(
    () => () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    },
    [],
  );

  const navOfTab = useCallback((tab: Tab): NavPoint => navRef.current.get(tab.id) ?? navForPlace(sessionRef.current.captureNav({ scroll: false }), tab), []);
  const navOfTabRef = useRef(navOfTab);
  /** 存一份快照；和上一份一字不差就不排存盘（每打一个字都会对一次）。 */
  const keepNav = useCallback(
    (id: string, point: NavPoint) => {
      const held = navRef.current.get(id);
      if (held !== undefined && JSON.stringify(held) === JSON.stringify(point)) return;
      navRef.current.set(id, point);
      scheduleSave();
    },
    [scheduleSave],
  );

  /**
   * 换一份标签状态。刚操作的那一组的当前标签换了（切标签、换组、关掉了当前那个），把它的快照摆回会话；它是协作就不动会话。
   */
  const commit = useCallback(
    (next: TabsState) => {
      const prev = stateRef.current;
      if (next === prev) return;
      stateRef.current = next;
      setState(next);
      scheduleSave();
      const tab = focusedTab(next);
      if (tab === null || tab.kind === "collab") return;
      const before = focusedTab(prev);
      if (before !== null && before.id === tab.id && prev.focus === next.focus) return;
      applyTab(tab);
    },
    [applyTab, scheduleSave],
  );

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

  // 别处要看历史（此卡历史、本章历史、还原回执……，`itemHistoryRequest.ts`）：开一个历史标签（单项按那一项、全书一份），换到历史页。
  const historyRequest = useHistoryRequest();
  const seenRequest = useRef<number | null>(null);
  useEffect(() => {
    if (historyRequest === null || seenRequest.current === historyRequest.at) return;
    seenRequest.current = historyRequest.at;
    const place: TabPlace = { kind: "history", target: historyRequest.mode === "item" ? `${historyRequest.kind}:${historyRequest.id}` : null };
    const next = openPlace(stateRef.current, place, openSideFor(stateRef.current, place));
    const opened = focusedTab(next);
    stateRef.current = next;
    setState(next);
    scheduleSave();
    if (opened !== null) applyTab(opened);
  }, [historyRequest, applyTab, scheduleSave]);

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
    if (next !== stateRef.current) {
      for (const id of [...memoryRef.current.keys()]) if (!next.left.tabs.some((tab) => tab.id === id) && !next.right.tabs.some((tab) => tab.id === id)) memoryRef.current.delete(id);
      stateRef.current = next;
      setState(next);
      scheduleSave();
    }
  }, [work, scheduleSave]);

  // 会话那一份导航 → 标签（每一拍都对一次：只比几格字，快照是一个小对象）。
  useEffect(() => {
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
    // 当前那个标签指的东西书里没了（刚删掉，见上面那个 effect 为什么留着它）：会话换到同一种的别处就改指过去，换到别种 / 那一处另有标签就关掉它。
    const gone = current !== null && current.kind !== "collab" && current.target !== null && !placeExists(work, current);
    let next: TabsState;
    if (current !== null && current.kind === place.kind && (current.target === null || gone) && findPlace(now, place) === null) next = retargetTab(now, current.id, place);
    else {
      next = openPlace(now, place, openSideFor(now, place));
      if (gone) {
        const at = findTab(next, current.id);
        if (at !== null) next = closeTab(next, at.side, current.id);
        dropGone(next);
      }
    }
    stateRef.current = next;
    setState(next);
    const landed = focusedTab(next);
    if (landed !== null && landed.kind !== "collab") keepNav(landed.id, session.captureNav({ scroll: false }));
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
    const kept = new Set([...next.left.tabs, ...next.right.tabs].map((tab) => tab.id));
    for (const id of [...memoryRef.current.keys()]) if (!kept.has(id)) memoryRef.current.delete(id);
    for (const id of [...navRef.current.keys()]) if (!kept.has(id)) navRef.current.delete(id);
  }, []);

  const api = useMemo<TabsApi>(
    () => ({
      state,
      sidebarCollapsed,
      setSidebarCollapsed,
      open: (place, side) => commit(openPlace(stateRef.current, place, side ?? openSideFor(stateRef.current, place))),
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
      swap: () => commit(swapGroups(stateRef.current)),
      focus: (side) => {
        if (stateRef.current.focus === side) return;
        commit(focusSide(stateRef.current, side));
      },
      navOf: navOfTab,
      memoryOf,
      listOwner: listOwnerOf(state),
    }),
    [state, sidebarCollapsed, setSidebarCollapsed, commit, dropGone, navOfTab, memoryOf],
  );
  return <TabsContext.Provider value={api}>{children}</TabsContext.Provider>;
}
