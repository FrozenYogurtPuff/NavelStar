/**
 * 两组标签页（作者 11-15 批：「所有页面现在都存放管理在标签页容器中」，单子 order-tabs 第 1–2 节）的模型：纯函数，不碰 React、不碰会话。
 *
 * - 一个标签 = 一个具体的「地方」（`TabPlace`：哪一种页 + 哪一个东西）+ 一个 id。「同一个页面」按 `kind + target` 认（`placeKey`）：正文按章、设定卡按每张卡 /
 *   每条关系（`concept:id` / `relation:id`）、参考资料按每份、历史 · 单项按每项；整书视图（故事线、大纲、时间轴、时序图、历史 · 全书、设置）`target` 是 `null`。
 * - **同一个页面可以开好几个**（作者 11-19「允许同一个页面多开，取消之前的移动策略等」，单子 order-1119-layout-text D 第 1 条）：两组里都能有、同一组里也能有好几个，
 *   各记各的（标签 id 不同，页记忆、导航快照都按 id）。~~同一个页面只有一份；在另一组开着就把那个标签挪过来~~（作者 11-15 标签页第 1 节）。协作的一条对话也一样
 *   （作者 11-20 定「能开两份，在答时另一边等着」，单子「D 第 4 条定了」；在答时另一边等着那一半在协作格那一头，`CollabDock` 的 `useAnsweredElsewhere`）。
 * - 「刚操作的那一组」（`focus`）：最后点过 / 打过字的那一组；图标栏、↗、「此卡历史」这类入口都开在这一组（`openPlace` 不给 `side` 就是它）。
 * - 要开的页面已经开着：摆到最前、不挪（`TabsProvider` 的 `openFront`：要开在的那一组当前就是它就是它，不然最近用过的那一份；作者 11-21，单子 order-copies-active「补 2」）；
 *   协作那几下切到开着的那一个（`openPlace`）。~~作者点出来的那几条先弹一个小列表（开着的每一个 +「新建页面」）~~：TABS4 D 第 2 条，作者 11-21 推翻。
 */
/**
 * 每本书一份标签页那一份存在哪（`<前缀><包名>`，`TabsProvider.tsx` 读写）。测试每一条开头抹掉（`test-setup.ts`）——放在这一份没有 import 的文件里：
 * `test-setup.ts` 从 `TabsProvider` 拿的话，会在每个测试文件的 `vi.mock` 登记之前把整个程序（会话、接口那几份）先载一遍，模块探针就接不上了。
 */
export const TABS_STORAGE_PREFIX = "navelstar.tabs.v1:";

export type GroupSide = "left" | "right";

export type TabKind =
  | "write"
  | "tree"
  | "volumes"
  | "timeline"
  | "chronology"
  | "setting"
  | "material"
  | "history"
  | "settings"
  // 调试页（单子 order-debug-mode）：同设置（~~整个只有一份~~：标签栏 [+] 新开一份；图标栏开着就切过去、没开才新开——作者 11-21「补」，~~11-20 起图标栏点了都新开一份~~）；开发者模式关着就不开、开着的跟着关（`TabsProvider`）。
  | "debug"
  | "collab";

export type TabPlace = { kind: TabKind; target: string | null };
/**
 * 一个标签。`label`：协作对话标签上写的那句（第一轮问的，截短前那一整句；作者 11-15 批的标签页第 5 节「协作写那个对话第一轮问的」）——对话标签不像章、卡那样
 * 照书现算得出名字，记在标签自己身上，重开书时还在。别的标签不带。
 */
export type Tab = TabPlace & { id: string; label?: string };
export type TabGroup = { tabs: Tab[]; active: string | null; minimized: boolean };
/**
 * - `floating`：住在浮窗里的**整页**标签（第三期，作者 11-16「全部都做、设置不做」；`worker-out/tabs-fe/design-3.md`）——协作、历史、时序图、大纲、时间轴、故事线、
 *   设定卡 / 参考资料总览。从组里拖出去还是那个 id（页记忆、导航快照、协作格那一份都接着用）。哪个浮窗、哪个标签页装着它记在浮窗那一边（`FloatTab.page`）。
 *   正文、一张设定卡、一份参考资料拖出去是**卡**（作者定的「正文用现有章卡」），不进这里。
 * - `floatFocus`：刚操作的是浮窗里哪个整页标签；`null` = 刚操作的是 `focus` 那一组。`focus` 照旧记最后操作的那一组（图标栏这些开在那一组、列表栏跟组——作者定的
 *   「点在浮窗里时左边列表栏不跟」）。
 * 两格都可以没有（老记录、只摆两组的测试）：当空的、`null`。
 */
export type TabsState = { left: TabGroup; right: TabGroup; focus: GroupSide; seq: number; floating?: Tab[]; floatFocus?: string | null };

/** 浮窗里的整页标签（没有就是空的）。 */
export const floatingOf = (state: TabsState): readonly Tab[] => state.floating ?? [];

/** `id` 那个标签在浮窗里：交回它；不在是 `null`。 */
export function findFloating(state: TabsState, id: string): Tab | null {
  return floatingOf(state).find((tab) => tab.id === id) ?? null;
}

