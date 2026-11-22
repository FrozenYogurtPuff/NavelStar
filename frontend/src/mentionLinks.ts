import type { ContextAddition, ContextOverride } from "./types";

/**
 * 协作输入框里 @ 留下的链接（作者 11-21，单子 order-mention-link；合同 `contracts/round-mentions.json`）：形状和纯函数。
 *
 * **叶子模块，只有类型 import**：`chatDrafts.ts` 要用它，而 `test-setup.ts` import 了 `chatDrafts.ts`——这里要是 import 应用模块（`cardTemplates`、
 * `model`……），test-setup 就把它们提前载进来，各测试的 `vi.mock` 全接不上。选单那一半（搜、排）在 `atMention.ts`。
 */

/** 能 @ 的几类（同后端 `agent.MENTION_KINDS`、合同 `contracts/round-mentions.json` 的 `kinds`）。名字就是 `CardKind` 里那几个。 */
export const MENTION_KINDS = ["concept", "relation", "chapter", "planNode", "material", "note"] as const;
export type MentionKind = (typeof MENTION_KINDS)[number];

export function isMentionKind(value: unknown): value is MentionKind {
  return typeof value === "string" && (MENTION_KINDS as readonly string[]).includes(value);
}

/**
 * 随一轮发出去、读回来的那一项（合同 `request.shape` / `response.shape`）：`start` / `end` 是那句话里的下标（JS 字符串下标就是 UTF-16），左闭右开，
 * 含「@」——那一截正好是「@」+ `label`。
 */
export type RoundMention = {
  readonly kind: MentionKind;
  readonly targetId: string;
  readonly label: string;
  readonly start: number;
  readonly end: number;
};

/**
 * 框里的一个链接（草稿里记着，`chatDrafts.ts`）：比发出去那一项多几格，都只在框里用。
 * - `key`：稳定身份，字挪了下标跟着变、它不变（撤销、对清单都按它认）；
 * - `entry` / `seed`：清单里那一条（`cardContext` 给的）和选中时一起落下的那几刻（`defaultMoments`）；
 * - `added`：是不是这一下把它加进清单的（选中前清单里没有它）。删链接时只拿掉这种、还没动过的（`removableEntry`）。
 */
export type DraftMention = RoundMention & {
  readonly key: string;
  readonly entry: ContextAddition;
  readonly seed?: ContextOverride;
  readonly added: boolean;
};

let mentionSeq = 0;
/** 新链接的 `key`。 */
export function newMentionKey(): string {
  mentionSeq += 1;
  return `m${Date.now().toString(36)}-${mentionSeq}`;
}

/** 这一项在这句话里还对得上：下标在界内、那一截正好是「@」+ 名字。 */
export function mentionFits(text: string, mention: Pick<RoundMention, "start" | "end" | "label">): boolean {
  return (
    Number.isInteger(mention.start) &&
    Number.isInteger(mention.end) &&
    mention.start >= 0 &&
    mention.end <= text.length &&
    text.slice(mention.start, mention.end) === `@${mention.label}`
  );
}

/** 选中一项：「@查询」那一截换成「@名字」，光标落在链接后面。 */
export function withMention(text: string, start: number, caret: number, label: string): { text: string; caret: number } {
  const link = `@${label}`;
  return { text: text.slice(0, start) + link + text.slice(caret), caret: start + link.length };
}

/**
 * 框里的字改了一下，链接跟着挪：旧版里 `[start, end)` 换成了 `inserted` 那么长的一截（`textChange.ts` 的 `editEndingAt` / `textChangeSpan` 算的）。
 * - 改在链接前面（含紧贴着链接开头插字）：整体后挪；
 * - 改在链接后面（含紧贴着链接末尾插字）：不动——两头都算链接外面；
 * - 碰到了链接（删了它、改了它里头的字）：这一条没了（盖住整块是删掉；只碰到一部分的走不到——光标进不去链接中间，见 `snapSelection`——走到了就退回普通字）。
 */
export function shiftMentions<M extends RoundMention>(mentions: readonly M[], start: number, end: number, inserted: number): M[] {
  const delta = inserted - (end - start);
  const out: M[] = [];
  for (const mention of mentions) {
    if (mention.end <= start) out.push(mention);
    else if (mention.start >= end) out.push(delta === 0 ? mention : { ...mention, start: mention.start + delta, end: mention.end + delta });
    // 其余：碰到了这一条，它没了。
  }
  return out;
}

/**
 * 选区 / 光标不许落在链接中间（链接是整块）：
 * - 光标落进去：往走的方向推到一头（`from` 是挪之前光标在哪；从左边进来推到末尾，从右边进来推到开头，点进去的推到近的那一头）；
 * - 选区的一头落进去：往外扩到整块。
 * 不用动就原样交回。
 */
