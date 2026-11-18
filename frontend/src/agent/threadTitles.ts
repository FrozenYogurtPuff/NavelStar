import { useCallback, useSyncExternalStore } from "react";

/**
 * 每条协作对话的 AI 标题，这一页里只有一份（作者 11-18，单子 order-ai-thread-title；后端接口 `worker-out/thread-title-be/iface.md`）。对话页抬头、标签栏上那个
 * 协作标签（组里的、浮窗里的）、协作主页那一条、协作对话管理那一行都读这一份——**同一条对话开在哪里都叫同一个名字，换的时候一起换**。
 *
 * 三种写进来的路：
 * - **读到的**（主页列表、管理页列表、开一条对话时读的那一份，`noteThreadTitle`）：是「现在的标题」，不算换，不做动效。比手上那一份新（`titleAt` 晚）才换。
 * - **问这一轮的**（`CollabThread` 一轮结束以后问 `…/runs/{runId}/title`）：问之前 `beginTitleAsk`，回来 `endTitleAsk`。`changed` 才算换（`changes` 加一，动效按它认），
 *   同一个 `titleAt` 只算一次（连着两轮结束、中间那一轮跳过时两轮问回来的是同一次换，iface 第 3 节）。
 * - **问着的时候列表读到的不算数**：一轮结束那一下主页的列表也在重读，后端标题已经换了的话列表比问的那一条先到——先换上了，问的那一条回来就没有可动的了。
 *   所以有一次在问，这一条就停在问之前那个标题上，等问的那一条回来再换（换上它回的那个）。
 *
 * 这个文件不 import 应用里别的模块（`test-setup.ts` 每条测试后从这里清空，同 `tabModel.ts` 头上说的那一条）。
 */

export type ThreadTitleEntry = {
  /** 这条对话现在的标题；没有（第一轮的还没回来、老对话从没起过）是 `null`，各处照旧写第一句。 */
  readonly title: string | null;
  /** 最近一次换标题那一刻（后端给的 ISO 串）；没有是 `null`。 */
  readonly titleAt: string | null;
  /** 这一页里 AI 真换了几次标题（`changed`，按 `titleAt` 去重）：动效只看它，读到的不算。 */
  readonly changes: number;
  /** 正在问的那几次（一轮结束以后问 `…/title`，还没回来）。 */
  readonly asking: number;
  /** 手上这一份是真读到 / 问到过的；`false` = 只是问之前占的一格（那时什么都没读到过），各处照列表那一份写。 */
  readonly known: boolean;
  /** 上一次算成「换了」的那个 `titleAt`（同一次换只动一次）。 */
  readonly lastChangeAt: string | null;
};

/** 动效认的那一格：哪一条对话、它换到第几次了。换了一条对话（同一个标签从主页进了一条）不算换。 */
export type TitleChange = { readonly id: string; readonly n: number };

/** 列表、单条那一份里带的两格（老后端没有：`undefined`）。 */
export type ListedTitle = { readonly title?: string | null; readonly titleAt?: string | null };

const entries = new Map<string, ThreadTitleEntry>();
const listeners = new Map<string, Set<() => void>>();
const anyListeners = new Set<() => void>();
let version = 0;

function emit(threadId: string): void {
  version += 1;
  for (const listener of listeners.get(threadId) ?? []) listener();
  for (const listener of anyListeners) listener();
}

