import { useSyncExternalStore } from "react";
import { ulid } from "./ids";

/**
 * 正文界面的浮窗——**这一版只有外壳**（作者 2026-09-29，三段话，后一段覆盖前一段）：
 *
 * 1.「在正文界面再加一个浮窗功能，平时默认不打开……点击时弹出一个悬浮的小窗，可以随意拖拽，窗口左上有最小化按钮……有记忆，再次点开
 *    仍然在上次显示位置。小窗右下角有一个 slider 负责 transparency……具体小窗显示什么这一版先不做，你先把外壳搭出来。」
 * 2.「这个浮窗默认是 1/5 高度，1/5 宽度……边缘可以拖动随意调整尺寸……最大不能完全等于 viewport，需要稍微留一些 padding。」
 * 3.「浮窗的 title bar 是标签页……可以开多个浮窗……取消浮窗尺寸的持久化，仅记录在前端，建议在 localstorage 中……拖动标签页拆分能够
 *    新建窗口，类似 chrome。」
 *
 * 这个文件是**不碰 DOM 的那一半**：几何（夹进可视区域、拖、缩放）、对窗口 / 标签页的每一种改法、localStorage 读写。界面在
 * `variants/FloatWindows.tsx`。拆开是为了每一条规则都能单独喂数字测，不必先搭一个浏览器。
 *
 * ## 为什么落在 localStorage，而且只落在这里
 *
 * 第 3 段明说「不在后端或文件中持久化」。浮窗摆在哪、多大、多透明，和 `appearance.ts` 里的栏宽、字号是同一类东西——**这个人怎么
 * 看**，不是这本书是什么，所以同样不进作品包、不走 `/settings`。这里**一个请求都不发**（`floatLayout.test.ts` 数着 `fetch`）。
 *
 * ## 为什么是模块级 store
 *
 * 同 `appearance.ts`：浮窗那一层挂在创作页里，换去故事计划页再回来会卸掉重挂——状态要是住在组件里，开着的窗口换一次页就全收起了，
 * 而那不是刷新（刷新才「一律先最小化」，见 `readStored`）。
 */

/** 可视区域四周各留这么多（作者：「最大不能完全等于 viewport，需要稍微留一些 padding」；CONTROL 给的区间 16–24）。窗口也停在这一圈里面。 */
export const FLOAT_EDGE = 16;

/**
 * 最小多大。宽：左上两颗 22px 的按钮连两边留白（58）、一个标签页（「新标签页」四个字 + 小叉，约 100）、「+」（22）、标签条右边
 * 那截拖动用的空白（至少 28）——加起来 208，取整到 220。高：标签条 34 + 右下滑条那一行 26 + 中间至少留 60 的空白。
 */
export const FLOAT_MIN_WIDTH = 220;
export const FLOAT_MIN_HEIGHT = 120;

/**
 * 透明度最左停在 10%（作者说「5% 或 10% 左右，你自己判断」，CONTROL 定 10%：5% 时滑条和按钮自己也几乎看不见、找不回来）。
 * 存的是**不透明度**：1 = 正常显示（滑条最右），0.1 = 最左。
 */
export const FLOAT_MIN_OPACITY = 0.1;

/** 新建的窗口比已有的错开多少（两个方向各这么多），免得完全叠在上一个上面。 */
export const FLOAT_CASCADE = 28;

/** 标签条多高。拆标签时判断「拖出标签条」、新窗口怎么摆，都按这个数算（不量 DOM：jsdom 里量不出来）。 */
export const FLOAT_TAB_STRIP_HEIGHT = 34;

/** 标签页从标签条左边多远开始：左上两颗按钮（22 + 2 + 22）连两边留白（6 + 6）。拆出来的新窗口按它把标签摆回指针底下。 */
export const FLOAT_TABS_OFFSET = 58;

/** 标签拖出标签条超过这么远才算「拆出去」；不到就是在条里挪顺序（或者回到条里取消拆分）。 */
export const FLOAT_DETACH_DISTANCE = 24;

/** 按下之后挪动超过这么多像素才算拖（同 `CollabDock` 的 `DRAG_THRESHOLD`）。 */
export const FLOAT_DRAG_THRESHOLD = 4;

