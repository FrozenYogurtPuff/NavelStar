import { useCallback, useSyncExternalStore } from "react";
import { fetchThreadLength, startCompress, undoCompress, type CompactionAttempt, type ThreadLength } from "../api/compaction";

/**
 * 每条对话的长度和压缩状态（长对话第二步，单 33 ④ ⑤；合同 `contracts/long-chat-2.json`）。对话那一格（`CollabThread`：提示条、分隔线、太长失败那一路）
 * 和抬头那颗「压缩」（`CollabPane`）读同一份，按一下哪一颗都是同一个结果。
 *
 * - 一轮说完、压缩 / 撤回之后、换到这一条时读一次（`refreshThreadLength`）。
 * - 后端在压（`compaction.running`）就每秒再读一次，直到它停（压完、没换、被打断都算停）；停了就不再读。不在压不轮询。
 * - 「压缩」点下去那一刻记一下（`clickedAt`）：这之后的那一次结果不是「换上了」时，界面说一句为什么（`last.detail`）。
 */

export type CompactionEntry = {
  /** 最近读回来的那一份；还没读过、这一条还没建（404）是 `null`。 */
  readonly length: ThreadLength | null;
  /** 正在发「压缩」/「撤回压缩」那一下（回包还没到）。 */
  readonly pending: "compress" | "undo" | null;
  /** 上一次「压缩」/「撤回压缩」没发成（409 正在回答、连不上……）：给作者看的那一句。下一次点或读成功清掉。 */
  readonly error: string | null;
  /** 作者在这次打开里点「压缩」的那一刻（ISO）；没点过是 `null`。 */
  readonly clickedAt: string | null;
};

const EMPTY: CompactionEntry = { length: null, pending: null, error: null, clickedAt: null };
/** 后端在压时多久再读一次。 */
export const COMPACTION_POLL_MS = 1000;

const entries = new Map<string, CompactionEntry>();
const listeners = new Map<string, Set<() => void>>();
const polls = new Map<string, ReturnType<typeof setTimeout>>();
/** 同一条同时只读一次：读着的那一份，后来的人等它。 */
const inFlight = new Map<string, Promise<ThreadLength | null>>();

function entryOf(threadId: string): CompactionEntry {
  return entries.get(threadId) ?? EMPTY;
}

function patch(threadId: string, next: Partial<CompactionEntry>): void {
  entries.set(threadId, { ...entryOf(threadId), ...next });
  for (const listener of listeners.get(threadId) ?? []) listener();
}

function schedulePoll(threadId: string): void {
  if (polls.has(threadId)) return;
  polls.set(
    threadId,
    setTimeout(() => {
      polls.delete(threadId);
      void refreshThreadLength(threadId);
    }, COMPACTION_POLL_MS),
  );
}

/**
 * 读一次这条对话现在多长。后端在压就接着每秒读，直到它停。读不回来照旧留着上一份（404：这一条还没建，记成 `null`）。
 *
 * `fresh`（点了「压缩」/「撤回压缩」之后那一次，AITRUST 第 6 条）：正在读的那一次是点之前发的，~~直接复用它~~——它回的是点之前的样子（不在压），
 * 于是不轮询、界面停在旧状态。等它回来再另读一次。
 */
export function refreshThreadLength(threadId: string, options: { readonly fresh?: boolean } = {}): Promise<ThreadLength | null> {
  const running = inFlight.get(threadId);
  if (running !== undefined) {
    if (!options.fresh) return running;
    const again = () => refreshThreadLength(threadId, options);
    return running.then(again, again);
  }
  const reading = fetchThreadLength(threadId)
    .then((answered) => {
      if (answered.ok) {
        patch(threadId, { length: answered.value });
        if (answered.value.compaction.running) schedulePoll(threadId);
        /*
          ~~刚压完（上一次读到在压、这一次不在压了）隔一秒再读一次~~（fc5e839）：那是后端量长度和读压缩状态不在同一刻、压完那一下读到「正在用的那一份有了、
          长度还是压之前的」的下游补丁，而且压得快时前端根本没看到过在压、补丁不触发。修在后端源头（be LENFIX 7d43ff4：`thread_length` 前后各读一次压缩
          状态、对得上才算），这里不留。
        */
        return answered.value;
      }
      // 404（`failureOf` 记成 `http_404`）：这一条还没建、或者整条已删除。
      if (answered.failure.kind === "http_404") patch(threadId, { length: null });
      return entryOf(threadId).length;
    })
    .finally(() => {
      inFlight.delete(threadId);
    });
  inFlight.set(threadId, reading);
  return reading;
}

/**
 * 一轮说完读的那一次（`CollabThread` 每一轮结束时调）。过了自动线的话，后端是在这一轮收尾**之后**另起线程量、压（`compaction.after_round`），刚说完那一下
 * 读到的多半还是「不在压」——那就隔一秒再读，直到看见它在压（之后照常每秒读到它停）、或者有了这一轮之后的那一次结果、或者已经不过自动线、或者等满
 * `followMs`（后端没压：比如这一条已经在压别的、量不出来）。不过自动线就只读这一次。
 * 过了自动线、但现在没有能压的轮次（`compressibleRounds` 是 0）或者窗口小到只剩说明（`tightWindow`）：后端不起线程（单子 order-compaction-fix，合同
 * `length.compactionFix.auto`），也只读这一次。
 */