const timeOf = (iso: string | null | undefined): number => {
  if (iso === null || iso === undefined) return Number.NEGATIVE_INFINITY;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/** `a` 比 `b` 晚（没有的算最早）。 */
const later = (a: string | null | undefined, b: string | null | undefined): boolean => timeOf(a) > timeOf(b);

/**
 * 读到的标题（主页列表、管理页列表、开一条对话读的那一份）：不算换。这一条正在问就不动（见文件头）；手上那一份比它新或一样新也不动。老后端没有这一格
 * （`title` 是 `undefined`）不记。
 */
export function noteThreadTitle(threadId: string, title: string | null | undefined, titleAt: string | null | undefined): void {
  if (title === undefined) return;
  const held = entries.get(threadId);
  if (held !== undefined && held.known && (held.asking > 0 || !later(titleAt, held.titleAt))) return;
  if (held !== undefined && held.asking > 0) {
    // 问之前占的那一格（还什么都没读到过）：记成读到的这一份，问着照样停在它上面。
    entries.set(threadId, { ...held, title, titleAt: titleAt ?? null, known: true });
    emit(threadId);
    return;
  }
  entries.set(threadId, {
    title,
    titleAt: titleAt ?? null,
    changes: held?.changes ?? 0,
    asking: 0,
    known: true,
    lastChangeAt: held?.lastChangeAt ?? null,
  });
  emit(threadId);
}

/** 一串列表那一份一起记（主页、管理页读回来那一下）。 */
export function noteThreadTitles(threads: readonly ({ readonly threadId: string } & ListedTitle)[]): void {
  for (const one of threads) noteThreadTitle(one.threadId, one.title, one.titleAt);
}

/** 一轮结束、开始问 `…/title`：问着的时候列表读到的不算数。 */
export function beginTitleAsk(threadId: string): void {
  const held = entries.get(threadId);
  entries.set(
    threadId,
    held === undefined
      ? { title: null, titleAt: null, changes: 0, asking: 1, known: false, lastChangeAt: null }
      : { ...held, asking: held.asking + 1 },
  );
  emit(threadId);
}

/** 问 `…/title` 回来的那一份（`AgentRunTitle`）；没问成（连不上、认不出）是 `null`。 */
export type AskedTitle = { readonly title: string | null; readonly titleAt: string | null; readonly changed: boolean };

/**
 * 问回来了：`changed` 而且这个 `titleAt` 没算过 → 换上、`changes` 加一（各处做动效）。没换 → 照它回的「现在的标题」对一下（比手上的新就换上，不动）。
 */
export function endTitleAsk(threadId: string, answer: AskedTitle | null): void {
  const held = entries.get(threadId);
  if (held === undefined) return;
  const asking = Math.max(0, held.asking - 1);
  if (answer === null) {
    entries.set(threadId, { ...held, asking });
  } else if (answer.changed && answer.titleAt !== held.lastChangeAt) {
    entries.set(threadId, {
      title: answer.title,
      titleAt: answer.titleAt,
      changes: held.changes + 1,
      asking,
      known: true,
      lastChangeAt: answer.titleAt,
    });
  } else if (!held.known || !later(held.titleAt, answer.titleAt)) {
    entries.set(threadId, { ...held, title: answer.title, titleAt: answer.titleAt, asking, known: true });
  } else {
    entries.set(threadId, { ...held, asking });
  }
  emit(threadId);
}

/** 这一条手上那一份（不订阅）。 */
export function threadTitleNow(threadId: string): ThreadTitleEntry | null {
  return entries.get(threadId) ?? null;
}

/**
 * 该写哪个标题：手上这一份（真读到 / 问到过的）和传进来的列表那一份，取新的那个；这一条正在问就取手上的（见文件头）。手上没有就是列表那一份。
 */
export function pickTitle(held: ThreadTitleEntry | null, listed?: ListedTitle): string | null {
  if (held === null || !held.known) return listed?.title ?? null;
  if (held.asking > 0) return held.title;
  if (listed !== undefined && listed.title !== undefined && later(listed.titleAt, held.titleAt)) return listed.title;
  return held.title;
}

/**
 * 一条对话现在写哪个标题、换到第几次了（`threadId` 是 `null`：还没建的新对话、协作主页那个标签——没有标题，也不动）。`listed`：这一处手上那一份（列表那一行、
 * 标签记着的），手上这一份没有时照它写。
 */
export function useThreadTitle(threadId: string | null, listed?: ListedTitle): { title: string | null; change: TitleChange | null } {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (threadId === null) return () => undefined;
      const set = listeners.get(threadId) ?? new Set();
      set.add(listener);
      listeners.set(threadId, set);
      return () => {
        set.delete(listener);
      };
    },
    [threadId],
  );
  const read = useCallback(() => (threadId === null ? null : (entries.get(threadId) ?? null)), [threadId]);
  const held = useSyncExternalStore(subscribe, read, read);
  if (threadId === null) return { title: null, change: null };
  return { title: pickTitle(held, listed), change: { id: threadId, n: held?.changes ?? 0 } };
}

const subscribeAny = (listener: () => void) => {
  anyListeners.add(listener);
  return () => {
    anyListeners.delete(listener);
  };
};
const readVersion = () => version;

/** 任何一条的标题变了就换一个数（标签页那一层拿它把标签上记着的名字跟上，`TabsProvider`）。 */
export function useThreadTitlesVersion(): number {
  return useSyncExternalStore(subscribeAny, readVersion, readVersion);
}

/** 测试用：清空。 */
export function resetThreadTitles(): void {
  entries.clear();
  listeners.clear();
  anyListeners.clear();
  version = 0;
}
