import { useCallback, useEffect, useRef, useState } from "react";

/**
 * 正文的撤销 / 重做。
 *
 * **不用 `document.execCommand("undo")`。** 正文是 contentEditable，但那份文本的
 * 主人是 React 这边（`session.drafts`）：换章、查找替换、采纳一条提议、从历史版本
 * 还原——这几条路都是直接把 `textContent` 整段换掉的（见 `PlainTextManuscript` 里
 * 那个 `changedOutsideEditor` 的 layout effect）。浏览器自己那份编辑历史记的是
 * 「谁在这个 DOM 上敲过什么」，它没见过这几次替换，撤出来的是一段对不上的旧 DOM。
 * 那不是少撤一步，是把作者的稿子改成一份从来没存在过的东西。
 *
 * 所以这一份历史记的是**草稿文本本身**：一格一个完整快照，撤销就是把那一格交回
 * `session.setDraftText`。整章一份字符串，几千字量级，快照比算 diff 便宜也比算
 * diff 好懂——而且它天然对得上「文本现在是什么样」这唯一一个判据。
 *
 * ## 什么时候落一格
 *
 * **按输入停顿合并，不是一个字一格。** 一个字一格的话，作者写完一段想撤回去要按
 * 三百下。停顿之内的连续输入换掉同一格的结果（`coalesce`），停顿之外才摞新的一格。
 * 判「停顿」的钟从外面注入（`now`），因为测试里量不出真实时间——jsdom 里三次
 * `fireEvent.input` 落在同一毫秒上。
 *
 * ## 谁写进来都算
 *
 * 这一层只看 `text` 变了没有，不问是谁改的。作者敲的、「全部替换」一次改的、采纳
 * 一条提议改的，都进同一条历史——这正是作者要的：按错了「全部替换」能撤回去。
 *
 * 撤销自己造成的那一次 `text` 变化不会再落一格：撤完当前那一格的内容就等于新的
 * `text`，下面那句 `entries[index] === text` 直接返回原状态。
 */

const NEVER = Number.NEGATIVE_INFINITY;

/** 多久没动算「停下来了」。 */
export const DRAFT_HISTORY_PAUSE_MS = 700;

/**
 * 最多记几格。一格是一整章的文本，几千字算下来两百格也就一两兆——但没有上限的
 * 东西迟早会有人写一整天，所以这里给一个。满了从最老的一头丢。
 */
export const DRAFT_HISTORY_LIMIT = 200;

type Stack = {
  /** 这摞快照是哪一章的。换章整摞重来——撤销撤到别的章去是最坏的一种「有反应」。 */
  chapterId: string | null;
  /** 同 `useDraftHistory` 的 `resetKey`：变了整摞重来。 */
  resetKey: number;
  entries: readonly string[];
  index: number;
  /** 最近一次落格的时刻。撤销 / 重做之后归 `NEVER`，让下一次输入必定另起一格。 */
  lastAt: number;
};

export type DraftHistory = {
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
};

export function useDraftHistory({
  chapterId,
  text,
  resetKey = 0,
  onRestore,
  pauseMs = DRAFT_HISTORY_PAUSE_MS,
  limit = DRAFT_HISTORY_LIMIT,
  now = Date.now,
}: {
  chapterId: string | null;
  text: string;
  /**
   * 变一次就把这一摞清成只剩眼前这一份（同换章）。拆章 / 合章 / 撤销它们落地时用（作者 11-12 重做拆合，单子 order-split-merge-redesign）：那几下是
   * 「结构」的一步，撤销走拆合自己那一条（`/chapters/structure-undo`）；留在这一摞里的话 ⌘Z 会把合进来的字当一次打字撤掉，书里那一章却已经没了。
   */
  resetKey?: number;
  /** 把这一格的文本交回去。唯一的写入口仍然是 `session.setDraftText`。 */
  onRestore: (text: string) => void;
  pauseMs?: number;
  limit?: number;
  now?: () => number;
}): DraftHistory {
  const [stack, setStack] = useState<Stack>(() => ({
    chapterId,
    resetKey,
    entries: [text],
    index: 0,
    lastAt: NEVER,
  }));

  // 都是「最新的那一个」，不是依赖：回调每次渲染都是新的闭包，进依赖数组会让下面
  // 那个 effect 每渲染跑一次。同 `PlainTextManuscript` 里那一排 `...Ref`。
  const onRestoreRef = useRef(onRestore);
  const nowRef = useRef(now);
  const stackRef = useRef(stack);
  onRestoreRef.current = onRestore;
  nowRef.current = now;
  stackRef.current = stack;

  useEffect(() => {
    setStack((previous) => {
      if (previous.chapterId !== chapterId || previous.resetKey !== resetKey) {
        return { chapterId, resetKey, entries: [text], index: 0, lastAt: NEVER };
      }
      // 撤销 / 重做自己造成的那一次变化在这里止步：当前这一格就是它。
      if (previous.entries[previous.index] === text) return previous;

      const at = nowRef.current();
      // 落一格就把「重做」那一段扔了：作者改写了历史的这一支。
      const kept = previous.entries.slice(0, previous.index + 1);
      // 停顿之内：换掉这一格的结果，不摞新的。第一次改动一定不合并
      // （`lastAt` 是 `NEVER`），所以打开这一章时那一格永远留得住。
      const coalesce = previous.index > 0 && at - previous.lastAt < pauseMs;
      const entries = coalesce ? [...kept.slice(0, -1), text] : [...kept, text];
      // 合并之后又变回上一格的样子（打一个字又删掉），那就不该有这一格。
      if (entries.length > 1 && entries[entries.length - 1] === entries[entries.length - 2]) {
        entries.pop();
      }
      const overflow = Math.max(0, entries.length - limit);
      const trimmed = overflow > 0 ? entries.slice(overflow) : entries;
      return {
        chapterId,
        resetKey,
        entries: trimmed,
        index: trimmed.length - 1,
        lastAt: at,
      };
    });
  }, [chapterId, limit, pauseMs, resetKey, text]);

  /**
   * 走一格。**先置状态再交文本**，两句都在事件处理里而不是在 `setStack` 的更新函数
   * 里：更新函数在 `StrictMode` 下会被调两次，把 `onRestore` 写在里面等于每次撤销
   * 往写入队列里塞两条一模一样的写。
   */
  const step = useCallback((delta: number) => {
    const current = stackRef.current;
    const index = current.index + delta;
    if (index < 0 || index >= current.entries.length) return;
    const next = { ...current, index, lastAt: NEVER };
    stackRef.current = next;
    setStack(next);
    onRestoreRef.current(current.entries[index]);
  }, []);

  const undo = useCallback(() => step(-1), [step]);
  const redo = useCallback(() => step(1), [step]);

  return {
    canUndo: stack.index > 0,
    canRedo: stack.index < stack.entries.length - 1,
    undo,
    redo,
  };
}
