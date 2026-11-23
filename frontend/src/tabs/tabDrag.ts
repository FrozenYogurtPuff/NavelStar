import { useSyncExternalStore } from "react";
import type { Rect, Viewport } from "../floatLayout";
import type { GroupSide } from "./tabModel";

/**
 * 拖标签那一层共用的几样（第三期，作者 11-16「全部都做、设置不做」，`worker-out/tabs-fe/design-3.md`「拖」）：指针此刻在哪一条标签栏、插在第几个（`tabBarHit`），
 * 那一条栏上画金色竖线（`useDropMark`），指针在中间时松手浮窗摆在哪、多大（`floatDropRect`）。标签栏里拖一个标签（`TabsWorkbench`）、浮窗里拖一个标签页
 * （`FloatWindows`）两处都用这一份：两边认的「插在哪」是同一个算法，竖线画在同一处。
 */

/** 指针在一条标签栏上：哪一组、插在第几个（不算拖着的那一个）、竖线画在这条栏里横着多远（离栏左边，px）。 */
export type BarHit = { side: GroupSide; index: number; x: number };

/** 竖着的容差：指针离标签栏上下各这么远也算在栏上（标签栏只有 36 高，手一抖就出去了）。 */
const BAR_SLOP = 10;

/**
 * 指针在哪一条标签栏上（`[data-tab-bar]`，最小化的那一组没有标签栏，不算）。插在第几个：数**别的**标签（`draggedId` 那一个不算）里中线在指针左边的有几个。
 * 量的是 DOM；量不出来（没排版，jsdom）就是 `null`。
 */
export function tabBarHit(x: number, y: number, draggedId: string | null): BarHit | null {
  for (const bar of document.querySelectorAll<HTMLElement>("[data-tab-bar]")) {
    const box = bar.getBoundingClientRect();
    if (box.width === 0 || x < box.left || x > box.right || y < box.top - BAR_SLOP || y > box.bottom + BAR_SLOP) continue;
    const side = bar.dataset.tabBar === "right" ? "right" : "left";
    const all = [...bar.querySelectorAll<HTMLElement>('[role="tab"][data-tab-id]')];
    const chips = all.filter((chip) => chip.dataset.tabId !== draggedId);
    const boxes = chips.map((chip) => chip.getBoundingClientRect());
    const before = boxes.filter((one) => one.left + one.width / 2 < x).length;
    const list = bar.querySelector<HTMLElement>('[role="tablist"]')?.getBoundingClientRect() ?? box;
    // 竖线骑在两个标签中间那道 3px 的缝上；插在最后就贴着最后一个的右边；一个标签都没有就在栏的最左边。
    const at = boxes[before] !== undefined ? boxes[before].left - 2 : boxes.length > 0 ? boxes[boxes.length - 1].right + 1 : list.left + 4;
    return { side, index: orderIndex(all, chips, before, draggedId), x: Math.round(at - box.left) };
  }
  return null;
}

/**
 * 栏里第 `before` 个缝换成这一组里插在第几个（`moveTabTo` / `floatInTab` 认的那个数：同一组时不算拖着的那一个）。标签多了有几个没画在栏里（挪进「⌄」，作者 11-22
 * 单子 order-tab-overflow），栏里第几个 ≠ 这一组里第几个：每个标签带着自己在这一组里排第几（`data-tab-order`），插在右边那个的前面、在最后就插在最后一个画着的后面。
 * 没带（都画着）就是栏里第几个，同原来。
 */
function orderIndex(all: readonly HTMLElement[], chips: readonly HTMLElement[], before: number, draggedId: string | null): number {
  const order = (chip: HTMLElement | undefined) => (chip?.dataset.tabOrder === undefined ? null : Number(chip.dataset.tabOrder));
  const right = order(chips[before]);
  const left = order(chips[before - 1]);
  const slot = right ?? (left === null ? null : left + 1);
  if (slot === null) return before;
  // 拖的是这一组里排在插入处前面的那一个：它拿走以后后面的都往前挪一格。
  const dragged = order(all.find((chip) => chip.dataset.tabId === draggedId));
  return dragged !== null && dragged < slot ? slot - 1 : slot;
}

/** 指针在不在两组那一块里（`[data-tab-groups]`）：拖到中间松手变浮窗只认这一块，拖到图标栏、列表栏上松手是取消。 */
export function inTabGroups(x: number, y: number): boolean {
  const area = document.querySelector<HTMLElement>("[data-tab-groups]")?.getBoundingClientRect();
  return area !== undefined && area.width > 0 && x >= area.left && x <= area.right && y >= area.top && y <= area.bottom;
}