/**
 * 标签页的名字。这一版每个标签页里什么都没有，所以名字就是占位的「新标签页」——**多个也都叫这个**，不编假内容（CONTROL）。
 */
export const NEW_TAB_TITLE = "新标签页";

/** localStorage 里那一格。带前缀、带版本号：格式改了就换一个号，旧那一份读不出来当没记过，不去猜它。 */
export const FLOAT_LAYOUT_KEY = "navelstar.floatWindows.v1";

export type Viewport = { readonly width: number; readonly height: number };

export type Rect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

export type FloatTab = { readonly id: string; readonly title: string };

export type FloatWindow = Rect & {
  readonly id: string;
  /** 标签页，按标签条上从左到右的顺序。**至少一个**：关掉最后一个 = 关掉这个窗口（`closeTab`）。 */
  readonly tabs: readonly FloatTab[];
  readonly activeTabId: string;
  /** 不透明度，[`FLOAT_MIN_OPACITY`, 1]。 */
  readonly opacity: number;
  readonly minimized: boolean;
};

/** `windows` 的顺序就是上下层：**最后一个在最上面**。 */
export type FloatLayout = { readonly windows: readonly FloatWindow[] };

export const EMPTY_FLOAT_LAYOUT: FloatLayout = { windows: [] };

/* ———————————————————————————— 几何 ———————————————————————————— */

/** 最大多大：可视区域减去四周各一圈 `FLOAT_EDGE`——**不能等于可视区域**。 */
export function floatMaxSize(viewport: Viewport): { width: number; height: number } {
  return {
    width: Math.max(0, viewport.width - 2 * FLOAT_EDGE),
    height: Math.max(0, viewport.height - 2 * FLOAT_EDGE),
  };
}

function clampNumber(value: number, min: number, max: number): number {
  // 窗口比最小值还小（可视区域窄到连最小窗口都放不下）时，**最大值说了算**：窗口不许出可视区域，这一条压在「最小多大」之上。
  if (max < min) return max;
  return Math.min(max, Math.max(min, value));
}

function clampSize(width: number, height: number, viewport: Viewport): { width: number; height: number } {
  const max = floatMaxSize(viewport);
  return {
    width: Math.round(clampNumber(width, FLOAT_MIN_WIDTH, max.width)),
    height: Math.round(clampNumber(height, FLOAT_MIN_HEIGHT, max.height)),
  };
}

/** 默认大小：可视区域宽、高各 1/5（作者第 2 段）；比最小值还小就按最小值。 */
export function defaultFloatSize(viewport: Viewport): { width: number; height: number } {
  return clampSize(viewport.width / 5, viewport.height / 5, viewport);
}

/**
 * 把一个窗口夹进可视区域：**先夹大小、再夹位置**（大小先定下来，位置才知道能往哪放）。位置停在四周那一圈 `FLOAT_EDGE` 里面。
 *
 * 所有「窗口在哪、多大」最后都过这一道：画的时候（可视区域变小了）、拖的时候、缩放的时候、从 localStorage 读回来的时候。
 * **只有这一道**——夹位置的规则要是在拖的那条路上另写一份，两份迟早说不一样的话。
 */
export function fitRect(rect: Rect, viewport: Viewport): Rect {
  const size = clampSize(rect.width, rect.height, viewport);
  return {
    left: Math.round(clampNumber(rect.left, FLOAT_EDGE, viewport.width - FLOAT_EDGE - size.width)),
    top: Math.round(clampNumber(rect.top, FLOAT_EDGE, viewport.height - FLOAT_EDGE - size.height)),
    width: size.width,
    height: size.height,
  };
}

/** 按住标签条拖：整个窗口跟着指针挪 `dx, dy`，出界夹回来。 */
export function moveRect(start: Rect, dx: number, dy: number, viewport: Viewport): Rect {
  return fitRect({ ...start, left: start.left + dx, top: start.top + dy }, viewport);
}

export type Edges = {
  readonly left?: boolean;
  readonly right?: boolean;
  readonly top?: boolean;
  readonly bottom?: boolean;
};

