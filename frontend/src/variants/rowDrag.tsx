import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { startAutoScroll } from "../dragAutoScroll";

/**
 * 一列行的六点手柄拖动调先后（作者 10-07：「上下按钮改为item左侧有六点拖拽手柄可挪动的」）。设定卡分类列表（`WorldSettingRail` 的
 * `CategoryList`）先做的，字段编辑器（`FieldTemplateEditor`：字段那一层、每个字段的选项那一层）照它统一（单子 fe-deferred-batch 第 5 条），
 * 手柄样式、键盘、拖动时的插入线、拖完吞 click 都是这一份。这里不认识「分类」「字段」：只管**几组行**（`G`，一组一个容器）、每组里按
 * 一个 data 属性认出来的那几行。
 *
 * - 过了起步那几像素（`ROW_DRAG_THRESHOLD`）才算拖；没过就松手是「点了一下手柄」——什么都不发；
 * - 拖着的那一行压淡，一条插入线说清会插在哪两行之间（行的中线为界）；靠近滚动区上下边自动滚（共用的 `dragAutoScroll.ts`），滚了重算落点；
 * - **只在同一组里挪**：落点只在被拖那一组的那几行之间算，指针拖到组外，插入线停在这一组的头 / 尾，松手落在组内的头 / 尾；
 * - 松手交给调用方（`onDrop`：这一组画出来的那几行、插在第几道缝）；Esc、指针被系统收走是取消，什么都不交；
 * - 拖完松手紧跟着的那一下 click（Chrome 在按下、松开不在同一个元素上时派给两者共同的祖先）在捕获阶段吞掉，免得落到别的什么上。
 *
 * 用 pointer 事件 + 窗口上的监听，不用 HTML 拖放（同大纲：那一套在 Chrome 里拖完松手不派 click、拖影也画不了插入线）。
 */

/** 拖动起步前要挪过几个像素（同大纲 `DRAG_THRESHOLD`）：少于这个算点一下手柄——不挪。 */
export const ROW_DRAG_THRESHOLD = 4;

/**
 * 把 `id` 挪到这一组画出来的那几行（`shown`，不含它自己）第 `gap` 道缝上，交回**这一组整份**新先后。
 *
 * `gap` 是 0…`shown.length`：0 = 第一行上面，`shown.length` = 最后一行下面。滤掉了几行（分类那边的搜索框）时，插在看得见的那两行之间：
 * 落在 `shown[gap]` 前面，最末那道缝落在最后一行后面。
 */
export function reorderedIds(all: readonly string[], shown: readonly string[], id: string, gap: number): string[] {
  const others = shown.filter((one) => one !== id);
  if (!all.includes(id) || others.length === 0) return [...all];
  const rest = all.filter((one) => one !== id);
  const at = gap < others.length ? rest.indexOf(others[Math.max(0, gap)]) : rest.indexOf(others[others.length - 1]) + 1;
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** 一次拖动的现场：放在 ref 里，指针每动一下不必重渲（同大纲 `DragLive`）。 */
type RowDragLive<G extends string> = {
  id: string;
  group: G;
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  stopScroll: (() => void) | null;
};

/** 画出来的那一份：哪一个在拖（那一行压淡），插入线落在它那一组的第几道缝、离那一组容器顶上多远。 */
export type RowDragView<G extends string> = { id: string; group: G; gap: number; lineTop: number | null };

export type RowDrag<G extends string> = {
  view: RowDragView<G> | null;
  start: (group: G, id: string, event: ReactPointerEvent<HTMLElement>) => void;
  /** 每一组的容器：量插入线、找滚动区用。插入线画在容器里，容器要 `relative`。 */
  sections: { current: Partial<Record<G, HTMLElement | null>> };
};

/** 往上找第一个竖着能滚的祖先：贴边自动滚滚的就是它。 */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let at = element.parentElement; at !== null; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if (overflow === "auto" || overflow === "scroll") return at;
  }
  return null;
}