/** 这个地方开在浮窗里（整页）：交回那个标签；没有是 `null`。 */
export function floatingPlace(state: TabsState, place: TabPlace): Tab | null {
  return floatingOf(state).find((tab) => samePlace(tab, place)) ?? null;
}

/** 那个标签（在组里或浮窗里）换成 `change` 给的样子；哪儿都没有就原样交回。 */
function updateTab(state: TabsState, id: string, change: (tab: Tab) => Tab): TabsState {
  const at = findTab(state, id);
  if (at !== null) return { ...state, [at.side]: { ...state[at.side], tabs: state[at.side].tabs.map((tab) => (tab.id === id ? change(tab) : tab)) } };
  if (findFloating(state, id) === null) return state;
  return { ...state, floating: floatingOf(state).map((tab) => (tab.id === id ? change(tab) : tab)) };
}

/** 那个标签在哪儿（组里、浮窗里）。 */
export function locateTab(state: TabsState, id: string): Tab | null {
  return findTab(state, id)?.tab ?? findFloating(state, id);
}

export const otherSide = (side: GroupSide): GroupSide => (side === "left" ? "right" : "left");

/** 「同一个页面」的认法：哪一种 + 哪一个东西。 */
export function placeKey(place: TabPlace): string {
  return `${place.kind}:${place.target ?? ""}`;
}

export const samePlace = (a: TabPlace, b: TabPlace): boolean => placeKey(a) === placeKey(b);

/** 这个地方开着的每一个标签：左组、右组按先后，再浮窗里的（`side` 是 `null`）。没开是空的。 */
export function copiesOf(state: TabsState, place: TabPlace): { side: GroupSide | null; tab: Tab }[] {
  const copies: { side: GroupSide | null; tab: Tab }[] = [];
  for (const side of ["left", "right"] as const) for (const tab of state[side].tabs) if (samePlace(tab, place)) copies.push({ side, tab });
  for (const tab of floatingOf(state)) if (samePlace(tab, place)) copies.push({ side: null, tab });
  return copies;
}

/**
 * 开着的**这一种**页面的每一个标签（图标栏悬停那张列表，作者 11-19「参考浮窗设计……显示所有开着的标签页」、单子 order-rail-hover：正文那颗列所有开着的正文标签、不管哪一章，
 * 同 Windows 任务栏把同一个程序的窗口列在一起——CONTROL 定）：先左组、再右组、再浮窗里的，各自照标签先后（同 `copiesOf`）。
 */
export function copiesOfKind(state: TabsState, kind: TabKind): { side: GroupSide | null; tab: Tab }[] {
  const copies: { side: GroupSide | null; tab: Tab }[] = [];
  for (const side of ["left", "right"] as const) for (const tab of state[side].tabs) if (tab.kind === kind) copies.push({ side, tab });
  for (const tab of floatingOf(state)) if (tab.kind === kind) copies.push({ side: null, tab });
  return copies;
}

/** 切到一个开着的标签（组里的：那一组切过去、变成刚操作的；浮窗里的：刚操作的换成它，标签页那一层把那个浮窗摆到眼前）。哪儿都没有就原样交回。 */
export function switchToTab(state: TabsState, id: string): TabsState {
  const at = findTab(state, id);
  if (at !== null) return activateTab(state, at.side, id);
  if (findFloating(state, id) === null) return state;
  return state.floatFocus === id ? state : { ...state, floatFocus: id };
}

/** 这个地方开在哪一组的哪一个标签上（两组里头一个）；没开是 `null`。 */
export function findPlace(state: TabsState, place: TabPlace): { side: GroupSide; tab: Tab } | null {
  for (const side of ["left", "right"] as const) {
    const tab = state[side].tabs.find((one) => samePlace(one, place));
    if (tab !== undefined) return { side, tab };
  }
  return null;
}

export function findTab(state: TabsState, id: string): { side: GroupSide; tab: Tab } | null {
  for (const side of ["left", "right"] as const) {
    const tab = state[side].tabs.find((one) => one.id === id);
    if (tab !== undefined) return { side, tab };
  }
  return null;
}

/** 一组的当前标签（没有标签是 `null`）。 */
export function activeTab(group: TabGroup): Tab | null {
  return group.tabs.find((tab) => tab.id === group.active) ?? null;
}

/** 刚操作的那一个：浮窗里那个整页标签（`floatFocus`），不然是刚操作的那一组的当前标签。 */
export function focusedTab(state: TabsState): Tab | null {
  const floated = state.floatFocus === undefined || state.floatFocus === null ? null : findFloating(state, state.floatFocus);
  return floated ?? activeTab(state[state.focus]);
}

/** 在当前标签右边插进去（没有当前标签就放最后）。 */
function insertAfterActive(group: TabGroup, tab: Tab): Tab[] {
  const at = group.tabs.findIndex((one) => one.id === group.active);
  if (at === -1) return [...group.tabs, tab];
  return [...group.tabs.slice(0, at + 1), tab, ...group.tabs.slice(at + 1)];
}

