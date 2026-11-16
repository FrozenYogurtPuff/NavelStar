import { useSyncExternalStore } from "react";
import { isCardKind, sameRef, type CardRef } from "./cardRef";
import { ulid } from "./ids";

/**
 * 正文界面的浮窗。外壳照作者 2026-09-29 那三段话（后一段覆盖前一段）；~~这一版只有外壳~~——标签页里现在放卡片（见下）：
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
 * 标签页里放的是**一张卡**（`FloatTab.card`，设计 `docs/float-cards-design.md` §8）：哪一类的哪一条，卡本身怎么读、怎么画在
 * `cardTemplates.ts` / `variants/FloatCard.tsx`。这里只记「这个标签页开着哪张卡」。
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

/**
 * 滑条上那一个数（不透明度 s）落到窗口上是两层（作者 09-29：「浮窗内正文（卡片中间区域与侧边栏文字）的透明度衰减应比其它部分（主要是
 * 背景和按钮）慢，建议文字衰减速度是背景区域的一半。如，都是100%，当调整滑块到80%的时候，浮窗背景是80%，而正文是90%」）：
 *
 * - `shell` = s：窗口的底色、描边、投影，标签条、卡片顶上那一条按钮、滑条那一行；
 * - `text` = (1 + s) / 2：卡片中间那一块（嵌进来的正文编辑器、只读格子、链接小签）和侧栏里的字。最左 s = 0.1 时是 0.55。
 * - `backgroundInText` = s / text：文字那一层里面自己带底色的几块（嵌进来的正文编辑器的底色、正文框的底色）——它们坐在不透明度为 `text`
 *   的那一层里，自己再乘上这个数，看起来就是 s，跟着背景走。
 *
 * **两层不许相乘**：文字那一层的祖先上不能再挂 s（父层的 opacity 会乘到所有子元素上，子元素没法比父层更不透明），所以窗口那一层自己
 * 不挂 opacity，底色 / 描边 / 投影用带透明度的颜色。
 */
export function floatOpacities(slider: number): { shell: number; text: number; backgroundInText: number } {
  const shell = clampOpacity(slider);
  const text = (1 + shell) / 2;
  return { shell, text, backgroundInText: shell / text };
}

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
 * 空白标签页（还没开卡）的名字。**多个也都叫这个**，不编假内容（CONTROL）。开了卡之后标签名是卡的标题（`FloatWindows` 现取）。
 */
export const NEW_TAB_TITLE = "新标签页";

/**
 * localStorage 里那一格，**按书分开**：`navelstar.floatWindows.v2:<包名>`（设计 §8）。书在书架上按包名认（`packages/library.ts` 的
 * `samePackage`），`Work` 自己没有 id，只有 `packageName`。每本书各一份布局：换过去就是那本书的窗口，不会出现「上一本书的卡」。
 *
 * 带前缀、带版本号：格式改了就换一个号。
 */
export const FLOAT_LAYOUT_KEY_PREFIX = "navelstar.floatWindows.v2:";

export function floatLayoutKey(packageName: string): string {
  return `${FLOAT_LAYOUT_KEY_PREFIX}${packageName}`;
}

/**
 * 上一版（外壳那一单）的那一格：全应用一份、不分书、标签页里没有卡。第一次读 v2 时迁给**当时开着的这本书**（位置、大小、透明度、
 * 标签页顺序都留着，标签页全是空白的），然后删掉——只迁一次，不会再迁给第二本书。
 */
export const FLOAT_LAYOUT_V1_KEY = "navelstar.floatWindows.v1";

export type Viewport = { readonly width: number; readonly height: number };

export type Rect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