/**
 * 拖边 / 拖角改大小。拖哪一边，**对面那一边不动**：拖左边时右边钉住，宽度变了左边跟着挪。
 *
 * 顺序：先按最小 / 最大夹宽高，再看拖的那一边有没有出那一圈边距——出了就停在边距上，宽高相应让一截。
 */
export function resizeRect(start: Rect, edges: Edges, dx: number, dy: number, viewport: Viewport): Rect {
  const max = floatMaxSize(viewport);
  const right = start.left + start.width;
  const bottom = start.top + start.height;
  let { left, top, width, height } = start;

  if (edges.right) {
    width = clampNumber(start.width + dx, FLOAT_MIN_WIDTH, max.width);
    width = Math.min(width, viewport.width - FLOAT_EDGE - start.left);
  } else if (edges.left) {
    width = clampNumber(start.width - dx, FLOAT_MIN_WIDTH, max.width);
    width = Math.min(width, right - FLOAT_EDGE);
    left = right - width;
  }
  if (edges.bottom) {
    height = clampNumber(start.height + dy, FLOAT_MIN_HEIGHT, max.height);
    height = Math.min(height, viewport.height - FLOAT_EDGE - start.top);
  } else if (edges.top) {
    height = clampNumber(start.height - dy, FLOAT_MIN_HEIGHT, max.height);
    height = Math.min(height, bottom - FLOAT_EDGE);
    top = bottom - height;
  }
  return fitRect({ left, top, width, height }, viewport);
}

/** 不透明度夹进 [10%, 100%]。坏数（NaN、字符串）当 100%：看不见的窗口比多一个看得见的窗口更糟。 */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(FLOAT_MIN_OPACITY, value));
}

/**
 * 指针离这个窗口的标签条（窗口顶上 `FLOAT_TAB_STRIP_HEIGHT` 那一条）有没有超过 `FLOAT_DETACH_DISTANCE`——拖着一个标签页走到这么远，
 * 松手就拆成新窗口；没到（还在条里、或者只是擦着条边）就是在条里挪顺序，拖回来也就取消了。
 */
export function isOutsideTabStrip(rect: Rect, x: number, y: number): boolean {
  const dx = Math.max(rect.left - x, 0, x - (rect.left + rect.width));
  const dy = Math.max(rect.top - y, 0, y - (rect.top + FLOAT_TAB_STRIP_HEIGHT));
  return Math.hypot(dx, dy) > FLOAT_DETACH_DISTANCE;
}

/* ———————————————————————————— 改法 ———————————————————————————— */

export type IdSource = () => string;

const defaultIds: IdSource = () => ulid();

function newTab(ids: IdSource): FloatTab {
  return { id: ids(), title: NEW_TAB_TITLE };
}

function mapWindow(
  layout: FloatLayout,
  windowId: string,
  change: (win: FloatWindow) => FloatWindow | null,
): FloatLayout {
  let touched = false;
  const windows: FloatWindow[] = [];
  for (const win of layout.windows) {
    if (win.id !== windowId) {
      windows.push(win);
      continue;
    }
    const next = change(win);
    if (next !== win) touched = true;
    if (next !== null) windows.push(next);
  }
  return touched ? { windows } : layout;
}

/** 放到最上面（`windows` 的最后一个）。已经在最上面就原样返回——不白写一次 localStorage。 */
function raise(layout: FloatLayout, windowId: string): FloatLayout {
  const index = layout.windows.findIndex((win) => win.id === windowId);
  if (index < 0 || index === layout.windows.length - 1) return layout;
  const win = layout.windows[index];
  return { windows: [...layout.windows.slice(0, index), ...layout.windows.slice(index + 1), win] };
}

/**
 * 新窗口摆在哪：默认大小、可视区域正中，**和已有的任何一个都不完全重叠**——一个挨一个往右下错开 `FLOAT_CASCADE`，
 * 找第一个跟谁都不「差不多同一处」（两个方向都差不到 8px）的位置。已经最小化的也算：点开它的时候不该正好压在新那一个底下。
 */