/** 关掉 / 挪走当前标签以后落到哪一个：右边那个，没有就左边那个。 */
function neighbourAfterRemoving(tabs: readonly Tab[], removedIndex: number): string | null {
  const next = tabs[removedIndex] ?? tabs[removedIndex - 1];
  return next?.id ?? null;
}

function withoutTab(group: TabGroup, id: string): TabGroup {
  const at = group.tabs.findIndex((tab) => tab.id === id);
  if (at === -1) return group;
  const tabs = group.tabs.filter((tab) => tab.id !== id);
  const active = group.active === id ? neighbourAfterRemoving(tabs, at) : group.active;
  return { ...group, tabs, active };
}

/**
 * 打开一个地方（单子第 1 节「要换页面的点击默认开新标签」）：开在 `side`（不给就是刚操作的那一组）。**已经开着就切过去、不挪**（作者 11-19「取消之前的移动策略」，
 * 单子 D 第 2 条「点已有的那一行：切过去（不挪）」）：`side` 那一组里有就切那一组的（有好几个切头一个），不然切另一组的（那一组变成刚操作的），再不然切浮窗里的。
 * 没开：新开一个放在 `side` 那一组当前标签右边（`openNewPlace`）。~~另一组开着就挪过来放在当前标签右边~~。
 * 侧栏、↗、此卡历史这几处和会话那一边换页不走这里，走 `TabsProvider` 的 `openFront`（开着的切到最近用过的那一份，作者 11-21「补 2」；~~作者点出来的先弹小列表~~）；
 * 走这里的是协作那几下、开书。
 */
export function openPlace(state: TabsState, place: TabPlace, side: GroupSide = state.focus): TabsState {
  const copies = copiesOf(state, place);
  if (copies.length === 0) return openNewPlace(state, place, side);
  // 刚操作的就是浮窗里的它：不动。
  const floated = state.floatFocus === undefined || state.floatFocus === null ? null : findFloating(state, state.floatFocus);
  if (floated !== null && samePlace(floated, place)) return state;
  // 先认 `side` 那一组当前那个（眼前就是它：同一组里另有一份也不换走），再认那一组里别的、另一组当前那个、另一组别的、浮窗里的。
  const other = otherSide(side);
  const pick =
    copies.find((copy) => copy.side === side && copy.tab.id === state[side].active) ??
    copies.find((copy) => copy.side === side) ??
    copies.find((copy) => copy.side === other && copy.tab.id === state[other].active) ??
    copies.find((copy) => copy.side !== null) ??
    copies[0];
  return switchToTab(state, pick.tab.id);
}

/**
 * 在 `side` 那一组新开一个标签放在当前标签右边、切过去（小列表最下面「新建页面」、标签栏 [+]，单子 D 第 2、5 条）：开着也照开（多开）。
 * 那一组变成刚操作的、最小化着的话还原。~~只许一份的（协作的一条对话）开着就切过去~~：作者 11-20 定同一条对话也能开两份（单子「D 第 4 条定了」）。
 */
export function openNewPlace(state: TabsState, place: TabPlace, side: GroupSide = state.focus): TabsState {
  const tab: Tab = { ...place, id: `t${state.seq}` };
  return { ...state, seq: state.seq + 1, focus: side, floatFocus: null, [side]: { tabs: insertAfterActive(state[side], tab), active: tab.id, minimized: false } };
}

/**
 * 一个标签就地换成另一个地方（不新开）：只给「还没落到哪一个东西上」的那种（`target` 为 `null`）用——空书上建出第一章、设定卡页还没选卡时选了一张。
 * ~~别处已经开着那个地方就不换~~（只有一份那时候）：多开以后照换。
 */
export function retargetTab(state: TabsState, id: string, place: TabPlace): TabsState {
  if (locateTab(state, id) === null) return state;
  // 浮窗里的整页标签也照这样就地换（第三期：浮窗里的历史换一项、协作换一条对话）。
  return updateTab(state, id, () => ({ ...place, id }));
}

/**
 * 要开一页时开在哪一组（单子第 1 节「图标栏的点击、各处「跳过去 ↗」……都开在这一组」）：刚操作的那一组；**它当前是协作时开在另一组**（fe 读作者那几句定的，
 * 报告里请作者定：作者「操作智能体协作的时候，左边列表栏改为显示另一个可视页面的列表」——协作那一栏是聊天的地方，聊着聊着点图标栏「正文」、点提议卡上的
 * ↗，要看的那一页摆在协作旁边，不盖掉对话）。另一组最小化着就还是刚操作的那一组。要开的是协作本身就开在刚操作的那一组。
 */
export function openSideFor(state: TabsState, place: TabPlace): GroupSide {
  // 认的是刚操作的那一组的当前标签（~~`focusedTab`~~）：刚操作的是浮窗里那一页时，要开的页照样开在组里，「它是协作就开在另一组」照那一组算。
  const tab = activeTab(state[state.focus]);
  const other = otherSide(state.focus);
  if (place.kind !== "collab" && tab?.kind === "collab" && !state[other].minimized) return other;
  return state.focus;
}

