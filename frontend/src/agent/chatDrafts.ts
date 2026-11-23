import { useCallback, useSyncExternalStore } from "react";
import { isMentionKind, mentionFits, type DraftMention } from "../mentionLinks";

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
 *
 * **一格是「字 + 框里的链接」**（作者 11-21 @ 留链接，单子 order-mention-link，`ChatDraft`）：~~一格一串字~~。落在浏览器里时没有链接的那一格照旧存一串字
 * （老的读得懂、老版本程序也读得懂），有链接的存 `{text, mentions}`；读回来对不上那串字的链接丢掉（当普通字）。
 */

const PREFIX = "navelstar:chatDrafts:";

/**
 * 「新对话」那一格：手上是一条还没建、一轮都没说的新对话时，字记在这一格（`VariantAWrite` 递 `draftSlot`），~~记在它铸出来的 id 下~~——刷新以后新对话的 id
 * 是重铸的一枚，记在旧 id 下的字就找不回来了。建起来（发出第一句）以后那一条按它自己的 id 记。
 */
export const NEW_CHAT_SLOT = "(新对话)";
export const chatDraftsKey = (book: string): string => `${PREFIX}${book}`;

/** 一格：没发出去的字，和框里那几个链接（下标就是这串字里的）。 */
export type ChatDraft = { readonly text: string; readonly mentions: readonly DraftMention[] };
const EMPTY: ChatDraft = { text: "", mentions: [] };

/** 每本书一张表：对话 id → 那一格。只记有字的那几格。 */
const books = new Map<string, Map<string, ChatDraft>>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 落在浏览器里的一个链接认不认得出（形状对、下标对得上那串字）。认不出的丢掉，那几个字当普通字。 */
function storedMention(text: string, value: unknown): DraftMention | null {
  if (typeof value !== "object" || value === null) return null;
  const one = value as Record<string, unknown>;
  const entry = one.entry as Record<string, unknown> | null | undefined;
  if (!isMentionKind(one.kind) || typeof one.targetId !== "string" || typeof one.label !== "string" || typeof one.key !== "string") return null;
  if (typeof one.start !== "number" || typeof one.end !== "number" || typeof one.added !== "boolean") return null;
  if (typeof entry !== "object" || entry === null || typeof entry.id !== "string" || typeof entry.section !== "string") return null;
  const mention = { ...(one as unknown as DraftMention) };
  return mentionFits(text, mention) ? mention : null;
}

function storedDraft(value: unknown): ChatDraft | null {
  if (typeof value === "string") return value === "" ? null : { text: value, mentions: [] };
  if (typeof value !== "object" || value === null) return null;
  const { text, mentions } = value as { text?: unknown; mentions?: unknown };
  if (typeof text !== "string" || text === "") return null;
  const kept = Array.isArray(mentions) ? mentions.map((one) => storedMention(text, one)).filter((one): one is DraftMention => one !== null) : [];
  return { text, mentions: kept };
}

function bookOf(book: string): Map<string, ChatDraft> {
  const known = books.get(book);
  if (known !== undefined) return known;
  const loaded = new Map<string, ChatDraft>();
  try {
    const raw = storage()?.getItem(chatDraftsKey(book));
    if (raw !== null && raw !== undefined) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) {
        for (const [threadId, value] of Object.entries(parsed)) {
          const draft = storedDraft(value);
          if (draft !== null) loaded.set(threadId, draft);
        }
      }
    }
  } catch {
    // 读不出来、坏了：当没有。
  }
  books.set(book, loaded);
  return loaded;
}

function persist(book: string, drafts: Map<string, ChatDraft>): void {
  try {
    const store = storage();
    if (store === null) return;
    if (drafts.size === 0) store.removeItem(chatDraftsKey(book));
    else
      store.setItem(
        chatDraftsKey(book),
        // 没有链接的那一格照旧存一串字（同加链接之前，老版本程序也读得懂）。
        JSON.stringify(Object.fromEntries([...drafts].map(([id, draft]) => [id, draft.mentions.length === 0 ? draft.text : draft]))),
      );
  } catch {
    // 存不下：不挡作者打字，内存里那一份照旧在。
  }
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** 这一条对话框里没发出去的字（没有就是空串）。 */
export function chatDraftOf(book: string, threadId: string): string {
  return chatDraftEntryOf(book, threadId).text;
}

/** 这一格整份（字 + 链接）。没有就是同一个空的（`useSyncExternalStore` 的快照要稳）。 */
export function chatDraftEntryOf(book: string, threadId: string): ChatDraft {
  return bookOf(book).get(threadId) ?? EMPTY;
}

/** 换这一格整份（字空了 = 清掉，链接跟着没）。 */
export function setChatDraftEntry(book: string, threadId: string, draft: ChatDraft): void {
  const drafts = bookOf(book);
  const held = drafts.get(threadId) ?? EMPTY;
  if (held.text === draft.text && held.mentions === draft.mentions) return;
  if (draft.text === "") drafts.delete(threadId);
  else drafts.set(threadId, draft);
  persist(book, drafts);
  notify();
}

/**
 * 只改这一格的字（空串 = 清掉）：链接照原下标还对得上的留着（没发出去的那句话接在末尾时，前面那几个链接原样在），对不上的丢掉。
 * 框里打字不走这一条（`Composer` 自己算链接怎么挪，交整份，`setChatDraftEntry`）。
 */
export function setChatDraft(book: string, threadId: string, text: string): void {
  const held = chatDraftEntryOf(book, threadId);
  if (held.text === text) return;
  setChatDraftEntry(book, threadId, { text, mentions: held.mentions.filter((one) => mentionFits(text, one)) });
}

/**
 * 「＋ 新对话」：这一条框里没发的字挪到新的那一条（`from` 那一格清掉）。新的那一条本来有字（不该有：刚铸的 id）就接在后面，不盖掉。
 */
export function moveChatDraft(book: string, from: string, to: string): void {
  if (from === to) return;
  const drafts = bookOf(book);
  const moving = drafts.get(from) ?? EMPTY;
  if (moving.text === "") return;
  const there = drafts.get(to) ?? EMPTY;
  drafts.delete(from);
  if (there.text.trim() === "") drafts.set(to, moving);
  else {
    // 接在后面：挪过来的那几个链接往后错开「原来那串字 + 一个换行」那么多格。
    const shift = there.text.length + 1;
    drafts.set(to, {
      text: `${there.text}\n${moving.text}`,
      mentions: [...there.mentions, ...moving.mentions.map((one) => ({ ...one, start: one.start + shift, end: one.end + shift }))],
    });
  }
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

/** 同上，整份（字 + 链接）：快照是那一格的对象，没改就是同一个，不重画。 */
export function useChatDraftEntry(book: string, threadId: string): [ChatDraft, (draft: ChatDraft) => void] {
  const draft = useSyncExternalStore(subscribe, () => chatDraftEntryOf(book, threadId));
  const setDraft = useCallback((next: ChatDraft) => setChatDraftEntry(book, threadId, next), [book, threadId]);
  return [draft, setDraft];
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
