import { Fragment, memo, useCallback, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Glyph } from "../ui";
import { SidebarToggle } from "./SidebarToggle";

/**
 * 侧栏收起后留的那一条细竖条（作者 11-21：「侧边栏收起来改成不完全收起来，还有一个细长条上面只有icon+一个字，类似现在标签页栏收起来的显示状态。
 * 如果是章节列表可以是icon+数字」，单子 order-sidebar-strip，PLAN `worker-out/sidebar-strip/plan.md`）。~~收起时列表栏整列不画、「展开侧栏」挪到最左那一组标签栏头~~。
 *
 * - **样子同标签栏最小化那一条**（`TabsWorkbench.tsx` 的 `MinimizedStrip`）：同宽（`STRIP_WIDTH`）、同一身按钮（`STRIP_ITEM_CLASS`）、当前那一颗白底金字。
 *   **底色是列表栏那一色**（`--c-f5f1eb`，CONTROL 11-21 照 PLAN 第 7 节定）：它本来就是列表栏收窄了，主题的「砚台」那一块也认它（`theme/engine.ts` 的
 *   `ZONE_SELECTORS.left`）。~~和标签栏最小化那一条（`--c-f3eee8`）不同色、并排时分得开~~：缺省主题里 `--c-f3eee8` 就是 `--c-f5f1eb` 的别名（`index.css`，调色板收过），
 *   两条同色；只在「砚台」那一类主题里这一条跟着列表栏变。两条并排时靠中间那道边线、最上面那一颗（汉堡 / 还原）分。
 * - 最上面是「展开侧栏」（`SidebarToggle`，~~在最左那一组标签栏头 / 最小化竖条最上面~~），下面是这一页列表栏里的条目：各页在调 `LeftRail` 的那一处多交一份
 *   条目清单（`StripList`），侧栏收着时 `LeftRail` 不往列表栏放左栏、把清单报给这一条（`variants/LeftRail.tsx` 的 `ListColumn`）。这一页没交（或者列表栏
 *   跟的那一组没有页）就只有「展开侧栏」。
 * - 每条「图标 + 一个字」（章是章号），当前那一条高亮；悬停看全名；点了做的事同展开时点那一行（清单里的 `pick`）。分组之间一道细线（`breakBefore`）。
 * - 多了竖着滚、不显滚动条；当前那一条滚进眼前（自己算 `scrollTop`，同标签栏横着滚那一段）。
 * - 键盘：只有当前那一条（没有当前就第一条）进 Tab 次序，↑ / ↓ 换（几百章时 Tab 不用走几百下才进页面）。
 * - 不起地标（`role="group"`，不用 `aside` / `nav`）：页面上数地标的那几条不多数一块，按 `complementary` 找左栏的 e2e 也不会先认到它。
 *
 * **每打一个字不重画**（PLAN 第 3.1 节）：这一条只认清单这一份（清单换了才画），行按几个原始值 `memo`，点了走 ref 里最新那一份 `pick`——页面那一边
 * 用 `useMemo` 算清单、不放字数和草稿。
 */

/** 竖条多宽（同标签栏最小化那一条）。 */
export const STRIP_WIDTH = 44;

/** 竖条里一颗（同标签栏最小化那一条里一个标签）：36 宽、图标在上一个字在下，当前那一颗白底金字带一点阴影。 */
export function stripItemClass(active: boolean): string {
  return `flex w-9 shrink-0 flex-col items-center gap-0.5 rounded-md py-1 text-[11px] leading-none outline-none transition focus-visible:ring-2 focus-visible:ring-(color:--c-c59a62) disabled:cursor-not-allowed disabled:opacity-40 ${
    active ? "bg-(color:--c-fffdf9) text-(color:--c-8b5716) shadow-sm" : "text-(color:--c-7d7268) hover:bg-(color:--c-ebe4da)"
  }`;
}

export type StripItem = {
  /** 这一条是谁（章 id、线 id……）：行认它、点了把它交回 `pick`。一份清单里不重。 */
  key: string;
  /** 图标（`ui.tsx` 的 `Glyph` 名）。没有就画 `dot` 那一颗圆点。 */
  glyph?: string;
  /** 圆点的颜色（线色、设定卡概念 / 关系那两色）：展开时那一行左头画的是圆点的，这里也画圆点。 */
  dot?: string;
  /** 下面那一个字：名字的头一个字；章是章号、轮是轮号、历史版本是时分。 */
  mark: string;
  /** 全名：悬停、读屏都是它。 */
  title: string;
  current?: boolean;
  /** 前面画一道细线：新的一组（卷、分类……）从这一条起。 */
  breakBefore?: boolean;
};

export type StripList = {
  /** 读屏：这一条里是什么（同那一页左栏的 `aria-label`）。 */
  label: string;
  items: readonly StripItem[];
  /** 点了一条：做展开时点那一行做的事。 */
  pick: (key: string) => void;
  /** 这一阵按不下去（正文调节拍那一阵，同展开时整棵树灰着）。 */
  disabled?: boolean;
};

/** 名字的头一个字（同标签栏最小化那一条，`Array.from` 认得出两个码元的字）。空名是空串。 */
export function firstChar(name: string): string {
  return Array.from(name.trim())[0] ?? "";
}