/** 点一个标签：切过去，那一组变成刚操作的、还原。 */
export function activateTab(state: TabsState, side: GroupSide, id: string): TabsState {
  if (!state[side].tabs.some((tab) => tab.id === id)) return state;
  return { ...state, focus: side, floatFocus: null, [side]: { ...state[side], active: id, minimized: false } };
}

/** 换「刚操作的那一组」（点 / 打字落在哪一组）。最小化着的那一组不会因为这个变成刚操作的。 */
export function focusSide(state: TabsState, side: GroupSide): TabsState {
  const floated = state.floatFocus !== undefined && state.floatFocus !== null;
  if ((state.focus === side && !floated) || state[side].minimized) return state;
  return { ...state, focus: side, floatFocus: null };
}

export function closeTab(state: TabsState, side: GroupSide, id: string): TabsState {
  return { ...state, [side]: withoutTab(state[side], id) };
}

/** 右键「关闭其他」：这一组只留下这一个、切到它。 */
export function closeOthers(state: TabsState, side: GroupSide, id: string): TabsState {
  const keep = state[side].tabs.filter((tab) => tab.id === id);
  if (keep.length === 0) return state;
  return { ...state, [side]: { ...state[side], tabs: keep, active: id } };
}

/** 右键「关闭右侧」：这一个右边的都关掉；当前标签在被关的那几个里，就切到这一个。 */
export function closeRight(state: TabsState, side: GroupSide, id: string): TabsState {
  const group = state[side];
  const at = group.tabs.findIndex((tab) => tab.id === id);
  if (at === -1) return state;
  const tabs = group.tabs.slice(0, at + 1);
  const active = tabs.some((tab) => tab.id === group.active) ? group.active : id;
  return { ...state, [side]: { ...group, tabs, active } };
}

/** 最小化一组（单子第 2 节）：另一组已经最小化着就不动（两组不能同时最小化）；刚操作的那一组换成另一组。 */
export function minimizeGroup(state: TabsState, side: GroupSide): TabsState {
  const other = otherSide(side);
  if (state[other].minimized || state[side].minimized) return state;
  return { ...state, focus: other, floatFocus: null, [side]: { ...state[side], minimized: true } };
}

/** 还原一组：点「还原」不给 `id`；点竖条里某个标签给 `id`，同时切到它。 */
export function restoreGroup(state: TabsState, side: GroupSide, id?: string): TabsState {
  const group = state[side];
  const active = id !== undefined && group.tabs.some((tab) => tab.id === id) ? id : group.active;
  return { ...state, focus: side, floatFocus: null, [side]: { ...group, minimized: false, active } };
}

/** 左右互换（单子第 2 节）：两组整组对换，刚操作的那一组跟着内容走。 */
export function swapGroups(state: TabsState): TabsState {
  return { ...state, left: state.right, right: state.left, focus: otherSide(state.focus) };
}

/**
 * 协作标签指着什么（作者 11-15 批的标签页第 5 节；单子 order-tabs 5.1）：
 * - `home:<标签 id>`：协作主页（对话的目录）。**可以开任意多个**（单子「协作主页可以开任意多个，唯一的例外」）——`target` 带着它自己那个标签的 id，
 *   两个主页是两个「地方」，「同一个页面只有一份」管不到它们。
 * - `thread:<对话 id>`：一条对话，一条一份（同章、卡）。
 * - `draft:<标签 id>`：一条还没建的新对话（「＋ 新对话」开出来的；第一句发出去才建，那时改指 `thread:`，同原来「新对话」不进目录）。
 * 认不出的（不是协作、或形状不对）是 `null`。
 */
export type CollabTarget = { kind: "home" } | { kind: "thread"; threadId: string } | { kind: "draft" };

export function collabTarget(place: TabPlace): CollabTarget | null {
  if (place.kind !== "collab" || place.target === null) return null;
  if (place.target.startsWith("home:")) return { kind: "home" };
  if (place.target.startsWith("draft:")) return { kind: "draft" };
  if (place.target.startsWith("thread:") && place.target.length > "thread:".length) return { kind: "thread", threadId: place.target.slice("thread:".length) };
  return null;
}

/** 一条对话那个标签的地方。 */
export const threadPlace = (threadId: string): TabPlace => ({ kind: "collab", target: `thread:${threadId}` });

/** 下一个新开的协作主页 / 新对话的地方（`target` 带着它将要拿到的那个标签 id，`openPlace` 照 `seq` 发 id）。 */
export const nextCollabPlace = (state: TabsState, what: "home" | "draft"): TabPlace => ({ kind: "collab", target: `${what}:t${state.seq}` });

/**
 * ~~图标栏「协作」（单子第 1 节）~~：刚操作的那一组里已经有协作主页就切过去，没有就在这一组新开一个。作者 11-20 起图标栏点「协作」是新开一个协作主页（单子 order-rail-hover
 * 第 4 条，`TabsApi.openNew`），不走这里了；留着给 `collab.openHome`（现在没有入口调它）和模型测试。
 */
