import { createContext, useContext } from "react";

/**
 * 这一片界面是哪一条对话的（不同对话同时回答，作者 11-16，单子 order-dual-run）：每个协作标签那一份协作格往下递它手上那一条（`CollabDock` 的 `TabInstanceSession`）。
 *
 * 「全自动在跑」「有一轮还在回答」那两份小仓（`autoMode.ts`、`roundRunning.ts`）按它认：递了就只看这一条——~~协作栏只挂一份，有一处在跑就全灰~~：A 在回答、在跑全自动时，
 * B 的卡、胶囊、方向块、「再抽一次」照常按得下去。没递（`null`）照旧看「有没有任何一条」：页面那一层的替换 / 撤回删除 / 恢复动的是整本书，哪一条在答都得挡；单挂协作格的
 * 测试、会话那一层的只读锁定判定也是这一种。
 */
export const ThreadScope = createContext<string | null>(null);

export function useThreadScope(): string | null {
  return useContext(ThreadScope);
}