/**
 * 一个标签页。
 *
 * - `card`：开着哪张卡；`null` = 空白标签页。
 * - `title`：**最后一次看到的名字**。卡还在时标签名永远现取（改了名标签跟着变），卡没了才拿它来说「原来是哪一张」
 *   （`FloatWindows` 每次画完把现取的名字同步回来，`syncTabTitles`）。空白标签页是 `NEW_TAB_TITLE`。
 * - `page`：这一页装的是一个**整页标签**（第三期，作者 11-16「全部都做、设置不做」：从标签栏拖出来的协作、历史、时序图、大纲、时间轴、故事线……），值是那个标签的 id
 *   （标签本身住在标签页那一层的 `TabsState.floating` 里，页记忆、导航快照、协作格那一份都按这个 id 记）。这时 `card` 是 `null`、`title` 是最后一次看到的标签名。
 */
export type FloatTab = { readonly id: string; readonly card: CardRef | null; readonly title: string; readonly page?: string };

export type FloatWindow = Rect & {
  readonly id: string;
  /** 标签页，按标签条上从左到右的顺序。**至少一个**：关掉最后一个 = 关掉这个窗口（`closeTab`）。 */
  readonly tabs: readonly FloatTab[];
  readonly activeTabId: string;
  /** 不透明度，[`FLOAT_MIN_OPACITY`, 1]。 */
  readonly opacity: number;
  readonly minimized: boolean;
  /**
   * 目录侧栏（☰）开着没有，按窗口记（设计 §3）。**窗口里有了一个空白标签页就打开**（新建窗口、「+」、换回空白）：空白标签页要挑卡，
   * 目录就该在眼前。窄窗口里开一张卡就收起（界面那一层按窗口宽度决定，`FloatWindows`）。
   */
  readonly sidebarOpen: boolean;
  /** 这个窗口里最近关掉 / 换掉的几张卡，最近的在前，最多 `FLOAT_RECENT_LIMIT` 张（空白标签页上列出来，设计 §4）。 */
  readonly recent: readonly CardRef[];
};

/** 「最近打开的」最多记几张。 */
export const FLOAT_RECENT_LIMIT = 10;

/**
 * 窗口多宽起，目录侧栏贴在左边**挤**内容（固定、开卡之后不收）；比它窄就**盖**在内容上（抽屉，开一张卡就收起）。设计 §3：520。
 * 按窗口自己的宽度算（每个窗口各算各的），不是按可视区域。
 */
export const FLOAT_SIDEBAR_BREAKPOINT = 520;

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

/*
  ~~`FLOAT_LIST_GAP`、`FloatListPlacement`、`floatListPlacement`（浮窗按钮被拖到哪，窗口列表跟着它在上 / 下、往左 / 往右弹，不出可视区）~~——作者 11-14
  批的左侧导航：浮窗那一项挪进图标栏左下角、不能拖了，列表固定往右弹、底边对齐（`FloatWindows.tsx` 的 `FloatLauncher`），这一算法没人用了。
*/

/* ———————————————————————————— 改法 ———————————————————————————— */

export type IdSource = () => string;

const defaultIds: IdSource = () => ulid();

function newTab(ids: IdSource): FloatTab {
  return { id: ids(), card: null, title: NEW_TAB_TITLE };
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
    sidebarOpen: true,
    recent: [],
  };
  return { layout: { windows: [...layout.windows, win] }, windowId: win.id };
}

/**
 * 从标签栏拖出来变成浮窗（第三期）：新建一个浮窗、摆在 `rect`（会夹进可视区域）、里面一个标签页装着 `tab`（一张卡，或一个整页标签），开着、在最上面。
 * 整页标签的窗口不开目录侧栏那一格（`sidebarOpen` 在整页那里管的是这一页自己的列表，缺省开着）；卡的照新建窗口（开一张卡，侧栏收着）。
 */
export function createWindowWith(
  layout: FloatLayout,
  rect: Rect,
  viewport: Viewport,
  tab: { card: CardRef | null; title: string; page?: string },
  ids: IdSource = defaultIds,
): { layout: FloatLayout; windowId: string; tabId: string } {
  const made: FloatTab = tab.page === undefined ? { id: ids(), card: tab.card, title: tab.title } : { id: ids(), card: null, title: tab.title, page: tab.page };
  const win: FloatWindow = {
    id: ids(),
    ...fitRect(rect, viewport),
    tabs: [made],
    activeTabId: made.id,
    opacity: 1,
    minimized: false,
    sidebarOpen: tab.page !== undefined,
    recent: [],
  };
  return { layout: { windows: [...layout.windows, win] }, windowId: win.id, tabId: made.id };
}