export function newWindowRect(layout: FloatLayout, viewport: Viewport): Rect {
  const size = defaultFloatSize(viewport);
  const baseLeft = (viewport.width - size.width) / 2;
  const baseTop = (viewport.height - size.height) / 2;
  const taken = (rect: Rect) =>
    layout.windows.some(
      (win) => Math.abs(win.left - rect.left) < 8 && Math.abs(win.top - rect.top) < 8,
    );
  let fallback: Rect | null = null;
  for (let step = 0; step < 24; step += 1) {
    const candidate = fitRect(
      { left: baseLeft + step * FLOAT_CASCADE, top: baseTop + step * FLOAT_CASCADE, ...size },
      viewport,
    );
    if (!taken(candidate)) return candidate;
    fallback ??= candidate;
  }
  // 可视区域窄到每一格都被占了：从正中往左上错开一格，至少不和最上面那个完全重叠。
  const top = layout.windows.at(-1);
  if (top !== undefined) {
    return fitRect({ ...size, left: top.left - FLOAT_CASCADE, top: top.top - FLOAT_CASCADE }, viewport);
  }
  return fallback ?? fitRect({ left: baseLeft, top: baseTop, ...size }, viewport);
}

/** 新建一个浮窗（一个「新标签页」，默认大小，开着，放在最上面）。返回新窗口的 id，好让界面接着聚焦它。 */
export function createWindow(
  layout: FloatLayout,
  viewport: Viewport,
  ids: IdSource = defaultIds,
): { layout: FloatLayout; windowId: string } {
  const tab = newTab(ids);
  const win: FloatWindow = {
    id: ids(),
    ...newWindowRect(layout, viewport),
    tabs: [tab],
    activeTabId: tab.id,
    opacity: 1,
    minimized: false,
  };
  return { layout: { windows: [...layout.windows, win] }, windowId: win.id };
}

/** 关闭：窗口连同它所有的标签页一起没了（这一版里面是空的，不用确认）。 */
export function closeWindow(layout: FloatLayout, windowId: string): FloatLayout {
  return mapWindow(layout, windowId, () => null);
}

/** 最小化：收起来，列表里还在。位置、大小、透明度一样都不动——再点开就在原处（作者第 1 段「有记忆」）。 */
export function minimizeWindow(layout: FloatLayout, windowId: string): FloatLayout {
  return mapWindow(layout, windowId, (win) => (win.minimized ? win : { ...win, minimized: true }));
}

/** 聚焦：最小化了的先打开，然后放到最上面。点窗口任何一处、从列表点那一行、列表上的「放大」走的都是它。 */
export function focusWindow(layout: FloatLayout, windowId: string): FloatLayout {
  const opened = mapWindow(layout, windowId, (win) => (win.minimized ? { ...win, minimized: false } : win));
  return raise(opened, windowId);
}

export function setWindowRect(layout: FloatLayout, windowId: string, rect: Rect): FloatLayout {
  return mapWindow(layout, windowId, (win) =>
    win.left === rect.left && win.top === rect.top && win.width === rect.width && win.height === rect.height
      ? win
      : { ...win, ...rect },
  );
}

export function setWindowOpacity(layout: FloatLayout, windowId: string, opacity: number): FloatLayout {
  const next = clampOpacity(opacity);
  return mapWindow(layout, windowId, (win) => (win.opacity === next ? win : { ...win, opacity: next }));
}

/** 标签条末尾的「+」：在最后面开一个新标签页，并切过去。 */
export function addTab(layout: FloatLayout, windowId: string, ids: IdSource = defaultIds): FloatLayout {
  return mapWindow(layout, windowId, (win) => {
    const tab = newTab(ids);
    return { ...win, tabs: [...win.tabs, tab], activeTabId: tab.id };
  });
}

export function activateTab(layout: FloatLayout, windowId: string, tabId: string): FloatLayout {
  return mapWindow(layout, windowId, (win) =>
    win.activeTabId === tabId || !win.tabs.some((tab) => tab.id === tabId) ? win : { ...win, activeTabId: tabId },
  );
}

