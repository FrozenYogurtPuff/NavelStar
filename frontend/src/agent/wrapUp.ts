import { useSyncExternalStore } from "react";
import { newMentionKey, type DraftMention } from "../mentionLinks";
import type { ChatDraft } from "./chatDrafts";

/**
 * 「让 AI 收尾这一章」（单子 WRAPUP，作者 12-22「全部修改。」清单第 22 条：「AI 一次提出章纲回填、设定卡更新、该新建的卡，仍由你逐条点。」）。
 *
 * 章树里右键一章点这一项：协作栏的输入框里**备好**——选中内置技能「本章收尾」、@ 指明是哪一章、一句现成的话——**停在那里等作者点发送**，作者可以先加几句。
 * 框里已经有作者没发的字：不冲掉，这一句另起一行接在后面。正文是空的章，这一项灰着（`wrapUpBlocked`）。收尾完章节状态不变、也不提示去改（第 3 条）。
 *
 * 不放进「本章总览」：作者 11-14 说那一页「最好不要有额外可以编辑的内容，这个只是一个信息页」。
 *
 * **怎么递过去**：点的那一处（章树）和接的那一处（协作栏，`VariantAWrite` 的 `CollabTab`）不在一棵子树里，协作栏收起、换页时那一格还可能卸着——所以请求放在
 * 组件树外面（同 `chatDrafts.ts`），带号；看得见的那一份协作格（`CollabInstance.front`）挂着就接下来、拿掉（`takeWrapUp`），没挂着就等它挂上再接。
 */

/** 内置技能的 id（文件夹名，`backend/builtin_skills/本章收尾`）。 */
export const WRAP_UP_SKILL_ID = "本章收尾";
/** 菜单上那一项（单子原话）。 */
export const WRAP_UP_MENU_LABEL = "让 AI 收尾这一章";
/** 正文是空的章，那一项灰着时悬停的那一句。 */
export const WRAP_UP_EMPTY = "这一章还没有正文";
/** 多选着几章右键，那一项灰着时悬停的那一句（收尾只对一章）。 */
export const WRAP_UP_ONE_CHAPTER = "一次只能收尾一章";

/** 备好的那一句：「@第3章 青绫纸 写完了，帮我收尾这一章。」链接在开头（`wrapUpAsk` 算下标）。 */
export function wrapUpSentence(label: string): string {
  return `@${label} 写完了，帮我收尾这一章。`;
}

/** 这一章能不能收尾：正文空着（只有空白也算）不能，交回悬停那一句；能是 `null`。 */
export function wrapUpBlocked(text: string): string | null {
  return text.trim() === "" ? WRAP_UP_EMPTY : null;
}

/** 那一章的链接里不随位置变的几格（`DraftMention` 去掉下标和 key）。 */
export type WrapUpLink = Omit<DraftMention, "start" | "end" | "key">;

/**
 * 框里那一格加上这一句：空着就是这一句；有字就另起一行接在后面（**不冲掉**，原来的字和链接原样在前面）。末尾那一截已经是同一句（连点了两下）就原样不动。
 */
export function wrapUpAsk(held: ChatDraft, link: WrapUpLink): ChatDraft {
  const sentence = wrapUpSentence(link.label);
  if (held.text.endsWith(sentence)) return held;
  const lead = held.text.trim() === "" ? "" : `${held.text.replace(/\s+$/, "")}\n`;
  const start = lead.length;
  const mention: DraftMention = { ...link, key: newMentionKey(), start, end: start + link.label.length + 1 };
  const kept = lead === "" ? [] : held.mentions.filter((one) => one.end <= lead.length);
  return { text: lead + sentence, mentions: [...kept, mention] };
}

/* ---------------------------------------------------------------------------
 * 一次性的请求：章树发、协作栏收
 * ------------------------------------------------------------------------- */

export type WrapUpRequest = { readonly id: number; readonly chapterId: string };

let pending: WrapUpRequest | null = null;
let sequence = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 发一次（后发的盖掉还没接的那一次：作者连点两章，备的是后点的那一章）。 */
export function requestWrapUp(chapterId: string): void {
  sequence += 1;
  pending = { id: sequence, chapterId };
  notify();
}

/** 还没接的那一次（没有是 `null`）。 */
export function useWrapUpRequest(): WrapUpRequest | null {
  return useSyncExternalStore(subscribe, () => pending);
}

/** 接下来：是这一号才拿掉（中间又发了一次，那一次留着给下一拍接）。交回接没接到。 */
export function takeWrapUp(id: number): boolean {
  if (pending === null || pending.id !== id) return false;
  pending = null;
  notify();
  return true;
}

/* ---------------------------------------------------------------------------
 * 备好以后光标落进框里、停在末尾
 * ------------------------------------------------------------------------- */

let focusAsk: { readonly slot: string; readonly token: number } | null = null;
let focusSequence = 0;

/** 那一格（`${书}\u0000${对话格}`，同 `Composer` 的 `slotKey`）的框接一次焦点。 */
export function requestComposerFocus(slot: string): void {
  focusSequence += 1;
  focusAsk = { slot, token: focusSequence };
  notify();
}

/** 这一格要接的那一次焦点的号；别的格、没有是 `0`。框记着自己接过哪一号。 */
export function useComposerFocusToken(slot: string): number {
  return useSyncExternalStore(subscribe, () => (focusAsk !== null && focusAsk.slot === slot ? focusAsk.token : 0));
}

/** 框接到了这一号：拿掉（框重挂不再接一次旧的）。 */
export function takeComposerFocus(token: number): void {
  if (focusAsk === null || focusAsk.token !== token) return;
  focusAsk = null;
  notify();
}

/** 测试收场时清掉（模块级）。 */
export function resetWrapUpForTests(): void {
  pending = null;
  focusAsk = null;
}