/** 装着整页标签 `page` 的那个标签页在哪个窗口（没有是 `null`）。 */
export function findPageTab(layout: FloatLayout, page: string): { win: FloatWindow; tab: FloatTab } | null {
  for (const win of layout.windows) {
    const tab = win.tabs.find((one) => one.page === page);
    if (tab !== undefined) return { win, tab };
  }
  return null;
}

/** 把装着整页标签 `page` 的那个窗口摆到眼前（最小化了的先打开、放到最上面）、切到那个标签页。本来就是这样就原样返回。 */
export function revealPage(layout: FloatLayout, page: string): FloatLayout {
  const found = findPageTab(layout, page);
  if (found === null) return layout;
  const raised = found.win.minimized || layout.windows.at(-1)?.id !== found.win.id ? focusWindow(layout, found.win.id) : layout;
  return activateTab(raised, found.win.id, found.tab.id);
}

/** 此刻看得见的整页标签：每个没最小化的窗口当前那一页装着的那一个。 */
export function shownPages(layout: FloatLayout): ReadonlySet<string> {
  const shown = new Set<string>();
  for (const win of layout.windows) {
    if (win.minimized) continue;
    const page = activeTabOf(win).page;
    if (page !== undefined) shown.add(page);
  }
  return shown;
}

/** 全部整页标签（每个窗口、每个标签页）。 */
export function allPages(layout: FloatLayout): ReadonlySet<string> {
  return new Set(layout.windows.flatMap((win) => win.tabs.flatMap((tab) => (tab.page === undefined ? [] : [tab.page]))));
}

/**
 * 一个标签页拖回标签栏（第三期）：从窗口里拿走——同关掉（关的是当前那个就切到旁边、最后一个连窗口一起没了），但**不记进「最近打开的」**：那张卡是挪去了标签栏，不是关掉。
 */
export function takeTab(layout: FloatLayout, windowId: string, tabId: string): FloatLayout {
  const source = layout.windows.find((win) => win.id === windowId);
  if (source === undefined) return layout;
  const shrunk = closeTab(layout, windowId, tabId);
  return mapWindow(shrunk, windowId, (one) => (one.recent === source.recent ? one : { ...one, recent: source.recent }));
}

/** 对账：装着的整页标签不在 `keep` 里（标签页那一层已经没有它了）的那几个标签页拿掉（同 `takeTab`）。都在就原样返回。 */
export function dropMissingPages(layout: FloatLayout, keep: ReadonlySet<string>): FloatLayout {
  let next = layout;
  for (const win of layout.windows) {
    for (const tab of win.tabs) if (tab.page !== undefined && !keep.has(tab.page)) next = takeTab(next, win.id, tab.id);
  }
  return next;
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

/** 标签条末尾的「+」：在最后面开一个新标签页，并切过去。空白标签页要挑卡，目录跟着打开。 */
export function addTab(layout: FloatLayout, windowId: string, ids: IdSource = defaultIds): FloatLayout {
  return mapWindow(layout, windowId, (win) => {
    const tab = newTab(ids);
    return { ...win, tabs: [...win.tabs, tab], activeTabId: tab.id, sidebarOpen: true };
  });
}

/**
 * ⌘ / Ctrl 点、中键点一张卡：**后台**新开一个标签页（同 Chrome），当前那一页不动、也不切过去——只有当前那个标签页进上下文（F5），
 * 后台开的不会悄悄多塞一条进去（设计 §4）。新标签页排在最后面（同「+」）。
 */
export function openCardInNewTab(
  layout: FloatLayout,
  windowId: string,
  card: CardRef,
  title: string,
  ids: IdSource = defaultIds,
): FloatLayout {
  return mapWindow(layout, windowId, (win) => ({
    ...win,
    tabs: [...win.tabs, { id: ids(), card, title }],
  }));
}

/** 目录侧栏开 / 收。已经是这样就原样返回。 */
export function setSidebarOpen(layout: FloatLayout, windowId: string, open: boolean): FloatLayout {
  return mapWindow(layout, windowId, (win) => (win.sidebarOpen === open ? win : { ...win, sidebarOpen: open }));
}

/** 记一张「最近打开的」：挪到最前面，同一张只留一次，多了丢最旧的。 */
function withRecent(win: FloatWindow, card: CardRef | null): FloatWindow {
  if (card === null) return win;
  const recent = [card, ...win.recent.filter((one) => !sameRef(one, card))].slice(0, FLOAT_RECENT_LIMIT);
  return { ...win, recent };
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
    // 关掉的那一页开着卡：记进「最近打开的」。
    return withRecent({ ...win, tabs, activeTabId }, win.tabs[index].card);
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
    // 侧栏开没开照原来那个窗口；「最近打开的」是那个窗口的，不跟着走。
    sidebarOpen: source.sidebarOpen,
    recent: [],
  };
  // 拆出去不是「关掉」：原窗口的「最近打开的」里不记这一张（`closeTab` 会记，这里撤回那一笔）。
  const kept = mapWindow(shrunk, windowId, (one) => (one.recent === source.recent ? one : { ...one, recent: source.recent }));
  return { layout: { windows: [...kept.windows, win] }, windowId: win.id };
}

