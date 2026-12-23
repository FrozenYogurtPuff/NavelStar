import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";

/**
 * 一行上的右键菜单（单子 UIPOLISH 1：卷头「重命名」「上移」「下移」，故事线「重命名」）。样子、收法同标签栏那一张（`tabs/TabsWorkbench.tsx` 的 `TabMenu`）：
 * 摆在鼠标那一处、点外面 / Esc 收、点一项先收再做。按不下去的那一项灰着、悬停说为什么（`blocked`，同那一处别的改动说的同一句）。
 *
 * 灰着那一项的字色是 `--c-b5aca2`，同作品主页那张菜单（`WorkHome.tsx`）灰着时那一档。~~原先那一档（`b4aaa0`）~~：`index.css` 里没定义，浏览器退回正文色，灰着的看着和能点的一样
 * （CONTROL 12-23 看图看出来的；守卫在 `colorTokens.test.ts`）。
 *
 * 画进 `body`（`createPortal`）：卷头那几行在会滚、会裁的栏里，`fixed` 摆在里面会被祖先的 `transform` / `contain` 改了参照。
 *
 * 宽：至少 `w-36`（卷头那几项照旧这么宽），字长的项（章那一行右键要加的「让 AI 收尾这一章」，CONTROL 12-23）自己撑开、最宽 `max-w-72`。
 * ~~固定 `w-36`~~：长一点的字会折成两行。
 */
export type RowMenuItem = {
  label: string;
  /** 按不下去的理由；`null` 是能按。 */
  blocked: string | null;
  act: () => void;
  /** 几档里选一档的那种（章节状态，CHAPTERSTATE）：现在是这一档就在字前面打一个勾（`menuitemradio`）。不给是普通的一项。 */
  checked?: boolean;
};

export type RowMenuState = { x: number; y: number } | null;

/** 一行挂右键菜单：`open` 接 `onContextMenu`，`menu` 是开着时在哪。 */
export function useRowMenu(): { menu: RowMenuState; open: (event: ReactMouseEvent) => void; close: () => void } {
  const [menu, setMenu] = useState<RowMenuState>(null);
  return {
    menu,
    open: (event: ReactMouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setMenu({ x: event.clientX, y: event.clientY });
    },
    close: () => setMenu(null),
  };
}

export function RowMenu({ label, at, items, onClose }: { label: string; at: { x: number; y: number }; items: readonly RowMenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      if (ref.current !== null && event.target instanceof Node && ref.current.contains(event.target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    // 进来就把焦点放在第一项上：键盘照样走得动（↑↓ 由浏览器的 Tab 管）。
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-row-menu=""
      style={{ left: at.x, top: at.y }}
      className={`fixed ${LAYER.popup} w-max min-w-36 max-w-72 rounded-xl border border-(color:--c-ddd2c5) bg-(color:--c-fffdf9) p-1.5 shadow-xl`}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role={item.checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={item.checked}
          disabled={item.blocked !== null}
          title={item.blocked ?? undefined}
          onClick={() => {
            onClose();
            item.act();
          }}
          className="block w-full whitespace-nowrap rounded-lg px-3 py-1.5 text-left text-[13px] text-(color:--c-514840) transition hover:bg-(color:--c-f2ede5) disabled:cursor-default disabled:text-(color:--c-b5aca2) disabled:hover:bg-transparent"
        >
          {item.checked !== undefined && (
            <span aria-hidden className="mr-1.5 inline-block w-3 text-center">
              {item.checked ? "✓" : ""}
            </span>
          )}
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** 卷换一个位置：`id` 往前（`-1`）/ 往后（`1`）挪一格之后的整份先后；挪不动（已经在头 / 尾、找不到）是 `null`。 */
export function shiftedOrder(ids: readonly string[], id: string, by: -1 | 1): string[] | null {
  const at = ids.indexOf(id);
  const to = at + by;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}
