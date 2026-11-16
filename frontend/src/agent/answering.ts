import { createContext, useContext } from "react";

/** 一条正在回答的对话（协作主页那一行要的：第一句、说过几轮）。 */
export type AnsweringThread = { readonly firstMessage: string | null; readonly roundCount: number };

/**
 * 此刻正在回答的那几条对话（按对话 id）——每个协作标签一份协作格，正在答的那几份报上来（`CollabDock`），**连关掉了标签、在后台接着答的那一份**（作者 11-16 定（丙）：
 * 「标签关掉，这条对话在后台接着答完，答完的内容在协作主页那条对话里看得到」）。协作主页那一行照它写「正在回答」，还没进库的补一行；答完那一条从这里拿掉，主页重读一遍目录。
 * 外面没包 `CollabDock`（单挂协作格的测试）是空的。
 */
export const AnsweringThreads = createContext<ReadonlyMap<string, AnsweringThread>>(new Map());

export function useAnsweringThreads(): ReadonlyMap<string, AnsweringThread> {
  return useContext(AnsweringThreads);
}