/** 窗口当前那个标签页（列表那一行印的就是它的名字）。 */
export function activeTabOf(win: FloatWindow): FloatTab {
  return win.tabs.find((tab) => tab.id === win.activeTabId) ?? win.tabs[0];
}

/**
 * 在这个标签页里打开一张卡（`card` 是 `null` 就是换回空白标签页）。**换掉这一页**，不多开一个（设计 §4：点一下 = 在当前标签页
 * 打开，同浏览器点链接）。`title` 是这一刻卡的名字，记下来给「卡没了」那时候用。已经是这张卡、名字也一样就原样返回。
 */
export function openCardInTab(
  layout: FloatLayout,
  windowId: string,
  tabId: string,
  card: CardRef | null,
  title: string,
): FloatLayout {
  return mapWindow(layout, windowId, (win) => {
    const index = win.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return win;
    const tab = win.tabs[index];
    if (sameRef(tab.card, card) && tab.title === title) return win;
    const tabs = [...win.tabs];
    tabs[index] = { ...tab, card, title };
    // 换掉的那一张记进「最近打开的」（同一张卡只是名字变了不算换）。
    return sameRef(tab.card, card) ? { ...win, tabs } : withRecent({ ...win, tabs }, tab.card);
  });
}

/**
 * 把每个开着卡的标签页记下的名字对上卡此刻的名字（`titleOf` 交回 `undefined` = 卡不在了，那一页的名字**不动**——它就是「原来
 * 是哪一张」）。一个都没变就原样返回，不白写一次 localStorage。
 */
export function syncTabTitles(
  layout: FloatLayout,
  titleOf: (card: CardRef) => string | undefined,
  pageTitleOf: (page: string) => string | undefined = () => undefined,
): FloatLayout {
  let touched = false;
  const windows = layout.windows.map((win) => {
    let changed = false;
    const tabs = win.tabs.map((tab) => {
      // 整页标签（第三期）：记下标签页那一层此刻给它的名字（那一页不在了还能说原来是哪一页）。
      if (tab.page !== undefined) {
        const title = pageTitleOf(tab.page);
        if (title === undefined || title === tab.title) return tab;
        changed = true;
        return { ...tab, title };
      }
      if (tab.card === null) return tab;
      const title = titleOf(tab.card);
      if (title === undefined || title === tab.title) return tab;
      changed = true;
      return { ...tab, title };
    });
    if (!changed) return win;
    touched = true;
    return { ...win, tabs };
  });
  return touched ? { windows } : layout;
}

