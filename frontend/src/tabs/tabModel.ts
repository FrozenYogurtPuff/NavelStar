/**
 * 两组标签页（作者 11-15 批：「所有页面现在都存放管理在标签页容器中」，单子 order-tabs 第 1–2 节）的模型：纯函数，不碰 React、不碰会话。
 *
 * - 一个标签 = 一个具体的「地方」（`TabPlace`：哪一种页 + 哪一个东西）+ 一个 id。
 * - **同一个页面只有一份**：按 `kind + target` 认（`placeKey`）。正文按章、设定卡按每张卡 / 每条关系（`concept:id` / `relation:id`）、参考资料按每份、
 *   历史 · 单项按每项；整书视图（故事线、大纲、时间轴、时序图、历史 · 全书、设置）`target` 是 `null`，每种一份。协作第一期也只有一份（第二期起主页可以
 *   开任意多个）。
 * - 「刚操作的那一组」（`focus`）：最后点过 / 打过字的那一组；图标栏、↗、「此卡历史」这类入口都开在这一组（`openPlace` 不给 `side` 就是它）。
 * - 要开的页面已经开着：在同一组 → 切过去；在另一组 → 那个标签挪到这一组、放在当前标签右边、切过去。不开第二份。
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
  // 调试页（单子 order-debug-mode）：同设置，整个只有一份；开发者模式关着就不开、开着的跟着关（`TabsProvider`）。
  | "debug"
  | "collab";

export type TabPlace = { kind: TabKind; target: string | null };
/**
 * 一个标签。`label`：协作对话标签上写的那句（第一轮问的，截短前那一整句；作者 11-15 批的标签页第 5 节「协作写那个对话第一轮问的」）——对话标签不像章、卡那样
 * 照书现算得出名字，记在标签自己身上，重开书时还在。别的标签不带。
 */
export type Tab = TabPlace & { id: string; label?: string };
export type TabGroup = { tabs: Tab[]; active: string | null; minimized: boolean };
export type TabsState = { left: TabGroup; right: TabGroup; focus: GroupSide; seq: number };

export const otherSide = (side: GroupSide): GroupSide => (side === "left" ? "right" : "left");

/** 「同一个页面」的认法：哪一种 + 哪一个东西。 */
export function placeKey(place: TabPlace): string {
  return `${place.kind}:${place.target ?? ""}`;
}

export const samePlace = (a: TabPlace, b: TabPlace): boolean => placeKey(a) === placeKey(b);

/** 这个地方开在哪一组的哪一个标签上；没开是 `null`。 */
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

