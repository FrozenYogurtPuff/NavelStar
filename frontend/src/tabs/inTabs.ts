import { createContext, useContext } from "react";

/**
 * 在标签页布局里（`TabsWorkbench` 包着，作者 11-15 批，单子 order-tabs）：各页不再自己画右边那一栏（协作是一个标签，`UnifiedSidebar` 只画 `variant="tab"`
 * 那一种），也不换位置（`usePanesSwapped` 恒为 false——左右互换是两组标签页整组对换）。单独一个文件：`appearance.ts` 也要读它，不能连带拉进模型、会话。
 */
export const InTabsContext = createContext(false);
export const useInTabs = (): boolean => useContext(InTabsContext);