/**
 * live 带作者去看一条笔记提议（G 单，`LivePlace` 的 `notes`）：笔记只在浮窗里，跳过去 = 把一个浮窗摆到眼前、目录侧栏打开。
 *
 * - 用最上面那个窗口（最小化了的先打开）；一个都没有就新建一个（同常驻那颗按钮）。
 * - `card` 给了（改正文那一类）：哪个窗口的哪个标签页已经开着它就切过去；没有就在最上面那个窗口**新开一页**并切过去——不换掉作者
 *   当前那一页（那一页开着什么是作者的事，live 看完它还得在）。
 * - 一样都不用动就原样返回（同一条来回看不白写 localStorage）。
 */
export function revealInFloat(
  layout: FloatLayout,
  viewport: Viewport,
  card: CardRef | null,
  title: string,
  ids: IdSource = defaultIds,
): FloatLayout {
  if (card !== null) {
    const holder = layout.windows.find((win) => win.tabs.some((tab) => sameRef(tab.card, card)));
    if (holder !== undefined) {
      const tab = holder.tabs.find((one) => sameRef(one.card, card))!;
      const focused = holder.minimized || layout.windows.at(-1)?.id !== holder.id ? focusWindow(layout, holder.id) : layout;
      return activateTab(focused, holder.id, tab.id);
    }
  }
  let next = layout;
  let windowId = next.windows.at(-1)?.id;
  if (windowId === undefined) {
    const made = createWindow(next, viewport, ids);
    next = made.layout;
    windowId = made.windowId;
  } else if (next.windows.at(-1)?.minimized === true) {
    next = focusWindow(next, windowId);
  }
  next = setSidebarOpen(next, windowId, true);
  if (card === null) return next;
  const tabId = ids();
  next = mapWindow(next, windowId, (win) => ({ ...win, tabs: [...win.tabs, { id: tabId, card, title }], activeTabId: tabId }));
  return next;
}

/* ———————————————————————————— 记忆（localStorage） ———————————————————————————— */

type Stored = { v: 2; windows: FloatWindow[] };

function serialize(layout: FloatLayout): string {
  const stored: Stored = { v: 2, windows: [...layout.windows] };
  return JSON.stringify(stored);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 标签页上记的那张卡。认不出来（类名不在那十二类里、id 不是串）当空白标签页，不去猜——标签页本身留着。 */
function parseCard(raw: unknown): CardRef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { kind, id } = raw as Record<string, unknown>;
  if (!isCardKind(kind) || typeof id !== "string" || id === "") return null;
  return { kind, id };
}

/**
 * 逐项过筛（同 `appearance.ts` 的 `sanitize`）：那串字可能是上一版程序写的、人手改的、写到一半断掉的。认不出来的窗口整个丢掉，不去猜。
 * **只过筛，不夹、不改开合**——v1 迁移要原样搬过去（位置在这一刻的可视区域外也照搬，读出来的那一刻再夹）。
 */
function sanitizeWindows(raw: unknown): FloatWindow[] {
  if (typeof raw !== "object" || raw === null) return [];
  const list = (raw as { windows?: unknown }).windows;
  if (!Array.isArray(list)) return [];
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
      const { id, title, card, page } = tab as Record<string, unknown>;
      if (typeof id !== "string" || id === "" || seen.has(id) || typeof title !== "string") continue;
      seen.add(id);
      // 整页标签（第三期）：只认一个非空的 id；它在不在标签页那一层由那一层对账（`dropMissingPages`）。
      tabs.push(typeof page === "string" && page !== "" ? { id, card: null, title, page } : { id, card: parseCard(card), title });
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
      left: value.left as number,
      top: value.top as number,
      width: value.width as number,
      height: value.height as number,
      tabs,
      activeTabId,
      opacity: clampOpacity(isFiniteNumber(value.opacity) ? value.opacity : 1),
      minimized: value.minimized === true,
      // F1 那一版没有这两格：侧栏当收着，「最近打开的」当空的。
      sidebarOpen: value.sidebarOpen === true,
      recent: Array.isArray(value.recent)
        ? value.recent
            .map(parseCard)
            .filter((card): card is CardRef => card !== null)
            .filter((card, place, all) => all.findIndex((one) => sameRef(one, card)) === place)
            .slice(0, FLOAT_RECENT_LIMIT)
        : [],
    });
  }
  return windows;
}

