import { useCallback, useSyncExternalStore } from "react";

/**
 * 协作栏输入框里**没发出去的字**（EXP-BATCH3 单 14 · U3 / U4）。一本书一份、一条对话一格。
 *
 * **住在组件树外面**：~~`PinnedThread` 的 `useState`~~——两件事都栽在那上面：
 * - U3：框和画全部轮的是同一个组件，作者每打一个字，长对话的几百轮全画一遍、每轮 markdown 重解析（exp：153 轮每个字约 1 秒）。字住在这里、
 *   框自己订阅（`useChatDraft`），打字只画框。
 * - U4：换一条对话就是换 `CollabThread` 的 `key`，`useState` 跟着没了——点「＋ 新对话」、从历史切到别的一条、刷新，打了一半的那句话都丢。
 *   字按对话记在这里，切走再切回来还在；「＋ 新对话」把这一句带过去（`moveChatDraft`，作者的意思就是「这句另开一条发」）；照书落在浏览器里
 *   （`localStorage`，同 `draftBackup.ts` 按 `packageName` 分书），刷新、关了再开还在。发出去了就清掉那一格。
 *
 * 浏览器存储读不到、写不进（隐私模式、被禁、满了）：照常能打能发，只是不留——内存里那一份照旧在，切对话不丢，刷新才丢。
 */

const PREFIX = "navelstar:chatDrafts:";

/**
 * 「新对话」那一格：手上是一条还没建、一轮都没说的新对话时，字记在这一格（`VariantAWrite` 递 `draftSlot`），~~记在它铸出来的 id 下~~——刷新以后新对话的 id
 * 是重铸的一枚，记在旧 id 下的字就找不回来了。建起来（发出第一句）以后那一条按它自己的 id 记。
 */
export const NEW_CHAT_SLOT = "(新对话)";
export const chatDraftsKey = (book: string): string => `${PREFIX}${book}`;

/** 每本书一张表：对话 id → 没发出去的字。只记有字的那几格。 */
const books = new Map<string, Map<string, string>>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function bookOf(book: string): Map<string, string> {
  const known = books.get(book);
  if (known !== undefined) return known;
  const loaded = new Map<string, string>();
  try {
    const raw = storage()?.getItem(chatDraftsKey(book));
    if (raw !== null && raw !== undefined) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) {
        for (const [threadId, text] of Object.entries(parsed)) if (typeof text === "string" && text !== "") loaded.set(threadId, text);
      }
    }
  } catch {
    // 读不出来、坏了：当没有。
  }
  books.set(book, loaded);
  return loaded;
}

function persist(book: string, drafts: Map<string, string>): void {
  try {
    const store = storage();
    if (store === null) return;
    if (drafts.size === 0) store.removeItem(chatDraftsKey(book));
    else store.setItem(chatDraftsKey(book), JSON.stringify(Object.fromEntries(drafts)));
  } catch {
    // 存不下：不挡作者打字，内存里那一份照旧在。
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** 这一条对话框里没发出去的字（没有就是空串）。 */
export function chatDraftOf(book: string, threadId: string): string {
  return bookOf(book).get(threadId) ?? "";
}

/** 改这一格（空串 = 清掉）。 */
export function setChatDraft(book: string, threadId: string, text: string): void {
  const drafts = bookOf(book);
  if ((drafts.get(threadId) ?? "") === text) return;
  if (text === "") drafts.delete(threadId);
  else drafts.set(threadId, text);
  persist(book, drafts);
  notify();
}

/**
 * 「＋ 新对话」：这一条框里没发的字挪到新的那一条（`from` 那一格清掉）。新的那一条本来有字（不该有：刚铸的 id）就接在后面，不盖掉。
 */
export function moveChatDraft(book: string, from: string, to: string): void {
  if (from === to) return;
  const drafts = bookOf(book);
  const moving = drafts.get(from) ?? "";
  if (moving === "") return;
  const there = drafts.get(to) ?? "";
  drafts.delete(from);
  drafts.set(to, there.trim() === "" ? moving : `${there}\n${moving}`);
  persist(book, drafts);
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 框那一格订阅自己这一格：别的对话、别的书的字换了，它不重画（快照是字符串，一样就不画）。 */
export function useChatDraft(book: string, threadId: string): [string, (text: string) => void] {
  const text = useSyncExternalStore(subscribe, () => chatDraftOf(book, threadId));
  const setText = useCallback((next: string) => setChatDraft(book, threadId, next), [book, threadId]);
  return [text, setText];
}

/** 测试收场时抹掉（模块级、落在 localStorage 上，不抹的话上一条打过的字会出现在下一条的框里）。 */
export function resetChatDraftsForTests(): void {
  books.clear();
  try {
    const store = storage();
    if (store !== null) for (const key of Object.keys(store)) if (key.startsWith(PREFIX)) store.removeItem(key);
  } catch {
    // 没有存储：内存那一份已经清了。
  }
  notify();
}