export function openCollabHome(state: TabsState): TabsState {
  const side = state.focus;
  const home = state[side].tabs.find((tab) => collabTarget(tab)?.kind === "home");
  if (home !== undefined) return activateTab(state, side, home.id);
  return openPlace(state, nextCollabPlace(state, "home"), side);
}

/**
 * 在一个协作标签里打开一条对话（主页里点一行，单子 5.1「点主页里的一条：在当前这个标签里打开那个对话」）：这个标签就地变成那条对话；那条对话已经在别的标签开着
 * 就切到那个标签（不挪，作者 11-19「取消之前的移动策略」；~~挪到这个标签右边~~），这个标签不动——这是不经手的那一路（程序里调）；作者在主页里点的、那一条别处开着，
 * 摆到最近用过的那一份最前（`TabsProvider` 的 `frontThread`，作者 11-21「补 2」；~~先弹小列表：挑开着的切过去，「新建页面」这个主页就地变成那一条~~）。
 */
export function enterThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const at = findTab(state, tabId);
  const place = threadPlace(threadId);
  if (at === null) {
    // 浮窗里的协作主页（第三期）：那条对话别处开着就切过去（那一处），不然这个标签就地变成它。
    if (findFloating(state, tabId) === null) return state;
    if (copiesOf(state, place).length > 0) return openPlace(state, place, state.focus);
    const next = retargetTab(state, tabId, place);
    return label === undefined ? next : labelThread(next, threadId, label);
  }
  if (copiesOf(state, place).length > 0) return openPlace(state, place, at.side);
  const next = retargetTab(state, tabId, place);
  return label === undefined ? next : labelThread(next, threadId, label);
}

/** 「‹ 列表」：这个对话标签变回协作主页（单子 5.1）。 */
export function collabBackHome(state: TabsState, tabId: string): TabsState {
  const tab = locateTab(state, tabId);
  if (tab === null || collabTarget(tab) === null) return state;
  return updateTab(state, tabId, (one) => ({ id: one.id, kind: "collab" as const, target: `home:${one.id}` }));
}

/** 一个新对话标签里的第一句发出去了、那条对话建起来了：这个标签改指那一条（带上标题）。 */
/** 这个协作标签变成一条还没建的新对话（没有标签记录时，后端记着上次开着的是新对话，`CollabTab` 开页那一下）。 */
export function collabToDraft(state: TabsState, tabId: string): TabsState {
  const tab = locateTab(state, tabId);
  if (tab === null || tab.kind !== "collab") return state;
  return updateTab(state, tabId, (one) => ({ id: one.id, kind: "collab" as const, target: `draft:${one.id}` }));
}

/**
 * 在协作主页上发了一句、开了一条新对话（单子 5.1「在主页上发一句：开一个新对话，开在新标签里」）：**这个标签就地变成那一条，左边原位补一个新主页**，屏幕上同「开在新标签里、
 * 切过去，主页不动」。~~开一个新标签~~：每个协作标签一份协作格（不同对话同时回答，单子 order-dual-run），那一句是主页这一份的 runtime 发出去的、正在它手上答；新开一个
 * 标签是另一份协作格，主页这一份一看不见就卸了，那一轮跟着停（请求断开 = 停止）。就地变过去，正在答的那一份跟着标签走。那条对话已经开着（不会：刚建的）就切过去。
 */
export function homeBecameThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null) {
    // 浮窗里的协作主页（第三期）：就地变成那一条（浮窗里不补一个新主页：主页在浮窗外面随时开得出来）。
    const floated = findFloating(state, tabId);
    if (floated === null || collabTarget(floated)?.kind !== "home") return state;
    const next = retargetTab(state, tabId, threadPlace(threadId));
    return label === undefined ? next : labelThread(next, threadId, label);
  }
  if (collabTarget(at.tab)?.kind !== "home") return state;
  const place = threadPlace(threadId);
  if (copiesOf(state, place).length > 0) return openPlace(state, place, at.side);
  const home: Tab = { id: `t${state.seq}`, kind: "collab", target: `home:t${state.seq}` };
  const group = state[at.side];
  const tabs = group.tabs.flatMap((tab) => (tab.id === tabId ? [home, { ...place, id: tabId }] : [tab]));
  const next: TabsState = { ...state, seq: state.seq + 1, focus: at.side, [at.side]: { tabs, active: tabId, minimized: false } };
  return label === undefined ? next : labelThread(next, threadId, label);
}

export function draftBecameThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const tab = locateTab(state, tabId);
  if (tab === null || collabTarget(tab)?.kind !== "draft") return state;
  const next = retargetTab(state, tabId, threadPlace(threadId));
  return label === undefined ? next : labelThread(next, threadId, label);
}

/**
 * 对话标签上记的那一句怎么写：空白压成一个空格、去首尾，长过 80 个字截断加「…」。AI 起的标题和第一句都照它写（记的地方不止一处——协作格那一头、`TabsProvider`
 * 跟上标题那一头——写法不一样就会你改我、我改你）。
 */
