import { useLayoutEffect, useRef } from "react";
import { Glyph } from "../ui";

/**
 * 浮窗里整页那一种开 / 收它自己那一栏的那一颗（「收起列表」/「显示列表」，`floatLayout.ts` 的 `sidebarOpen`）。单子 order-float-strip：那一页收起它那一栏时浮窗里头左边留一条竖条
 * （`ListStrip.tsx` 的 `ListStripView`），**这一颗跟着挪进竖条最上面**——照主界面「展开侧栏在竖条最上面」那一条（`SidebarToggle`：展开时在书名左边，收起时在竖条最上面，不两处都有）：
 * - 那一栏开着：在浮窗标签条上「＋」右边（`FloatWindows.tsx`，原来那个位置、原来那个大小），点了收起。
 * - 那一栏收着、留着竖条：在竖条最上面（32 见方，同「展开侧栏」那一颗），点了展开，回到标签条上。标签条上那一颗这时不画。
 * - 协作那一种浮窗本来不画那一栏、收起也不出竖条：这一颗照旧一直在标签条上。
 * 图标同原来（`menu`，三道杠），读屏名、悬停同那一句。
 *
 * **焦点**：点了以后这一颗换了地方（原来那一颗卸掉）——**它原来就有焦点**（键盘 Tab 过来按的）才把焦点交给换过去的那一颗，接着按回车就能点回来。鼠标点标签条上那一颗时焦点
 * 本来就不过去（`FloatWindows.tsx` 的 `keepFocus`，光标留在正文里），这时不抢：~~同 `SidebarToggle` 一律交过去~~——收一下列表，正文里的光标就跑到竖条上去了。
 */
let handFocusOver = false;

export function FloatListToggle({ open, onToggle, size }: { open: boolean; onToggle: () => void; size: "tab" | "strip" }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!handFocusOver) return;
    handFocusOver = false;
    ref.current?.focus();
  }, []);
  const label = open ? "收起列表" : "显示列表";
  return (
    <button
      ref={ref}
      type="button"
      data-float-list-toggle={open ? "collapse" : "expand"}
      aria-label={label}
      title={label}
      onClick={() => {
        handFocusOver = document.activeElement === ref.current;
        onToggle();
        // 换过去的那一颗在这一下里就挂上、认领焦点；没挂上（协作那一种，还是这一颗）就不留给以后别处挂上的那一颗。
        window.setTimeout(() => {
          handFocusOver = false;
        }, 0);
      }}
      className={
        size === "strip"
          ? "grid h-8 w-8 shrink-0 place-items-center rounded-[7px] text-[15px] text-(color:--c-81766d) outline-none transition hover:bg-(color:--c-ebe4da) hover:text-(color:--c-514840) focus-visible:ring-2 focus-visible:ring-(color:--c-c59a62)"
          : "grid h-[22px] w-[22px] shrink-0 place-items-center rounded-md text-[14px] text-(color:--c-8d8277) hover:bg-(color:--c-e9e2d8) hover:text-(color:--c-4d4742)"
      }
    >
      <Glyph name="menu" />
    </button>
  );
}