/**
 * 那一条竖条（`ListColumn` 收着时画它，`list` 是列表栏跟的那一页报上来的清单，没有是 `null`）。`memo`：只认这一份清单（`head` 递一个不变的元素）。
 *
 * **浮窗里那一页收起它那一栏时也画这一条**（`inFloat`，单子 order-float-strip，`variants/LeftRail.tsx` 的 `ListColumnInFloat`）：同宽、同一身、同一份清单；
 * 最上面那颗换成浮窗自己那颗「显示列表」（`head`，`FloatListToggle`）——主界面那颗「展开侧栏」管的是列表栏，不管浮窗。记号换成 `data-float-list-strip`：
 * 主题的「砚台」认 `[data-list-strip]`（`theme/engine.ts`），浮窗里那一栏本来就不在砚台里，这一条也不进；按 `[data-list-strip]` 找主界面那一条的测试也不会多认一条。
 */
export const ListStripView = memo(function ListStripView({
  list,
  head,
  inFloat = false,
}: {
  list: StripList | null;
  /** 最上面那一颗（没给是「展开侧栏」）。 */
  head?: ReactNode;
  /** 画在浮窗里（那一页收起了它那一栏）。 */
  inFloat?: boolean;
}) {
  const itemsRef = useRef<HTMLDivElement>(null);
  const items = list?.items ?? [];
  const disabled = list?.disabled === true;
  // 点了走最新那一份（页面那一边换了一份 `pick` 也不用每一行重画）。
  const pickRef = useRef(list?.pick);
  pickRef.current = list?.pick;
  const pick = useCallback((key: string) => pickRef.current?.(key), []);
  const current = items.find((item) => item.current === true)?.key ?? null;
  const tabbable = current ?? items[0]?.key ?? null;
  /*
    当前那一条竖着滚进眼前：挂上那一下（刚收起）、当前那一条换了的时候。自己算 `scrollTop`、只动这一层，不用 `scrollIntoView`（它连带滚外面那几层，量「滚的是谁」
    的测试也会数到它，同标签栏那一段）。不溢出就不量（jsdom 里也走这一支：量了会混进别处数「量过谁」的探针）。
  */
  useLayoutEffect(() => {
    const box = itemsRef.current;
    if (box === null || current === null || box.scrollHeight <= box.clientHeight) return;
    const chip = [...box.querySelectorAll<HTMLElement>("[data-strip-item]")].find((one) => one.dataset.stripItem === current);
    if (chip === undefined) return;
    const at = chip.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    if (at.top < frame.top) box.scrollTop -= frame.top - at.top;
    else if (at.bottom > frame.bottom) box.scrollTop += at.bottom - frame.bottom;
  }, [current]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = [...(itemsRef.current?.querySelectorAll<HTMLButtonElement>("[data-strip-item]:not(:disabled)") ?? [])];
    const at = all.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    all[Math.min(all.length - 1, Math.max(0, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus({ preventScroll: false });
  };
  const name = inFloat ? "列表" : "侧栏";
  return (
    <div
      {...(inFloat ? { "data-float-list-strip": "" } : { "data-list-strip": "" })}
      role="group"
      aria-label={list === null ? name : `${name}：${list.label}`}
      style={{ width: STRIP_WIDTH }}
      className="flex h-full min-h-0 shrink-0 flex-col items-center gap-1 border-r border-(color:--c-e4ddd5) bg-(color:--c-f5f1eb) py-1.5"
    >
      {head ?? <SidebarToggle size="strip" />}
      <div ref={itemsRef} data-list-strip-items="" onKeyDown={onKeyDown} className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none]">
        {items.map((item, at) => (
          <Fragment key={item.key}>
            {item.breakBefore === true && at > 0 && <div aria-hidden="true" data-strip-break="" className="my-0.5 h-px w-6 shrink-0 bg-(color:--c-d8cfc4)" />}
            <StripRow
              id={item.key}
              glyph={item.glyph}
              dot={item.dot}
              mark={item.mark}
              title={item.title}
              current={item.current === true}
              tabbable={item.key === tabbable}
              disabled={disabled}
              onPick={pick}
            />
          </Fragment>
        ))}
      </div>
    </div>
  );
});

/** 一条（`memo`，只认原始值 + 稳定的 `onPick`：清单换了一份、这一条没变就不重画）。 */
const StripRow = memo(function StripRow({
  id,
  glyph,
  dot,
  mark,
  title,
  current,
  tabbable,
  disabled,
  onPick,
}: {
  id: string;
  glyph: string | undefined;
  dot: string | undefined;
  mark: string;
  title: string;
  current: boolean;
  tabbable: boolean;
  disabled: boolean;
  onPick: (key: string) => void;
}) {
  stripRowRendered(id);
  return (
    <button
      type="button"
      data-strip-item={id}
      aria-label={title}
      aria-current={current ? "true" : undefined}
      title={title}
      disabled={disabled}
      tabIndex={tabbable ? 0 : -1}
      onClick={() => onPick(id)}
      className={stripItemClass(current)}
    >
      {glyph !== undefined ? (
        <Glyph name={glyph} className="text-[13px]" />
      ) : (
        <span aria-hidden="true" data-strip-dot="" style={{ backgroundColor: dot }} className="my-[2.5px] h-2 w-2 shrink-0 rounded-full" />
      )}
      <span className="max-w-full truncate tabular-nums">{mark}</span>
    </button>
  );
});

/*
  测试用的计数（「打一个字，竖条一行都不重画」，PLAN 第 3.1 节）：数 `StripRow` 画了几次。不挂探针就什么都不做。
*/
let rowProbe: ((id: string) => void) | null = null;
function stripRowRendered(id: string): void {
  rowProbe?.(id);
}
/** 单测挂一个探针数行画了几次（`null` 拿掉）。 */
export function probeStripRows(probe: ((id: string) => void) | null): void {
  rowProbe = probe;
}