export function threadLabel(text: string): string {
  const said = text.replace(/\s+/g, " ").trim();
  return said.length > 80 ? `${said.slice(0, 80)}…` : said;
}

/**
 * 记下一条对话标签上写的那句（第一轮问的；作者 11-18 起有 AI 起的标题就是标题）。指着这条对话的每一个标签都记（~~头一个~~：多开以后不止一个也照记）。
 * 没有这条对话的标签、或者一字不差：原样交回。
 */
export function labelThread(state: TabsState, threadId: string, label: string): TabsState {
  let next = state;
  for (const { tab } of copiesOf(state, threadPlace(threadId))) if (tab.label !== label) next = updateTab(next, tab.id, (one) => ({ ...one, label }));
  return next;
}

/** 一条对话删掉了：指着它的每一个标签变回协作主页（删的多半是眼前这一条，作者 10-07「删的是当前正开着的对话，回到对话清单」）。 */
export function threadGone(state: TabsState, threadId: string): TabsState {
  let next = state;
  for (const { tab } of copiesOf(state, threadPlace(threadId))) next = collabBackHome(next, tab.id);
  return next;
}

/* ———————————————————— 第三期：拖标签、变浮窗（作者 11-16，`worker-out/tabs-fe/design-3.md`）———————————————————— */

/** 在 `tabs` 第 `index` 个位置插进去（越界夹到两头）。 */
function insertAt(tabs: readonly Tab[], tab: Tab, index: number): Tab[] {
  const at = Math.max(0, Math.min(index, tabs.length));
  return [...tabs.slice(0, at), tab, ...tabs.slice(at)];
}

/**
 * 标签栏里拖一个标签、松手在 `toSide` 那一组第 `index` 个位置（单子第 6 节「标签在本组里拖动排序；拖到另一组的标签栏，按落点插进去」）。`index` 数的是**不算它自己**的
 * 那一排里的位置。松手以后它是那一组的当前标签、那一组是刚操作的；从另一组挪走的，那一组落到它旁边那个（同关掉）。
 */
export function moveTabTo(state: TabsState, fromSide: GroupSide, id: string, toSide: GroupSide, index: number): TabsState {
  const from = state[fromSide];
  const tab = from.tabs.find((one) => one.id === id);
  if (tab === undefined) return state;
  if (fromSide === toSide) {
    const tabs = insertAt(from.tabs.filter((one) => one.id !== id), tab, index);
    return { ...state, focus: toSide, floatFocus: null, [toSide]: { ...from, tabs, active: id, minimized: false } };
  }
  const tabs = insertAt(state[toSide].tabs, tab, index);
  return { ...state, focus: toSide, floatFocus: null, [fromSide]: withoutTab(from, id), [toSide]: { tabs, active: id, minimized: false } };
}

/** 一个整页标签拖到中间松手、变成浮窗（同一个 id 挪进 `floating`）：那一组落到它旁边那个；刚操作的换成它。 */
export function floatOutTab(state: TabsState, side: GroupSide, id: string): TabsState {
  const tab = state[side].tabs.find((one) => one.id === id);
  if (tab === undefined) return state;
  return { ...state, [side]: withoutTab(state[side], id), floating: [...floatingOf(state), tab], floatFocus: id };
}

/** 浮窗里的整页标签拖回标签栏、松手在 `side` 那一组第 `index` 个位置：同一个 id 挪回那一组、成为当前标签。 */
export function floatInTab(state: TabsState, id: string, side: GroupSide, index: number): TabsState {
  const tab = findFloating(state, id);
  if (tab === null) return state;
  return {
    ...state,
    floating: floatingOf(state).filter((one) => one.id !== id),
    floatFocus: null,
    focus: side,
    [side]: { tabs: insertAt(state[side].tabs, tab, index), active: id, minimized: false },
  };
}

/**
 * 浮窗里一张卡拖到标签栏、松手在 `side` 那一组第 `index` 个位置：换成那一页的标签、新开一个插在那里（卡 → 地方的换算在 `floatTabs.ts`）。那一页已经开着也照开
 * （多开，作者 11-19；~~开着就挪那个过来，不开第二份~~）——拖到哪儿就是要它在哪儿。
 */
export function placeInAt(state: TabsState, place: TabPlace, side: GroupSide, index: number): TabsState {
  const tab: Tab = { ...place, id: `t${state.seq}` };
  return { ...state, seq: state.seq + 1, floatFocus: null, focus: side, [side]: { tabs: insertAt(state[side].tabs, tab, index), active: tab.id, minimized: false } };
}

/** 关掉浮窗里的整页标签（浮窗那个标签页关了、整个浮窗关了）。它是刚操作的那一个就换回 `focus` 那一组。 */
export function closeFloating(state: TabsState, id: string): TabsState {
  if (findFloating(state, id) === null) return state;
  return { ...state, floating: floatingOf(state).filter((one) => one.id !== id), floatFocus: state.floatFocus === id ? null : (state.floatFocus ?? null) };
}

