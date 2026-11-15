import { createContext, useContext } from "react";

/**
 * 在标签页布局里（`TabsWorkbench` 包着，作者 11-15 批，单子 order-tabs）：各页不再自己画右边那一栏（协作是一个标签，`UnifiedSidebar` 只画 `variant="tab"`
 * 那一种），也不换位置（`usePanesSwapped` 恒为 false——左右互换是两组标签页整组对换）。单独一个文件：`appearance.ts` 也要读它，不能连带拉进模型、会话。
 */
export const InTabsContext = createContext(false);
export const useInTabs = (): boolean => useContext(InTabsContext);

/**
 * 这一页所在的标签是不是刚操作的那一组的当前标签（`TabsWorkbench` 的 `TabBody` 给）。只用来判「挂上时能不能把焦点拿过去」（正文摆回光标，Chrome 放选区会顺手给焦点）：
 * 另一组那一页挂上时不抢焦点，不然它一拿到焦点就变成了刚操作的那一组。没有标签页那一层（单挂某一页的测试）是 `false`：不摆、不抢。
 */
export const TabFocusedContext = createContext(false);
export const useTabFocused = (): boolean => useContext(TabFocusedContext);

/**
 * 这一页在哪一组（`TabBody` 给；没有标签页那一层是 `null`）。给 `appearance.ts` 的 `usePageOnRight`：页面贴着窗口右边时，往右长的那几样（「字」那一片……）
 * 要往左长、抬头那几行要折——原来认的是「换过位置」（`panesSwapped`，那时正文排到右边那一格），现在认「在右组」。
 */
export const TabSideContext = createContext<"left" | "right" | null>(null);

/**
 * 这一页挂上时要不要把焦点接过来（`TabBody` 给）：会话换到另一处、开 / 切到这个标签那一刻，焦点在上一个标签的正文、输入框里——不经焦点换的那一下（快捷键、
 * 落定那一下换走了这一章），作者手还在键盘上，焦点得跟过来（e2e editor-ime-outside「拼字中途换了章」）。**只读不改**（渲染时问，StrictMode 会问两遍）。
 */
export const TabFocusHandoffContext = createContext<() => boolean>(() => false);
export const useFocusHandoff = (): (() => boolean) => useContext(TabFocusHandoffContext);
export const useTabSide = (): "left" | "right" | null => useContext(TabSideContext);
