import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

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
 *
 * ## 同一章开两份：共用一摞（`share`）
 *
 * 作者 11-19「允许同一个页面多开」，单子 order-1119-layout-text D 第 3 条「撤销各撤各的还是共用（fe 定、写理由）」——**共用**：同一章开着的几个正文页（左右两组各一份……）
 * 拿同一摞（按章认，`shared`），在哪一份里撤都是撤这一章最近那一下，不管是在哪一份里打的。理由：这一摞记的本来就是「这一章的字」（上面「谁写进来都算」），各记一摞的话，
 * 左边撤一下，右边那一摞看见字变了当成一次新的改动摞上去；再在右边撤，撤回去的是左边刚撤掉的那一下——越撤越乱。同 Word、VS Code 同一份文件开两个窗口共用一份撤销。
 * 这一章最后一个正文页卸掉，那一摞跟着扔（同从前切走就没了）；头一个挂上的从眼前这一份字起一摞新的（不接别处留下的旧摞）。
 * 只给正文页开（`VariantAWrite`）。浮窗里的章卡照旧自己一摞（`FloatCard`：只在能写的时候记、接过来写之后按 ⌘Z 不撤别处写的字，正好相反）。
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
  /** 起这一摞时那一份的 `resetKey`（只留着看；整摞重来认的是「这一份的 `resetKey` 变了」，见 hook 里那一段）。 */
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

/** 一摞放在哪：一个正文页自己（`localStack`），或者同一章几个正文页共用（`sharedStack`）。读、改、订阅三样，`useSyncExternalStore` 接。 */
type StackStore = {
  get: () => Stack;
  set: (change: (previous: Stack) => Stack) => void;
  subscribe: (listener: () => void) => () => void;
};

function makeStore(initial: Stack): StackStore & { replace: (stack: Stack) => void } {
  let stack = initial;
  const listeners = new Set<() => void>();
  const replace = (next: Stack) => {
    if (next === stack) return;
    stack = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => stack,
    set: (change) => replace(change(stack)),
    replace,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type SharedStack = ReturnType<typeof makeStore> & { holders: number };
/**
 * 同一章共用的那几摞，按章 id，**一章一个、建了就不换**（几个正文页拿到的一定是同一个；~~最后一个卸掉就从表里删~~：同一组里两个同章标签互切，卸掉的那一份先删、挂上的那一份
 * 手上还是删掉的那一个，下一份就接不上了）。`holders`：几个正文页挂着它；最后一个卸掉只把里面那一摞字清掉（`emptyStack`），表里留一个空壳。
 */
const shared = new Map<string, SharedStack>();

const emptyStack = (chapterId: string): Stack => ({ chapterId, resetKey: 0, entries: [""], index: 0, lastAt: NEVER });

function sharedStack(chapterId: string): SharedStack {
  const held = shared.get(chapterId);
  if (held !== undefined) return held;
  const made: SharedStack = { ...makeStore(emptyStack(chapterId)), holders: 0 };
  shared.set(chapterId, made);
  return made;
}

export function useDraftHistory({
  chapterId,
  text,
  resetKey = 0,
  onRestore,
  pauseMs = DRAFT_HISTORY_PAUSE_MS,
  limit = DRAFT_HISTORY_LIMIT,
  now = Date.now,
  share = false,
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
  /** 同一章开着的几个正文页共用这一摞（文件头「同一章开两份」）。不给就是这一份自己一摞（同从前）。 */
  share?: boolean;
}): DraftHistory {
  const fresh = (): Stack => ({ chapterId, resetKey, entries: [text], index: 0, lastAt: NEVER });
  const [local] = useState(() => makeStore(fresh()));
  const sharedKey = share && chapterId !== null ? chapterId : null;
  // 按章认那一摞（换章换一摞）。还没有人挂着的那一摞是空壳：真挂上那一下（下面那个 effect）才起。
  const store = useMemo<StackStore>(() => (sharedKey === null ? local : sharedStack(sharedKey)), [sharedKey, local]);
  const stack = useSyncExternalStore(store.subscribe, store.get);

  // 都是「最新的那一个」，不是依赖：回调每次渲染都是新的闭包，进依赖数组会让下面
  // 那个 effect 每渲染跑一次。同 `PlainTextManuscript` 里那一排 `...Ref`。
  const onRestoreRef = useRef(onRestore);
  const nowRef = useRef(now);
  const freshRef = useRef(fresh);
  const storeRef = useRef(store);
  onRestoreRef.current = onRestore;
  nowRef.current = now;
  freshRef.current = fresh;
  storeRef.current = store;

  /*
    共用那一摞挂上 / 卸掉（要写在记字那一个前面：头一个挂上的先起一摞，再记）。头一个挂上：从眼前这一份字起一摞新的，不接空壳里留下的（不然 ⌘Z 撤出一份早不在眼前的旧字）。
    最后一个卸掉：那一摞字清掉（同从前切走就没了，也不一直占着内存）。
  */
  useEffect(() => {
    if (sharedKey === null) return;
    const held = sharedStack(sharedKey);
    if (held.holders === 0) held.replace(freshRef.current());
    held.holders += 1;
    return () => {
      held.holders -= 1;
      if (held.holders === 0) held.replace(emptyStack(sharedKey));
    };
  }, [sharedKey]);

  /**
   * 这一份的 `resetKey` 上一次是几：变了就整摞重来（拆合落地，见参数那一段）。~~拿摞上记的 `resetKey` 比~~：共用的那一摞是几个正文页的，各自数的拆合那一步可能不一样多
   * （后挂上的那一份从 0 数起），拿摞上的比会你清我、我清你；认「这一份自己的数变了」，几份同一拍都变就各清一次，清的都是同一份字。
   */
  const resetSeenRef = useRef(resetKey);

  useEffect(() => {
    const reset = resetSeenRef.current !== resetKey;
    resetSeenRef.current = resetKey;
    store.set((previous) => {
      if (reset || previous.chapterId !== chapterId) {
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
  }, [store, chapterId, limit, pauseMs, resetKey, text]);

  /**
   * 走一格。**先置状态再交文本**，两句都在事件处理里而不是在更新函数里：从前 `setStack` 的更新函数在 `StrictMode` 下会被调两次，把 `onRestore` 写在里面等于每次撤销
   * 往写入队列里塞两条一模一样的写。读现成那一摞（`store.get`，~~`stackRef`~~）：共用的那一摞可能刚被另一份改过、这一份还没画到。
   */
  const step = useCallback((delta: number) => {
    const held = storeRef.current;
    const current = held.get();
    const index = current.index + delta;
    if (index < 0 || index >= current.entries.length) return;
    const next = { ...current, index, lastAt: NEVER };
    held.set(() => next);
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