/**
 * 关一个标签页。关的是当前那一个就切到它右边那个（没有右边就左边，同 Chrome）。**关掉最后一个 = 关掉这个窗口**：
 * 一个没有标签页的窗口什么都不是，留着只会在列表里多一行「(0)」。
 */
export function closeTab(layout: FloatLayout, windowId: string, tabId: string): FloatLayout {
  return mapWindow(layout, windowId, (win) => {
    const index = win.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return win;
    const tabs = win.tabs.filter((tab) => tab.id !== tabId);
    if (tabs.length === 0) return null;
    const activeTabId =
      win.activeTabId === tabId ? (tabs[index] ?? tabs[index - 1]).id : win.activeTabId;
    return { ...win, tabs, activeTabId };
  });
}

/** 在标签条里左右拖：把这个标签页挪到第 `toIndex` 个。 */
export function moveTab(layout: FloatLayout, windowId: string, tabId: string, toIndex: number): FloatLayout {
  return mapWindow(layout, windowId, (win) => {
    const from = win.tabs.findIndex((tab) => tab.id === tabId);
    const to = Math.max(0, Math.min(win.tabs.length - 1, toIndex));
    if (from < 0 || from === to) return win;
    const tabs = [...win.tabs];
    const [moved] = tabs.splice(from, 1);
    tabs.splice(to, 0, moved);
    return { ...win, tabs };
  });
}

/**
 * 把一个标签页拖出标签条拆成新窗口（同 Chrome）：新窗口**大小同原来那个窗口**、摆在 `at`（左上角，会夹进可视区域）、
 * 透明度同原来那个、开着、在最上面；原窗口少这一个标签页。
 *
 * **只剩一个标签页时不拆**，原样返回：那时候拖它就是拖整个窗口（界面那一层走 `moveRect`），拆出来只会是一个一模一样的窗口
 * 加一个空壳。
 */
export function detachTab(
  layout: FloatLayout,
  windowId: string,
  tabId: string,
  at: { left: number; top: number },
  viewport: Viewport,
  ids: IdSource = defaultIds,
): { layout: FloatLayout; windowId: string | null } {
  const source = layout.windows.find((win) => win.id === windowId);
  if (source === undefined || source.tabs.length < 2) return { layout, windowId: null };
  const tab = source.tabs.find((one) => one.id === tabId);
  if (tab === undefined) return { layout, windowId: null };
  const shrunk = closeTab(layout, windowId, tabId);
  const win: FloatWindow = {
    id: ids(),
    ...fitRect({ left: at.left, top: at.top, width: source.width, height: source.height }, viewport),
    tabs: [tab],
    activeTabId: tab.id,
    opacity: source.opacity,
    minimized: false,
  };
  return { layout: { windows: [...shrunk.windows, win] }, windowId: win.id };
}

/** 窗口当前那个标签页（列表那一行印的就是它的名字）。 */
export function activeTabOf(win: FloatWindow): FloatTab {
  return win.tabs.find((tab) => tab.id === win.activeTabId) ?? win.tabs[0];
}

/* ———————————————————————————— 记忆（localStorage） ———————————————————————————— */

type Stored = { v: 1; windows: FloatWindow[] };

