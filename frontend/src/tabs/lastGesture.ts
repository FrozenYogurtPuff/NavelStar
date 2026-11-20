/**
 * 「作者点了一下要开那一页」（单子 order-1119-layout-text D 第 2 条：点到已经开着的，在点的那个位置弹小列表）：
 *
 * - **哪几下算**：入口自己报一声（`noteOpenRequest`）——章树点一章、清单点一张卡 / 一份资料、↗ / 「在主界面打开」、段落链接、此卡历史……各入口走的那几个会话动词
 *   （`session.tsx` 的 `setChapterId`、`jumpToParagraphs`、`openWritingAt`、`openOutlineAt`、`revealCard`、`setConceptId` / `setRelationId` / `setMaterialId`）和
 *   `requestItemHistory` 里报；空着那一组的「打开正文」自己报。**不报的**照旧切到开着的那一个、不弹（`tabModel` 的 `openPlace`）：退出 live 回到 ↗ 之前那一处、live 落点、
 *   删了一章落到下一章。~~图标栏换页（图标栏是「换到那一页」，开第二份用标签栏 [+]，fe 定）~~——作者 11-20「移动上去就弹列表，点了直接在当前栏目新建标签页开新标签」
   （单子 order-rail-hover 第 4 条）：图标栏点了不经这里，直接新开一个（`TabsApi.openNew`）；开着的那几个在悬停出来的那张列表里切（`IconRail` 的 `RailTabsList`）。报了、要去的是整书视图（故事线、大纲……`target` 为 `null`）也不弹
 *   （`TabsProvider` 的 `askAbout`）。
 * - **而且得是作者的手**：报的那一刻正在派发作者的那一下（点、按下、回车 / 空格、带修饰键的快捷键；`watchGestures` 在 window 捕获阶段记上，冒泡回到 window 时清掉，
 *   万一有人 `stopPropagation` 冒不上来，下一个任务也清掉）。程序里、测试里事后直接调那几个动词不算，照旧切过去。~~离最近一下手不到 1.5 秒~~：点完一张卡紧跟着
 *   程序里换一张（测试里 `act` 里调 `setConceptId`、点完「应用」live 落到别处）也算成作者点的，弹出不该弹的列表。等一下后端再换的那几条（`await` 之后才调）因此不弹、
 *   照旧切过去——入口都是点下去当场调的（表在报告里）。
 * - **贴着哪儿弹**：那一下手点在谁身上（往上找到可点的那一个）；它后来没了（点完那一行被换掉）就用点的那一刻记下的位置。
 *
 * 报了的那一声由标签页那一层认领一次（`takeOpenRequest`），认领了就作废；没人认领的（那一下没换到哪：点眼前这一章那一行是收起节拍）**作者再点一下、或者到了下一个任务
 * 就作废**，过了 `GESTURE_WINDOW` 也作废（假时钟的测试里任务不往下走时兜底）。~~只认 `GESTURE_WINDOW`~~：e2e card-jump-diff 点眼前第 1 章那一行（不换章）报的那一声
 * 没人认领，紧跟着点提议卡 ↗ 进预览、会话换到第 3 章，认领到了那一声，给预览弹了小列表。时间用 `performance.now()`（假时钟的测试里也走真时间）。
 * 这一份没有 import（`session.tsx` 也引它）。
 */

/** 报完多久之内认领的算数（会话换了以后标签页那一层同一下点击里就认领；此卡历史那一条在 layout effect 里认，也在那一下里——~~在 effect 里认~~，11-20 RAILCENTER 改，`TabsProvider` 那一处）。 */
export const GESTURE_WINDOW = 1500;

export type Gesture = {
  at: number;
  /** 点在谁身上（往上找到那一个可点的：按钮、链接、行、标签……）；键盘按的是那一刻有焦点的那个。 */
  anchor: Element | null;
  /** 记下那一刻它在哪（它后来没了就用这一份）。 */
  rect: { left: number; top: number; right: number; bottom: number } | null;
};

/** 正在派发的作者那一下（捕获阶段记上、冒泡回到 window 清掉）；没在派发是 `null`。 */
let current: Gesture | null = null;
let pending: Gesture | null = null;

const CLICKABLE = 'button, a[href], [role="button"], [role="treeitem"], [role="option"], [role="menuitem"], [role="tab"], [role="link"], li, [data-tab-id]';

function anchorOf(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest(CLICKABLE) ?? target;
}

function rectOf(element: Element | null): Gesture["rect"] {
  if (element === null) return null;
  const box = element.getBoundingClientRect();
  return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
}

function begin(target: EventTarget | null) {
  const anchor = anchorOf(target);
  current = { at: performance.now(), anchor, rect: rectOf(anchor) };
  // 作者新的一下：上一下报了、没人认领的那一声作废（那一下没换到哪：点的是眼前这一章那一行——收起节拍——眼前这张卡……），不留给这一下去开的那一处。
  pending = null;
  // 冒不上来（有人 `stopPropagation`）也不一直挂着：下一个任务清掉。
  const held = current;
  window.setTimeout(() => {
    if (current === held) current = null;
  }, 0);
}

const end = () => {
  current = null;
};

const POINTER_EVENTS = ["pointerdown", "mousedown", "click"] as const;

/** 装上（window 上，捕获阶段记、冒泡阶段清，什么都不拦）；交回卸掉的那一下。 */
export function watchGestures(): () => void {
  const onPointer = (event: Event) => begin(event.target);
  const onKey = (event: KeyboardEvent) => {
    // 只认会「点」的那几个键（回车、空格）和带修饰键的快捷键；打字不算。
    if (event.key !== "Enter" && event.key !== " " && !event.metaKey && !event.ctrlKey && !event.altKey) return;
    begin(event.target instanceof Element ? event.target : document.activeElement);
  };
  for (const type of POINTER_EVENTS) {
    window.addEventListener(type, onPointer, true);
    window.addEventListener(type, end);
  }
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keydown", end);
  return () => {
    for (const type of POINTER_EVENTS) {
      window.removeEventListener(type, onPointer, true);
      window.removeEventListener(type, end);
    }
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("keydown", end);
  };
}

/** 入口报一声「这一下是要开那一页」（见文件头）。不是在派发作者那一下的时候调的（程序里、事后调的）就不算。 */
export function noteOpenRequest(now: number = performance.now()): void {
  const hand = current;
  pending = hand === null ? null : { at: now, anchor: hand.anchor, rect: hand.rect };
  // 认领都在这一下的派发里（React 在这一下里就画完、跑完 effect）：到下一个任务还没人认领就作废，不留给后面程序里换的那一处（live 落点……）。
  const held = pending;
  if (held !== null)
    window.setTimeout(() => {
      if (pending === held) pending = null;
    }, 0);
}

/** 认领报过的那一声：没过 `GESTURE_WINDOW` 才交回；交回、过期都作废。 */
export function takeOpenRequest(now: number = performance.now()): Gesture | null {
  const held = pending;
  pending = null;
  return held !== null && now - held.at <= GESTURE_WINDOW ? held : null;
}

/** 测试用：抹掉记着的那一下手和报过的那一声（一条测试点过的不带进下一条）。 */
export function forgetGesture() {
  current = null;
  pending = null;
}