/** 刚操作的那一组的当前标签。 */
export function focusedTab(state: TabsState): Tab | null {
  return activeTab(state[state.focus]);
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
 * 打开一个地方（单子第 1 节「同一个页面只有一份」「要换页面的点击默认开新标签」）：开在 `side`（不给就是刚操作的那一组），那一组变成刚操作的、
 * 最小化着的话还原。已经开着：同一组切过去；另一组挪过来放在当前标签右边、切过去。没开：新开一个放在当前标签右边。
 */
export function openPlace(state: TabsState, place: TabPlace, side: GroupSide = state.focus): TabsState {
  const found = findPlace(state, place);
  if (found !== null && found.side === side) return activateTab(state, side, found.tab.id);
  const other = otherSide(side);
  const tab: Tab = found !== null ? found.tab : { ...place, id: `t${state.seq}` };
  const target = state[side];
  const next: TabsState = {
    ...state,
    seq: found !== null ? state.seq : state.seq + 1,
    focus: side,
    [side]: { tabs: insertAfterActive(target, tab), active: tab.id, minimized: false },
  };
  if (found !== null) next[other] = withoutTab(state[other], tab.id);
  return next;
}

/**
 * 一个标签就地换成另一个地方（不新开）：只给「还没落到哪一个东西上」的那种（`target` 为 `null`）用——空书上建出第一章、设定卡页还没选卡时选了一张。
 * 别处已经开着那个地方就不换（交回原样，由 `openPlace` 去切过去）。
 */
export function retargetTab(state: TabsState, id: string, place: TabPlace): TabsState {
  const found = findTab(state, id);
  if (found === null || findPlace(state, place) !== null) return state;
  const tabs = state[found.side].tabs.map((tab) => (tab.id === id ? { ...place, id } : tab));
  return { ...state, [found.side]: { ...state[found.side], tabs } };
}

/**
 * 要开一页时开在哪一组（单子第 1 节「图标栏的点击、各处「跳过去 ↗」……都开在这一组」）：刚操作的那一组；**它当前是协作时开在另一组**（fe 读作者那几句定的，
 * 报告里请作者定：作者「操作智能体协作的时候，左边列表栏改为显示另一个可视页面的列表」——协作那一栏是聊天的地方，聊着聊着点图标栏「正文」、点提议卡上的
 * ↗，要看的那一页摆在协作旁边，不盖掉对话）。另一组最小化着就还是刚操作的那一组。要开的是协作本身就开在刚操作的那一组。
 */
export function openSideFor(state: TabsState, place: TabPlace): GroupSide {
  const tab = focusedTab(state);
  const other = otherSide(state.focus);
  if (place.kind !== "collab" && tab?.kind === "collab" && !state[other].minimized) return other;
  return state.focus;
}

/** 点一个标签：切过去，那一组变成刚操作的、还原。 */
export function activateTab(state: TabsState, side: GroupSide, id: string): TabsState {
  if (!state[side].tabs.some((tab) => tab.id === id)) return state;
  return { ...state, focus: side, [side]: { ...state[side], active: id, minimized: false } };
}

/** 换「刚操作的那一组」（点 / 打字落在哪一组）。最小化着的那一组不会因为这个变成刚操作的。 */
export function focusSide(state: TabsState, side: GroupSide): TabsState {
  if (state.focus === side || state[side].minimized) return state;
  return { ...state, focus: side };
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
  return { ...state, focus: other, [side]: { ...state[side], minimized: true } };
}

/** 还原一组：点「还原」不给 `id`；点竖条里某个标签给 `id`，同时切到它。 */
export function restoreGroup(state: TabsState, side: GroupSide, id?: string): TabsState {
  const group = state[side];
  const active = id !== undefined && group.tabs.some((tab) => tab.id === id) ? id : group.active;
  return { ...state, focus: side, [side]: { ...group, minimized: false, active } };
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
 * 图标栏「协作」（单子第 1 节）：刚操作的那一组里已经有协作主页就切过去，没有就在这一组新开一个。
 */
export function openCollabHome(state: TabsState): TabsState {
  const side = state.focus;
  const home = state[side].tabs.find((tab) => collabTarget(tab)?.kind === "home");
  if (home !== undefined) return activateTab(state, side, home.id);
  return openPlace(state, nextCollabPlace(state, "home"), side);
}

/**
 * 在一个协作标签里打开一条对话（主页里点一行，单子 5.1「点主页里的一条：在当前这个标签里打开那个对话」）：这个标签就地变成那条对话；那条对话已经在别的标签开着，
 * 就照「只有一份」把那个标签挪到这个标签右边、切过去，这个标签不动。
 */
export function enterThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null) return state;
  const place = threadPlace(threadId);
  if (findPlace(state, place) !== null) return openPlace(activateTab(state, at.side, tabId), place, at.side);
  const next = retargetTab(state, tabId, place);
  return label === undefined ? next : labelThread(next, threadId, label);
}

/** 「‹ 列表」：这个对话标签变回协作主页（单子 5.1）。 */
export function collabBackHome(state: TabsState, tabId: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null || collabTarget(at.tab) === null) return state;
  const tabs = state[at.side].tabs.map((tab) => (tab.id === tabId ? { id: tab.id, kind: "collab" as const, target: `home:${tab.id}` } : tab));
  return { ...state, [at.side]: { ...state[at.side], tabs } };
}

/** 一个新对话标签里的第一句发出去了、那条对话建起来了：这个标签改指那一条（带上标题）。 */
/** 这个协作标签变成一条还没建的新对话（没有标签记录时，后端记着上次开着的是新对话，`CollabTab` 开页那一下）。 */
export function collabToDraft(state: TabsState, tabId: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null || at.tab.kind !== "collab") return state;
  const tabs = state[at.side].tabs.map((tab) => (tab.id === tabId ? { id: tab.id, kind: "collab" as const, target: `draft:${tab.id}` } : tab));
  return { ...state, [at.side]: { ...state[at.side], tabs } };
}

/**
 * 在协作主页上发了一句、开了一条新对话（单子 5.1「在主页上发一句：开一个新对话，开在新标签里」）：**这个标签就地变成那一条，左边原位补一个新主页**，屏幕上同「开在新标签里、
 * 切过去，主页不动」。~~开一个新标签~~：每个协作标签一份协作格（不同对话同时回答，单子 order-dual-run），那一句是主页这一份的 runtime 发出去的、正在它手上答；新开一个
 * 标签是另一份协作格，主页这一份一看不见就卸了，那一轮跟着停（请求断开 = 停止）。就地变过去，正在答的那一份跟着标签走。那条对话已经开着（不会：刚建的）就切过去。
 */