function serialize(layout: FloatLayout): string {
  const stored: Stored = { v: 1, windows: [...layout.windows] };
  return JSON.stringify(stored);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 读回来的那一份**逐项过筛**（同 `appearance.ts` 的 `sanitize`）：那串字可能是上一版程序写的、人手改的、写到一半断掉的。
 * 认不出来的窗口整个丢掉，不去猜；认得出来的：
 *
 * - **一律先最小化**（作者第 1 段「平时默认不打开」：进页面时正文上不冒出窗口；从列表点开，就在上次的位置、上次的大小）；
 * - 位置大小先夹进**这一刻**的可视区域（上次可能是在更大的屏幕上开的）；
 * - 标签页、当前是哪一个、透明度、上下层顺序照记下的。
 */
export function parseStoredLayout(raw: unknown, viewport: Viewport): FloatLayout {
  if (typeof raw !== "object" || raw === null) return EMPTY_FLOAT_LAYOUT;
  const list = (raw as { windows?: unknown }).windows;
  if (!Array.isArray(list)) return EMPTY_FLOAT_LAYOUT;
  const seen = new Set<string>();
  const windows: FloatWindow[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== "string" || value.id === "" || seen.has(value.id)) continue;
    if (!Array.isArray(value.tabs)) continue;
    const tabs: FloatTab[] = [];
    for (const tab of value.tabs) {
      if (typeof tab !== "object" || tab === null) continue;
      const { id, title } = tab as Record<string, unknown>;
      if (typeof id !== "string" || id === "" || seen.has(id) || typeof title !== "string") continue;
      seen.add(id);
      tabs.push({ id, title });
    }
    if (tabs.length === 0) continue;
    if (![value.left, value.top, value.width, value.height].every(isFiniteNumber)) continue;
    seen.add(value.id);
    const activeTabId =
      typeof value.activeTabId === "string" && tabs.some((tab) => tab.id === value.activeTabId)
        ? value.activeTabId
        : tabs[0].id;
    windows.push({
      id: value.id,
      ...fitRect(
        {
          left: value.left as number,
          top: value.top as number,
          width: value.width as number,
          height: value.height as number,
        },
        viewport,
      ),
      tabs,
      activeTabId,
      opacity: clampOpacity(isFiniteNumber(value.opacity) ? value.opacity : 1),
      minimized: true,
    });
  }
  return windows.length === 0 ? EMPTY_FLOAT_LAYOUT : { windows };
}

function currentViewport(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * 读不到（隐私模式、被禁用、取用本身就抛）、内容坏了（不是 JSON、形状不对）：**当什么都没记**，照样能用，不报错——作者没做错
 * 什么，列表里照样有「新建窗口」。
 */
function readStored(viewport: Viewport): FloatLayout {
  try {
    const raw = window.localStorage.getItem(FLOAT_LAYOUT_KEY);
    if (raw === null) return EMPTY_FLOAT_LAYOUT;
    return parseStoredLayout(JSON.parse(raw), viewport);
  } catch {
    return EMPTY_FLOAT_LAYOUT;
  }
}

function writeStored(layout: FloatLayout): void {
  try {
    window.localStorage.setItem(FLOAT_LAYOUT_KEY, serialize(layout));
  } catch {
    // 存不下就这一次不存。屏幕上已经按新的画了，下次打开回到上一次存下的那一份——这比在作者拖窗口时弹一个他帮不上忙的错要好。
  }
}

let current: FloatLayout = EMPTY_FLOAT_LAYOUT;
let loaded = false;
const listeners = new Set<() => void>();

function load(): void {
  if (loaded) return;
  loaded = true;
  current = readStored(currentViewport());
}

export function getFloatLayout(): FloatLayout {
  load();
  return current;
}

/** 改一次布局：`change` 拿到当前那一份、交回新的一份；交回的是同一份就什么都不做（不写 localStorage、不重画）。 */
export function updateFloatLayout(change: (layout: FloatLayout) => FloatLayout): void {
  load();
  const next = change(current);
  if (next === current) return;
  current = next;
  writeStored(current);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFloatLayout(): FloatLayout {
  return useSyncExternalStore(subscribe, getFloatLayout, () => EMPTY_FLOAT_LAYOUT);
}

/** 只给测试：抹回空的，**并且忘掉「已经读过」**，好让下一条用例重新读一次。 */
export function resetFloatLayoutStore(): void {
  current = EMPTY_FLOAT_LAYOUT;
  loaded = false;
  try {
    window.localStorage.removeItem(FLOAT_LAYOUT_KEY);
  } catch {
    /* 读写不了就算了，`current` 已经回到空的。 */
  }
  listeners.forEach((listener) => listener());
}

/**
 * 只给测试：忘掉「已经读过」，**但不抹 localStorage**——等于刷新一次页面。判「刷新之后都还在、都是最小化」要它：只看内存里那一份的话，
 * 没存下去也照样对。
 */
export function reloadFloatLayoutStore(): void {
  current = EMPTY_FLOAT_LAYOUT;
  loaded = false;
  listeners.forEach((listener) => listener());
}
