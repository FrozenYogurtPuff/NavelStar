import { useLayoutEffect, useRef } from "react";
import { Glyph } from "../ui";
import { useOptionalTabs } from "./TabsProvider";

/**
 * 「侧栏」那一颗（收起 / 展开列表栏）。~~图标栏里书架下面那一颗~~（作者 11-15 批，单子 order-tabs 第 3 节）——作者 11-20：「将侧栏按钮移动到图中书名左侧，这样更能看出是
 * 侧边栏，与现在的按钮栏脱钩」（单子 order-1119-layout-text F 第 2 条）：
 * - 侧栏展开：在列表栏头一行书名的左边（`VariantA.tsx` 的 `BookTitleRow`），点了收起。
 * - 侧栏收起（书名那一行跟着不见了）：在最左那一组标签栏的最左头、那颗折叠按钮的左边（`TabsWorkbench.tsx` 的 `TabBar`）；最左那一组最小化着就在那一条竖条最上面
 *   （`MinimizedStrip`，那时它就是最左那一组）。点了展开，按钮回到书名左边。
 * 同一个图标（汉堡），鼠标停上去写「收起侧栏」/「展开侧栏」，读屏名同那一句。开 / 收照旧记在这本书的标签布局里（`TabsProvider` 的 `sidebarCollapsed`）。没有快捷键（原来也没有）。
 *
 * 点了以后这一颗换了地方（原来那一颗跟着那一行卸掉）：焦点交给换过去的那一颗，键盘接着按回车就能点回来，不掉到页面最外面。
 */
let handFocusOver = false;

export function SidebarToggle() {
  const tabs = useOptionalTabs();
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!handFocusOver) return;
    handFocusOver = false;
    ref.current?.focus();
  }, []);
  if (tabs === null) return null;
  const collapsed = tabs.sidebarCollapsed;
  const label = collapsed ? "展开侧栏" : "收起侧栏";
  return (
    <button
      ref={ref}
      type="button"
      data-sidebar-toggle={collapsed ? "expand" : "collapse"}
      aria-label={label}
      title={label}
      onClick={() => {
        handFocusOver = true;
        tabs.setSidebarCollapsed(!collapsed);
        // 换过去的那一颗在这一下里就挂上、认领焦点；万一没挂上（这一层没画它），不留给以后别处挂上的那一颗。
        window.setTimeout(() => {
          handFocusOver = false;
        }, 0);
      }}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-[15px] text-(color:--c-81766d) outline-none transition hover:bg-(color:--c-fffdf9)/60 hover:text-(color:--c-514840) focus-visible:ring-2 focus-visible:ring-(color:--c-c59a62)"
    >
      <Glyph name="railSidebar" />
    </button>
  );
}