/**
 * 读回来的那一份，过筛之后：
 *
 * - **一律先最小化**（作者第 1 段「平时默认不打开」：进页面时正文上不冒出窗口；从列表点开，就在上次的位置、上次的大小）；
 * - 位置大小先夹进**这一刻**的可视区域（上次可能是在更大的屏幕上开的）；
 * - 标签页（连同各自开着哪张卡）、当前是哪一个、透明度、上下层顺序照记下的。
 */
export function parseStoredLayout(raw: unknown, viewport: Viewport): FloatLayout {
  const windows = sanitizeWindows(raw).map((win) => ({ ...win, ...fitRect(win, viewport), minimized: true }));
  return windows.length === 0 ? EMPTY_FLOAT_LAYOUT : { windows };
}

/**
 * 别的窗口写下的那一份（`incoming`，`parseStoredLayout` 读出来的：过了筛、夹进这一刻的可视区域、一律最小化）落到这一页上：有哪些窗口、
 * 在哪、多大、多透明、开着哪几页、上下层，照那边的；两样留这一页自己的——
 *
 * - **开没开**（`minimized`）：这一页认得的窗口照这一页的，那边新开的窗口在这边是最小化的（同刷新：正文上不冒出窗口）。照那边的话，
 *   那边一动，这边开着的窗口全收起来。
 * - **标签页记下的名字**（同一个标签页、同一张卡）：照这一页的。名字是每一页按自己手里那本书现取、画完同步回来的（`syncTabTitles`），
 *   两页手里的书可能不一样（那边改了卡名，这边没刷新还是旧的）：照那边的名字，这边一画又同步回自己的、写下去，那边收到再同步回去——
 *   两页来回写个没完。
 */
export function adoptStoredLayout(local: FloatLayout, incoming: FloatLayout): FloatLayout {
  const mine = new Map(local.windows.map((win) => [win.id, win]));
  const myTabs = new Map(local.windows.flatMap((win) => win.tabs.map((tab) => [tab.id, tab] as const)));
  const windows = incoming.windows.map((win) => {
    const tabs = win.tabs.map((tab) => {
      const known = myTabs.get(tab.id);
      return known !== undefined && sameRef(known.card, tab.card) && known.title !== tab.title ? { ...tab, title: known.title } : tab;
    });
    return { ...win, tabs, minimized: mine.get(win.id)?.minimized ?? win.minimized };
  });
  return windows.length === 0 ? EMPTY_FLOAT_LAYOUT : { windows };
}

function currentViewport(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight };
}

/**
 * v1 那一格还在：迁给这本书（它还没有自己那一份的话），然后删掉。**原样搬**窗口（`sanitizeWindows`，不夹不改），标签页全成空白的——
 * v1 的标签页里本来就什么都没有。写不进去（存满了）就这一次不迁、v1 留着下次再试；v1 是坏的（不是 JSON）就直接删，它什么都认不出来。
 * 这本书已经有 v2 了，v1 也删：它只该迁一次，留着就会迁给下一本还没有布局的书。
 */
function migrateV1(storage: Storage, packageName: string, hasOwn: boolean): string | null {
  const legacy = storage.getItem(FLOAT_LAYOUT_V1_KEY);
  if (legacy === null) return null;
  if (hasOwn) {
    storage.removeItem(FLOAT_LAYOUT_V1_KEY);
    return null;
  }
  let windows: FloatWindow[];
  try {
    windows = sanitizeWindows(JSON.parse(legacy));
  } catch {
    storage.removeItem(FLOAT_LAYOUT_V1_KEY);
    return null;
  }
  // 标签页全是空白的：侧栏开着（空白标签页要挑卡）。
  const moved = serialize({
    windows: windows.map((win) => ({ ...win, sidebarOpen: true, tabs: win.tabs.map((tab) => ({ ...tab, card: null })) })),
  });
  storage.setItem(floatLayoutKey(packageName), moved);
  storage.removeItem(FLOAT_LAYOUT_V1_KEY);
  return moved;
}