/**
 * 拖到中间松手、浮窗摆在哪多大：整页宽一些（一页里有自己的列表和主体），卡窄一些（同一张卡在浮窗里的样子）；指针落在新窗口标签条的第一个标签上（同浮窗里拆出新窗口）。
 * ~~浮窗的缺省大小（可视区域的 1/5）~~：装一整页太小，打开就是糊的。
 */
export function floatDropRect(x: number, y: number, page: boolean, viewport: Viewport): Rect {
  const clamp = (value: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, value)));
  const width = page ? clamp(viewport.width * 0.42, 420, 760) : clamp(viewport.width * 0.3, 340, 560);
  const height = clamp(viewport.height * 0.62, 320, 760);
  return { left: x - 90, top: y - 17, width, height };
}

/* ———————————— 金色竖线：此刻画在哪一条栏上（一份，谁拖谁写） ———————————— */

let mark: BarHit | null = null;
const listeners = new Set<() => void>();

export function setDropMark(next: BarHit | null): void {
  if (next === mark || (next !== null && mark !== null && next.side === mark.side && next.index === mark.index && next.x === mark.x)) return;
  mark = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 这一条栏上的竖线横着在哪（离栏左边，px）；不在这一条上是 `null`。 */
export function useDropMark(side: GroupSide): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (mark !== null && mark.side === side ? mark.x : null),
    () => null,
  );
}

/* ———————————— 一次拖动：按下之后把这一个指针的 move / up / cancel 接到 window 上，Esc 取消 ———————————— */

export type DragHandlers = {
  move: (event: PointerEvent) => void;
  /** `cancelled`：pointercancel 或按了 Esc。 */
  end: (event: PointerEvent | null, cancelled: boolean) => void;
};

/**
 * 跟一个指针（同 `FloatWindows` 的 `track`：挂在 `window` 上，不用 `setPointerCapture`——拖到另一组时那个标签的节点会换地方，被捕获的节点一离开文档捕获就断了）。
 * 拖的时候 `<body>` 不选字、光标是 `cursor`；返回「现在就停」（组件拖到一半卸掉时调）。
 */
export function followPointer(pointerId: number, cursor: string, handlers: DragHandlers): () => void {
  document.body.style.userSelect = "none";
  document.body.style.cursor = cursor;
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerId === pointerId) handlers.move(event);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    handlers.end(event, false);
  };
  const onCancel = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    handlers.end(event, true);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    stop();
    handlers.end(null, true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  return stop;
}

/** 拖完松手那一下浏览器还会派一个 click（按下、松开落在同一个节点或它们共同的祖先上）：吞掉这一个，别让它当成「点了这个标签」「点了这一页里的东西」。 */
export function swallowNextClick(): void {
  const eat = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  window.addEventListener("click", eat, { capture: true, once: true });
  // 松手的地方派不出 click（落在别的节点上、浏览器不派）：下一拍撤掉，别吞了作者之后真点的那一下。
  window.setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
}

/** 一份「此刻拖着的是什么」：谁拖谁写，`TabsShell` 读了画出来。 */
function dragStore<T>(): { set: (next: T | null) => void; use: () => T | null } {
  let value: T | null = null;
  const subscribers = new Set<() => void>();
  return {
    set: (next) => {
      if (next === value) return;
      value = next;
      subscribers.forEach((listener) => listener());
    },
    use: () =>
      useSyncExternalStore(
        (listener) => {
          subscribers.add(listener);
          return () => subscribers.delete(listener);
        },
        () => value,
        () => null,
      ),
  };
}

/* ———————————— 拖到中间时那个虚线框（松手后浮窗在哪、多大；不能变浮窗的画成「不行」那一档） ———————————— */

/** `glyph`：头上那一行同标签上那颗图标（原型 6「拖标签」：图标 + 名字 + 右边「松手变成浮窗」）。 */
export type DragGhost = { rect: Rect; title: string; glyph: string | null; allowed: boolean };

const ghostStore = dragStore<DragGhost>();
export const setDragGhost = ghostStore.set;
export const useDragGhost = ghostStore.use;

/* ———————————— 手上跟着的那个标签（原型 6：拖起来以后那个标签跟着指针走，原位留一个淡的虚线占位） ———————————— */

/** 摆在哪（`left` / `top`，视口坐标；按下时指针在标签的哪一处，跟着走时还在那一处）、多宽（同原来那个标签）、写什么。 */
export type DragChip = { left: number; top: number; width: number; title: string; glyph: string | null };

const chipStore = dragStore<DragChip>();
export const setDragChip = chipStore.set;
export const useDragChip = chipStore.use;