export function snapSelection(
  mentions: readonly RoundMention[],
  start: number,
  end: number,
  from: number | null = null,
): { start: number; end: number } {
  const inside = (at: number) => mentions.find((mention) => mention.start < at && at < mention.end);
  if (start === end) {
    const hit = inside(start);
    if (hit === undefined) return { start, end };
    let to: number;
    if (from !== null && from <= hit.start) to = hit.end;
    else if (from !== null && from >= hit.end) to = hit.start;
    else to = start - hit.start <= hit.end - start ? hit.start : hit.end;
    return { start: to, end: to };
  }
  const head = inside(start);
  const tail = inside(end);
  return { start: head === undefined ? start : head.start, end: tail === undefined ? end : tail.end };
}

/** 光标正好在哪个链接的末尾 / 开头（退格、Delete 整块删用）。 */
export function mentionEndingAt<M extends RoundMention>(mentions: readonly M[], at: number): M | undefined {
  return mentions.find((mention) => mention.end === at);
}
export function mentionStartingAt<M extends RoundMention>(mentions: readonly M[], at: number): M | undefined {
  return mentions.find((mention) => mention.start === at);
}

/**
 * 发出去的那一份：框里的字 `trim()` 掉头尾空白（`Composer.submit` 一直是这么发的），链接下标跟着减掉开头去掉的那几格；落在去掉那截里的、
 * 对不上的丢掉。只留合同那五格，按先后。
 */
export function mentionsForSend(text: string, mentions: readonly RoundMention[]): { text: string; mentions: RoundMention[] } {
  const trimmed = text.trim();
  const lead = text.length - text.trimStart().length;
  const sent = [...mentions]
    .sort((a, b) => a.start - b.start)
    .map((one) => ({ kind: one.kind, targetId: one.targetId, label: one.label, start: one.start - lead, end: one.end - lead }))
    .filter((one) => mentionFits(trimmed, one));
  return { text: trimmed, mentions: sent };
}

/** 气泡上作者那句话切成几截：普通字和链接。对不上的、和前面重叠的链接当普通字（不画半截链接）。 */
export type MentionSegment = { readonly kind: "text"; readonly text: string } | { readonly kind: "mention"; readonly mention: RoundMention };

export function mentionSegments(text: string, mentions: readonly RoundMention[]): MentionSegment[] {
  const out: MentionSegment[] = [];
  let at = 0;
  for (const mention of [...mentions].sort((a, b) => a.start - b.start)) {
    if (mention.start < at || !mentionFits(text, mention)) continue;
    if (mention.start > at) out.push({ kind: "text", text: text.slice(at, mention.start) });
    out.push({ kind: "mention", mention });
    at = mention.end;
  }
  if (at < text.length || out.length === 0) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

function sameMoments(a: readonly (string | null)[] | undefined, b: readonly (string | null)[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((one, index) => one === b[index]);
}

/** 清单那一条现在的改动（`session.contextOverrides`）和选中那一下落下的（`seed`）一样：作者没动过它。空的和没有算一样。 */
export function sameOverride(now: ContextOverride | undefined, seed: ContextOverride | undefined): boolean {
  const a = now ?? {};
  const b = seed ?? {};
  return a.included === b.included && (a.note ?? "") === (b.note ?? "") && sameMoments(a.moments, b.moments);
}

/**
 * 框里删了这个链接，清单那一条跟着拿不拿掉（作者 11-21「只去掉刚才 @ 时加进来、还没动过的那一枚；本来就在上下文里的、改过时刻或备注的不动」）：
 * 是这个链接加进来的（`added`）、框里没有别的链接还指着它、清单里还在（作者没自己点 ×）、加进来以后没改过（`sameOverride`）。
 */
export function removableEntry(
  mention: DraftMention,
  stillInBox: readonly DraftMention[],
  additions: readonly ContextAddition[],
  overrides: Readonly<Record<string, ContextOverride>>,
): boolean {
  if (!mention.added) return false;
  if (stillInBox.some((other) => other.entry.id === mention.entry.id)) return false;
  if (!additions.some((one) => one.id === mention.entry.id)) return false;
  return sameOverride(overrides[mention.entry.id], mention.seed);
}

/** 认一项发出去 / 读回来的（合同 `response.shape`）；认不出是 `null`。 */
export function parseRoundMention(value: unknown): RoundMention | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, targetId, label, start, end } = value as Record<string, unknown>;
  if (!isMentionKind(kind) || typeof targetId !== "string" || targetId === "" || typeof label !== "string" || label.trim() === "") return null;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
  return { kind, targetId, label, start, end };
}

/** 读回来那一轮的 `mentions`：不是数组（老后端没有这一格）是 `[]`，认不出的那几项丢掉。 */
export function parseRoundMentions(value: unknown): RoundMention[] {
  if (!Array.isArray(value)) return [];
  return value.map(parseRoundMention).filter((one): one is RoundMention => one !== null);
}