export function homeBecameThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null || collabTarget(at.tab)?.kind !== "home") return state;
  const place = threadPlace(threadId);
  if (findPlace(state, place) !== null) return openPlace(state, place, at.side);
  const home: Tab = { id: `t${state.seq}`, kind: "collab", target: `home:t${state.seq}` };
  const group = state[at.side];
  const tabs = group.tabs.flatMap((tab) => (tab.id === tabId ? [home, { ...place, id: tabId }] : [tab]));
  const next: TabsState = { ...state, seq: state.seq + 1, focus: at.side, [at.side]: { tabs, active: tabId, minimized: false } };
  return label === undefined ? next : labelThread(next, threadId, label);
}

export function draftBecameThread(state: TabsState, tabId: string, threadId: string, label?: string): TabsState {
  const at = findTab(state, tabId);
  if (at === null || collabTarget(at.tab)?.kind !== "draft") return state;
  const next = retargetTab(state, tabId, threadPlace(threadId));
  return label === undefined ? next : labelThread(next, threadId, label);
}

/** 记下一条对话标签上写的那句（第一轮问的）。没有这条对话的标签、或者一字不差：原样交回。 */
export function labelThread(state: TabsState, threadId: string, label: string): TabsState {
  const found = findPlace(state, threadPlace(threadId));
  if (found === null || found.tab.label === label) return state;
  const tabs = state[found.side].tabs.map((tab) => (tab.id === found.tab.id ? { ...tab, label } : tab));
  return { ...state, [found.side]: { ...state[found.side], tabs } };
}

/** 一条对话删掉了：指着它的那个标签变回协作主页（删的多半是眼前这一条，作者 10-07「删的是当前正开着的对话，回到对话清单」）。 */
export function threadGone(state: TabsState, threadId: string): TabsState {
  const found = findPlace(state, threadPlace(threadId));
  return found === null ? state : collabBackHome(state, found.tab.id);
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
 * （`exists` 说这个地方还在不在）；重复的同一个页面只留第一个；当前标签没了就落到第一个；两组都最小化了就都还原。
 */
export function parseTabs(raw: unknown, exists: (place: TabPlace) => boolean): TabsState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const seen = new Set<string>();
  let seq = typeof value.seq === "number" && Number.isInteger(value.seq) && value.seq >= 0 ? value.seq : 0;
  const group = (input: unknown): TabGroup | null => {
    if (typeof input !== "object" || input === null) return null;
    const one = input as Record<string, unknown>;
    if (!Array.isArray(one.tabs)) return null;
    const tabs: Tab[] = [];
    for (const item of one.tabs) {
      if (typeof item !== "object" || item === null) continue;
      const tab = item as Record<string, unknown>;
      if (typeof tab.id !== "string" || !KINDS.includes(tab.kind as TabKind)) continue;
      if (tab.target !== null && typeof tab.target !== "string") continue;
      // ~~协作只有一个、`target` 是 `null`~~（第一期）：第二期起协作分主页 / 对话 / 新对话（`collabTarget`），第一期存下的那个读成主页。
      const legacyCollab = tab.kind === "collab" && tab.target === null;
      const place: TabPlace = { kind: tab.kind as TabKind, target: legacyCollab ? `home:${tab.id}` : (tab.target as string | null) };
      if (seen.has(placeKey(place)) || tabs.some((other) => other.id === tab.id) || !exists(place)) continue;
      seen.add(placeKey(place));
      tabs.push(typeof tab.label === "string" && place.kind === "collab" ? { ...place, id: tab.id, label: tab.label } : { ...place, id: tab.id });
      const number = /^t(\d+)$/.exec(tab.id);
      if (number !== null) seq = Math.max(seq, Number(number[1]) + 1);
    }
    const active = typeof one.active === "string" && tabs.some((tab) => tab.id === one.active) ? one.active : (tabs[0]?.id ?? null);
    return { tabs, active, minimized: one.minimized === true };
  };
  const left = group(value.left);
  const right = group(value.right);
  if (left === null || right === null) return null;
  // 同一个 id 不许出现在两组（拿来认标签的就是它）。
  const rightTabs = right.tabs.filter((tab) => !left.tabs.some((other) => other.id === tab.id));
  const fixedRight: TabGroup = { ...right, tabs: rightTabs, active: rightTabs.some((tab) => tab.id === right.active) ? right.active : (rightTabs[0]?.id ?? null) };
  const bothMinimized = left.minimized && fixedRight.minimized;
  const focus: GroupSide = value.focus === "right" ? "right" : "left";
  return {
    left: bothMinimized ? { ...left, minimized: false } : left,
    right: bothMinimized ? { ...fixedRight, minimized: false } : fixedRight,
    focus: (focus === "left" ? left : fixedRight).minimized ? otherSide(focus) : focus,
    seq,
  };
}