/** 点在浮窗里那一页（整页）：刚操作的换成它。 */
export function focusFloat(state: TabsState, id: string): TabsState {
  if (findFloating(state, id) === null || state.floatFocus === id) return state;
  return { ...state, floatFocus: id };
}

/** 那个浮窗整页不再是刚操作的（浮窗最小化了、切到了别的标签页）：换回 `focus` 那一组。 */
export function unfocusFloat(state: TabsState, id: string): TabsState {
  return state.floatFocus === id ? { ...state, floatFocus: null } : state;
}

/**
 * 两组里谁定宽、定的是哪一个宽（单子第 2 节「1440×900、1280×800：每种页面放在左组、右组都试，都不糊」）：协作窄、页面宽——
 * - 当前是协作的那一组定宽，宽是协作那一格的宽（`appearance.rightWidth`，在左在右同一个数，缺省 400）；两组当前都是协作，右组定宽；
 * - 两组当前都是页面（或空着）：右组定宽，宽是 `rightWidthSwapped`（原来「换过位置」时右边那一格放正文的宽，缺省窗口一半）——正文最窄 520，
 *   放进 400 宽的右组一定糊；
 * - 有一组最小化着：谁都不定宽（没最小化的那一组占满）。
 * 另一组占剩下的。拖两组中间那条线改的是定宽那一组的那个宽（`ResizeHandle` 的 `group`）。
 */
export function fixedGroup(state: TabsState): { side: GroupSide; width: "collab" | "page" } | null {
  if (state.left.minimized || state.right.minimized) return null;
  const collab = (side: GroupSide) => activeTab(state[side])?.kind === "collab";
  if (collab("right")) return { side: "right", width: "collab" };
  if (collab("left")) return { side: "left", width: "collab" };
  return { side: "right", width: "page" };
}

/**
 * 互换两组时宽度跟着页面走（作者 11-19：「交换左右栏位置的时候，左右栏的当前尺寸比例也应该交换，保留状态和显示位置，导致原页面观感不变。注意交换时忽略侧边栏
 * 宽度、不要算错。」单子 order-1119-layout-text A 第 6 条）：互换前左组画 `measured.left`、右组画 `measured.right`（量的就是两组自己那两格，不含图标栏、列表栏、
 * 中间那条不占宽的线），互换后左组要画 `right`、右组要画 `left`。两组里只有一组定宽（`fixedGroup`），另一组占剩下的——所以只要把互换后定宽那一组的宽写成它那一页
 * 互换前的宽，另一组自然就是另一个数。
 *
 * - 一组协作、一组页面：定宽的是协作那一组（`rightWidth`），在左在右同一个数——互换前后定宽的都是**同一组**，宽度本来就跟着它走，不写（`null`）。写的话会把
 *   按这一刻窗口夹过的数写回去，盖掉作者在宽窗口里拖的那个（`fitWidths` 头上「存下的数不改」）。
 * - 两组都是页面（右组定宽 `rightWidthSwapped`）、两组都是协作（右组定宽 `rightWidth`）：互换后定宽的还是右组，可里面换成了原来左组那一页——写成 `measured.left`。
 * - 有一组最小化：谁都不定宽（竖条 + 占满），不写。
 *
 * 写下去的数画的时候照旧按这一刻的窗口夹（`groupWidth`）。~~最宽窗口 70%、最窄 260，夹到了就差在那儿~~：两组放同一种时两组的上下限是同一套（`pairedGroups`、
 * `appearance.ts` 的 `pairedRange`，单子 order-1119-layout-text B 第 0 条），互换前另一组画得出来的宽，写给定宽那一组也画得出来，夹不到。
 */
export function swapWidthPatch(
  state: TabsState,
  measured: { left: number; right: number },
  keepLayoutWidth = false,
): { rightWidth: number } | { rightWidthSwapped: number } | null {
  const before = fixedGroup(state);
  const after = fixedGroup(swapGroups(state));
  if (after === null) return null;
  if (keepLayoutWidth) {
    // 勾选「交换区域时不修改布局宽度」（单子 order-fe-swap-keep-width）：
    // - 两组同类型（页+页 / 协+协）：定宽那一组换完仍在同一侧（`after.side === before.side`），不动存着的宽度即可保持左 L、右 R；
    // - 一组页面 + 一组协作：`fixedGroup` 在左右之间切换，把新定宽那一侧的宽写成该侧互换前的实测宽 `measured[after.side]`，两边才能保持原宽。
    if (before !== null && before.width === after.width && after.side === before.side) return null;
    const width = Math.round(measured[after.side]);
    return after.width === "collab" ? { rightWidth: width } : { rightWidthSwapped: width };
  }
  // 定宽的还是同一组（它从这一边换到了那一边）：宽度跟着它，不用写。
  if (before !== null && before.width === after.width && after.side === otherSide(before.side)) return null;
  const width = Math.round(after.side === "right" ? measured.left : measured.right);
  return after.width === "collab" ? { rightWidth: width } : { rightWidthSwapped: width };
}