/**
 * 读不到（隐私模式、被禁用、取用本身就抛）、内容坏了（不是 JSON、形状不对）：**当什么都没记**，照样能用，不报错——作者没做错
 * 什么，列表里照样有「新建窗口」。
 */
function readStored(packageName: string, viewport: Viewport): FloatLayout {
  try {
    const storage = window.localStorage;
    const own = storage.getItem(floatLayoutKey(packageName));
    let raw: string | null = own;
    try {
      raw = migrateV1(storage, packageName, own !== null) ?? own;
    } catch {
      // 迁不动（写不进去）：这一次照自己那一份读，v1 留着。
    }
    if (raw === null) return EMPTY_FLOAT_LAYOUT;
    return parseStoredLayout(JSON.parse(raw), viewport);
  } catch {
    return EMPTY_FLOAT_LAYOUT;
  }
}

function writeStored(packageName: string, layout: FloatLayout): void {
  try {
    window.localStorage.setItem(floatLayoutKey(packageName), serialize(layout));
  } catch {
    // 存不下就这一次不存。屏幕上已经按新的画了，下次打开回到上一次存下的那一份——这比在作者拖窗口时弹一个他帮不上忙的错要好。
  }
}

/** 这会儿开着哪本书（包名）。浮窗那一层画的时候报上来（`useFloatLayout`）；没报过（`null`）就只在内存里，不落 localStorage。 */
let book: string | null = null;
let current: FloatLayout = EMPTY_FLOAT_LAYOUT;
let loaded = false;
const listeners = new Set<() => void>();

function load(): void {
  if (loaded) return;
  loaded = true;
  current = book === null ? EMPTY_FLOAT_LAYOUT : readStored(book, currentViewport());
}

/**
 * 换到这本书。换了就忘掉内存里那一份，下一次读的时候读这本书自己那一格（同刷新：读回来的一律最小化）。同一本书什么都不做。
 *
 * **不通知**：它在 `useFloatLayout` 的取值里被调（那时 React 正在画，通知就是在画的时候改别的组件），换书之后那一次取值本身就会读到
 * 新那一份。
 */
export function bindFloatLayoutBook(packageName: string): void {
  if (book === packageName) return;
  book = packageName;
  loaded = false;
  current = EMPTY_FLOAT_LAYOUT;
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
  if (book !== null) writeStored(book, current);
  listeners.forEach((listener) => listener());
}

/**
 * 别的窗口改了这本书的布局（同 `appearance.ts` 的 `onStorage`，理由也同：不听的话这一页手里一直是开页时那一份，这边一动窗口就把那边
 * 改的整份盖掉）。重读、过筛，开没开和标签页的名字留这一页的（`adoptStoredLayout`），通知重画，**不写回去**。
 *
 * 只认这本书那一格（`key === null` 是那边 `localStorage.clear()`，也算）；键被清掉回空的。还没报过是哪本书、还没读过：不用管，头一次读的
 * 就是那边写下的那一份。
 */
function onStorage(event: StorageEvent): void {
  if (book === null || !loaded) return;
  if (event.key !== null && event.key !== floatLayoutKey(book)) return;
  let incoming = EMPTY_FLOAT_LAYOUT;
  try {
    if (event.newValue !== null) incoming = parseStoredLayout(JSON.parse(event.newValue), currentViewport());
  } catch {
    // 不是 JSON：同开页时读到坏的，当什么都没记。
  }
  current = adoptStoredLayout(current, incoming);
  listeners.forEach((listener) => listener());
}

if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 这本书的布局。包名就是书（`session.planWork.packageName`）。 */
export function useFloatLayout(packageName: string): FloatLayout {
  return useSyncExternalStore(
    subscribe,
    () => {
      bindFloatLayoutBook(packageName);
      return getFloatLayout();
    },
    () => EMPTY_FLOAT_LAYOUT,
  );
}