export async function refreshAfterRound(threadId: string, alive: () => boolean, followMs = 10_000): Promise<void> {
  const since = Date.now() - 1000;
  const until = Date.now() + followMs;
  for (;;) {
    const length = await refreshThreadLength(threadId);
    if (length === null || !alive()) return;
    const { running, last } = length.compaction;
    if (running || length.tokens < length.lines.auto || length.compressibleRounds === 0 || length.tightWindow !== null) return;
    if (last !== null && Date.parse(last.at) >= since) return;
    if (Date.now() >= until) return;
    await new Promise((resolve) => setTimeout(resolve, COMPACTION_POLL_MS));
    if (!alive()) return;
  }
}

/**
 * 等后端压完（`compaction.running` 变 false），回压完那一刻读到的那一份；读不回来回 `null`。太长失败那一路（重发之前）用。
 * `alive` 返回 false（这一格卸了、换了一条）就不等了。
 */
export async function waitCompactionSettled(threadId: string, alive: () => boolean = () => true): Promise<ThreadLength | null> {
  let length = await refreshThreadLength(threadId);
  while (length !== null && length.compaction.running && alive()) {
    await new Promise((resolve) => setTimeout(resolve, COMPACTION_POLL_MS));
    if (!alive()) return null;
    length = await refreshThreadLength(threadId);
  }
  return length;
}

/**
 * 太长失败那一路（合同 `tooLong.flow`）：后端报「太长」的同时已经在后台开压——等**这一次**压完（不在压了、`last` 是 `since` 之后的那一次），回那一次的结果。
 * 一直不在压、也没有 `since` 之后的结果（后端没开压）超过 `graceMs` 就不等了，回 `null`；读不回来、`alive` 返回 false 也回 `null`。
 * 按时刻比（同一台机器上的后端，`at` 是 UTC 的 ISO 串），留一秒余量。
 */
export async function waitForAttemptSince(
  threadId: string,
  since: string,
  alive: () => boolean,
  graceMs = 5000,
): Promise<CompactionAttempt | null> {
  const sinceMs = Date.parse(since) - 1000;
  let idleFrom = Date.now();
  for (;;) {
    if (!alive()) return null;
    const length = await refreshThreadLength(threadId);
    if (length === null || !alive()) return null;
    const { running, last } = length.compaction;
    if (!running && last !== null && Date.parse(last.at) >= sinceMs) return last;
    if (running) idleFrom = Date.now();
    else if (Date.now() - idleFrom > graceMs) return null;
    await new Promise((resolve) => setTimeout(resolve, COMPACTION_POLL_MS));
  }
}

/** 点「压缩」：后台开压，接着读到它停。没发成（正在回答 409、连不上）记下那一句。 */
export async function compressThread(threadId: string): Promise<void> {
  if (entryOf(threadId).pending !== null) return;
  patch(threadId, { pending: "compress", error: null, clickedAt: new Date().toISOString() });
  const answered = await startCompress(threadId);
  patch(threadId, { pending: null, error: answered.ok ? null : `压缩失败：${answered.failure.detail}` });
  await refreshThreadLength(threadId, { fresh: true });
}

/** 点「撤回压缩」：下一轮又整段发。 */
export async function undoThreadCompress(threadId: string): Promise<void> {
  if (entryOf(threadId).pending !== null) return;
  patch(threadId, { pending: "undo", error: null });
  const answered = await undoCompress(threadId);
  patch(threadId, { pending: null, error: answered.ok ? null : `撤回压缩失败：${answered.failure.detail}` });
  await refreshThreadLength(threadId, { fresh: true });
}

/** 这一条的那一份（`null` = 还没有对话可读，回空的那一份）。 */
export function useThreadCompaction(threadId: string | null): CompactionEntry {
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
  const read = useCallback(() => (threadId === null ? EMPTY : entryOf(threadId)), [threadId]);
  return useSyncExternalStore(subscribe, read, read);
}

/** 这一条现在记着的那一份（不读后端）：太长失败那一路压成了、重发那一刻记下这次压到第几轮（返修 c 那一行小字）。 */
export function threadLengthNow(threadId: string): ThreadLength | null {
  return entryOf(threadId).length;
}

/**
 * 「这条对话已经很长了」那一条出不出（单子 order-compaction-fix fe 第 1 条）：**照后端的 `suggestCompress`**——过提示线、而且现在真有能压的轮次、
 * 而且窗口没有小到只剩说明，后端一处判（合同 `length.compactionFix.suggestCompress`），这一侧不再拼条件。
 * ~~只看过没过提示线~~（`overPromptLine`）：固定那一截大、窗口被调低时每一轮连新对话都提示，点了压缩永远回「对话较短」。
 */
export function shouldHintCompaction(length: ThreadLength | null): boolean {
  return length !== null && length.suggestCompress;
}

/** 测试用：清掉全部记着的、停掉全部轮询。 */
export function resetCompactionStore(): void {
  for (const timer of polls.values()) clearTimeout(timer);
  polls.clear();
  entries.clear();
  inFlight.clear();
  listeners.clear();
}