export function useRowDrag<G extends string>({
  rowAttr,
  locked,
  onDrop,
}: {
  /** 那一组里一行的 data 属性名（值是那一行的 id），如 `data-category-item`。 */
  rowAttr: (group: G) => string;
  /** 现在拖不动（画着影子的时候）：按下去不起步、松手不交。 */
  locked: () => boolean;
  /** 起过步、松手落下：这一组画出来的那几行（DOM 次序，含被拖的那一行）、插在第几道缝（不含它自己数）。 */
  onDrop: (group: G, id: string, shown: string[], gap: number) => void;
}): RowDrag<G> {
  const [view, setView] = useState<RowDragView<G> | null>(null);
  const live = useRef<RowDragLive<G> | null>(null);
  const sections = useRef<Partial<Record<G, HTMLElement | null>>>({});
  const config = useRef({ rowAttr, locked, onDrop });
  config.current = { rowAttr, locked, onDrop };

  const rowsOf = (group: G): HTMLElement[] => {
    const attr = config.current.rowAttr(group);
    return [...(sections.current[group]?.querySelectorAll<HTMLElement>(`[${attr}]`) ?? [])];
  };

  const measure = (): RowDragView<G> | null => {
    const now = live.current;
    const section = now === null ? null : sections.current[now.group] ?? null;
    if (now === null || section === null || !now.started) return null;
    const attr = config.current.rowAttr(now.group);
    const rows = rowsOf(now.group).filter((row) => row.getAttribute(attr) !== now.id);
    const rects = rows.map((row) => row.getBoundingClientRect());
    let gap = rects.findIndex((rect) => now.y < rect.top + rect.height / 2);
    if (gap === -1) gap = rects.length;
    const top = section.getBoundingClientRect().top;
    const edge = rects.length === 0 ? null : gap < rects.length ? rects[gap].top : rects[rects.length - 1].bottom;
    return { id: now.id, group: now.group, gap, lineTop: edge === null ? null : edge - top };
  };

  const refresh = () => {
    const next = measure();
    setView((current) =>
      current !== null && next !== null && current.gap === next.gap && current.lineTop === next.lineTop ? current : next,
    );
  };

  const finish = (drop: boolean) => {
    const now = live.current;
    const last = drop ? measure() : null;
    now?.stopScroll?.();
    live.current = null;
    setView(null);
    document.body.style.removeProperty("user-select");
    document.body.style.removeProperty("cursor");
    const on = listeners.current;
    window.removeEventListener("pointermove", on.move);
    window.removeEventListener("pointerup", on.up);
    window.removeEventListener("pointercancel", on.cancel);
    window.removeEventListener("keydown", on.key, true);
    if (now === null || !now.started || !drop) return;
    /*
      起过步、松手落下的这一次：紧跟着松手的那一下 click 不许落到任何东西上（见文件头）。这一拍里没有 click 就在下一拍拆掉，不吞后来真点的。
      **只在松手那一路装**：Esc / 指针被收走 / 拖到一半整块卸掉都不跟 click，装了反倒会吞掉同一拍里别处的一下真点。
    */
    const swallow = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    if (last === null || config.current.locked()) return;
    const attr = config.current.rowAttr(now.group);
    config.current.onDrop(now.group, now.id, rowsOf(now.group).map((row) => row.getAttribute(attr) ?? ""), last.gap);
  };

  const fns = useRef({ refresh, finish });
  fns.current = { refresh, finish };
  /** 挂在窗口上的那几个监听：引用一直是同一份（拆得掉），里面转到这一拍的 `fns`。 */
  const listeners = useRef({
    move: (event: PointerEvent) => {
      const now = live.current;
      if (now === null) return;
      now.x = event.clientX;
      now.y = event.clientY;
      if (!now.started) {
        if (Math.hypot(now.x - now.startX, now.y - now.startY) < ROW_DRAG_THRESHOLD) return;
        now.started = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        const section = sections.current[now.group];
        const container = section === null || section === undefined ? null : scrollParentOf(section);
        if (container !== null) {
          now.stopScroll = startAutoScroll({
            container,
            viewport: () => {
              const box = container.getBoundingClientRect();
              return { top: box.top, bottom: box.bottom };
            },
            pointer: () => (live.current === null ? null : { x: live.current.x, y: live.current.y }),
            onEdgeFrame: () => fns.current.refresh(),
          });
        }
      }
      fns.current.refresh();
    },
    up: () => fns.current.finish(true),
    cancel: () => fns.current.finish(false),
    key: (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      fns.current.finish(false);
    },
  });

  const start = (group: G, id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || live.current !== null) return;
    // 不让按下去这一下选中字（焦点照旧给手柄：键盘接着能用 ↑ / ↓）。
    event.preventDefault();
    if (config.current.locked()) return;
    live.current = { id, group, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, started: false, stopScroll: null };
    const on = listeners.current;
    window.addEventListener("pointermove", on.move);
    window.addEventListener("pointerup", on.up);
    window.addEventListener("pointercancel", on.cancel);
    window.addEventListener("keydown", on.key, true);
  };
  useEffect(
    () => () => {
      if (live.current !== null) fns.current.finish(false);
    },
    [],
  );

  return { view, start, sections };
}

/** 六点手柄：2 列 × 3 行小圆点，跟着字的颜色（`currentColor`）。 */
export function GripDots() {
  return (
    <svg aria-hidden="true" viewBox="0 0 8 12" width="8" height="12" fill="currentColor" className="block">
      {[1.5, 6.5].flatMap((x) => [1.5, 6, 10.5].map((y) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.25" />))}
    </svg>
  );
}

/**
 * 手柄那颗按钮的样子：平时不实、位置留着（行的左内边距让出这一格，字不跳）；指到这一行（`group`）、或者这一行里有键盘焦点才实。
 * 光标要带 `!`：`index.css` 里 `button { cursor: pointer }` 不在层里，压得过层里的普通工具类，只压不过 `!important`。
 * `hover` 是那一行的 group 名：分类那一行是 `group`，字段那一块是 `group/field`、选项那一行是 `group/option`（嵌套，各管各的）。
 */
export function gripClass(locked: boolean, hover: "group" | "group/field" | "group/option" = "group"): string {
  const shown =
    hover === "group"
      ? "group-hover:opacity-100 group-has-[:focus-visible]:opacity-100"
      : hover === "group/field"
        ? "group-hover/field:opacity-100 group-has-[:focus-visible]/field:opacity-100"
        : "group-hover/option:opacity-100 group-has-[:focus-visible]/option:opacity-100";
  return `grid h-7 w-4 touch-none place-items-center rounded text-(color:--c-a79b90) opacity-0 transition hover:text-(color:--c-5a5149) focus-visible:opacity-100 ${shown} ${locked ? "!cursor-default" : "!cursor-grab active:!cursor-grabbing"}`;
}

/** 插入线：落在这一组的哪两行之间（拖出组外就停在组的头 / 尾）。画在那一组的容器里（容器 `relative`）。 */
export function DropLine({ top, inset = "left-2 right-2" }: { top: number; inset?: string }) {
  return (
    <div aria-hidden="true" data-drop-line="" className={`pointer-events-none absolute z-20 ${inset}`} style={{ top: top - 1 }}>
      <div className="h-[2px] rounded-full bg-(color:--c-b87819)" />
      <span className="absolute -left-[5px] -top-[4px] h-[10px] w-[10px] rounded-full border-2 border-(color:--c-b87819) bg-(color:--c-fffdf9)" />
    </div>
  );
}
