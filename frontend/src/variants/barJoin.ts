import { createContext } from "react";

/**
 * 输入框上面那一条（`ProposalBar`）此刻画没画出来，报给它所在的那一截输入框（`CollabDock` 的 `data-collab-dock`）：画着时那一截标 `data-bar-joined`，输入框那个白框上边改成直角、
 * 去掉上边框，和那一条连成一个区域（作者 11-16「提议x条和live mode合并到一个区域内，不要分割线」，order-tabs2-fixups ③D；同原型「提议 3 条」那一行和输入框是一体的）。
 * 单独一个文件：`ProposalBar` 从 `CollabDock` 拿的话两边互相 import。外面没包（单挂那一条的测试）是什么都不做。
 */
export const BarJoinContext = createContext<(shown: boolean) => void>(() => undefined);