/**
 * 两组放的是同一种（都是页面，或都是协作）：互换时宽度要从一组写给另一组（`swapWidthPatch` 写的那两种），两组的上下限得是同一套（`appearance.ts` 的
 * `pairedRange`）。一组协作、一组页面时定宽的是协作那一组、互换时它带着自己的宽过去，照旧按右栏那一套夹；有一组最小化时谁都不定宽。
 */
export function pairedGroups(state: TabsState): boolean {
  const before = fixedGroup(state);
  const after = fixedGroup(swapGroups(state));
  return before !== null && after !== null && before.side === after.side;
}

/**
 * 新打开一本书（单子第 1 节，作者 11-15「新打开一本书时，默认左栏是正文，右栏是协作主页」）：左组一个正文，右组一个协作。`first` 给的是开书那一刻
 * 会话停在的地方：产品里永远是正文第一章（会话开书停在那儿，不记上次那章）；只有测试用 `initialSurface` 从故事计划 / 世界观开书，左组才是那一页。
 */
export function defaultTabs(first: string | null | TabPlace): TabsState {
  const place: TabPlace = typeof first === "object" && first !== null ? first : { kind: "write", target: first };
  return {
    left: { tabs: [{ id: "t0", ...place }], active: "t0", minimized: false },
    right: { tabs: [{ id: "t1", kind: "collab", target: "home:t1" }], active: "t1", minimized: false },
    focus: "left",
    seq: 2,
  };
}

const KINDS: readonly TabKind[] = ["write", "tree", "volumes", "timeline", "chronology", "setting", "material", "history", "settings", "debug", "collab"];

/**
 * 读回存着的那一份（单子第 1 节「重新打开这本书」）：形状不对整份不要（交 `null`，照新书摆）；书里已经没有的章 / 卡对应的标签跳过
 * （`exists` 说这个地方还在不在）；同一个页面开着好几个照样都读回来（多开，作者 11-19；协作的一条对话也是，作者 11-20）；同一个 id 只认头一次；
 * 当前标签没了就落到第一个；两组都最小化了就都还原。
 */
export function parseTabs(raw: unknown, exists: (place: TabPlace) => boolean): TabsState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  let seq = typeof value.seq === "number" && Number.isInteger(value.seq) && value.seq >= 0 ? value.seq : 0;
  /** 同一个 id 只认头一次（两组、浮窗里那几个合起来认；拿来认标签的就是它）。 */
  const ids = new Set<string>();
  const readTabs = (items: readonly unknown[]): Tab[] => {
    const tabs: Tab[] = [];
    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      const tab = item as Record<string, unknown>;
      if (typeof tab.id !== "string" || !KINDS.includes(tab.kind as TabKind)) continue;
      if (tab.target !== null && typeof tab.target !== "string") continue;
      // ~~协作只有一个、`target` 是 `null`~~（第一期）：第二期起协作分主页 / 对话 / 新对话（`collabTarget`），第一期存下的那个读成主页。
      const legacyCollab = tab.kind === "collab" && tab.target === null;
      const place: TabPlace = { kind: tab.kind as TabKind, target: legacyCollab ? `home:${tab.id}` : (tab.target as string | null) };
      if (ids.has(tab.id) || !exists(place)) continue;
      ids.add(tab.id);
      tabs.push(typeof tab.label === "string" && place.kind === "collab" ? { ...place, id: tab.id, label: tab.label } : { ...place, id: tab.id });
      const number = /^t(\d+)$/.exec(tab.id);
      if (number !== null) seq = Math.max(seq, Number(number[1]) + 1);
    }
    return tabs;
  };
  const group = (input: unknown): TabGroup | null => {
    if (typeof input !== "object" || input === null) return null;
    const one = input as Record<string, unknown>;
    if (!Array.isArray(one.tabs)) return null;
    const tabs = readTabs(one.tabs);
    const active = typeof one.active === "string" && tabs.some((tab) => tab.id === one.active) ? one.active : (tabs[0]?.id ?? null);
    return { tabs, active, minimized: one.minimized === true };
  };
  const left = group(value.left);
  const right = group(value.right);
  if (left === null || right === null) return null;
  // 同一个 id 不许出现在两组（拿来认标签的就是它）——`readTabs` 已经按 id 只认头一次，右组那几个不会和左组重。
  const fixedRight = right;
  // 浮窗里的整页标签（第三期）：同样过一遍（书里没了的跳过、和组里重了的不要）；浮窗那一边哪个窗口装着它另记（`floatLayout`），对不上的由标签页那一层收拾。
  const floating = Array.isArray(value.floating) ? readTabs(value.floating) : [];
  const bothMinimized = left.minimized && fixedRight.minimized;
  const focus: GroupSide = value.focus === "right" ? "right" : "left";
  return {
    left: bothMinimized ? { ...left, minimized: false } : left,
    right: bothMinimized ? { ...fixedRight, minimized: false } : fixedRight,
    focus: (focus === "left" ? left : fixedRight).minimized ? otherSide(focus) : focus,
    seq,
    floating,
    // 开书那一刻刚操作的是一组（浮窗里那一页要点一下才算）。
    floatFocus: null,
  };
}