/** 只给测试：抹回空的（连同所有书那几格和 v1 那一格），**并且忘掉「已经读过」和开着哪本书**，好让下一条用例从头读一次。 */
export function resetFloatLayoutStore(): void {
  current = EMPTY_FLOAT_LAYOUT;
  loaded = false;
  book = null;
  try {
    const storage = window.localStorage;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null && (key === FLOAT_LAYOUT_V1_KEY || key.startsWith(FLOAT_LAYOUT_KEY_PREFIX))) keys.push(key);
    }
    keys.forEach((key) => storage.removeItem(key));
  } catch {
    /* 读写不了就算了，`current` 已经回到空的。 */
  }
  resetFloatHistory();
  listeners.forEach((listener) => listener());
}

/**
 * 只给测试：忘掉「已经读过」，**但不抹 localStorage**——等于刷新一次页面（开着哪本书也记着：刷新之后还是这本书）。判「刷新之后都还在、
 * 都是最小化」要它：只看内存里那一份的话，没存下去也照样对。
 */
export function reloadFloatLayoutStore(): void {
  current = EMPTY_FLOAT_LAYOUT;
  loaded = false;
  resetFloatHistory();
  listeners.forEach((listener) => listener());
}

/* ———————————————————————————— 标签页里的后退 ———————————————————————————— */

/** 每个标签页的「←」最多记这么多步（设计 §4）。 */
export const FLOAT_BACK_LIMIT = 20;

/**
 * 每个标签页一小摞「←」（设计 §4：跟着链接跳几下能回来，作者不会怕点）。**不存盘**：只在内存里，刷新就没了（同浏览器关了再开），
 * 所以不进上面那份布局、不写 localStorage。按标签页 id 记：拆到新窗口的标签页 id 不变，那一摞跟着它走。
 *
 * 摞里的一格是「那时开着的卡」，`null` = 那时是空白标签页（同浏览器：从新标签页点进去，后退回到新标签页）。
 */
let backStacks: ReadonlyMap<string, readonly (CardRef | null)[]> = new Map();
const backListeners = new Set<() => void>();
const NO_BACK: readonly (CardRef | null)[] = [];

function setBackStacks(next: ReadonlyMap<string, readonly (CardRef | null)[]>): void {
  backStacks = next;
  backListeners.forEach((listener) => listener());
}

/** 离开 `leaving` 之前记一笔。超过 `FLOAT_BACK_LIMIT` 步，最早那一步丢掉。 */
export function pushFloatBack(tabId: string, leaving: CardRef | null): void {
  const stack = [...(backStacks.get(tabId) ?? NO_BACK), leaving].slice(-FLOAT_BACK_LIMIT);
  const next = new Map(backStacks);
  next.set(tabId, stack);
  setBackStacks(next);
}

/** 退一步：交回上一张（可能是 `null`，空白标签页）；摞是空的交回 `undefined`（「←」那时是灰的）。 */
export function popFloatBack(tabId: string): CardRef | null | undefined {
  const stack = backStacks.get(tabId) ?? NO_BACK;
  if (stack.length === 0) return undefined;
  const next = new Map(backStacks);
  next.set(tabId, stack.slice(0, -1));
  setBackStacks(next);
  return stack[stack.length - 1];
}

/** 标签页关了，它那一摞也不要了。 */
export function forgetFloatBack(tabIds: readonly string[]): void {
  if (!tabIds.some((id) => backStacks.has(id))) return;
  const next = new Map(backStacks);
  tabIds.forEach((id) => next.delete(id));
  setBackStacks(next);
}

function resetFloatHistory(): void {
  if (backStacks.size === 0) return;
  setBackStacks(new Map());
}

function subscribeBack(listener: () => void): () => void {
  backListeners.add(listener);
  return () => backListeners.delete(listener);
}

/** 这个标签页此刻能退几步。 */
export function useFloatBackDepth(tabId: string): number {
  return useSyncExternalStore(
    subscribeBack,
    () => (backStacks.get(tabId) ?? NO_BACK).length,
    () => 0,
  );
}
