import { manuscriptParagraphRanges } from "./manuscript";
import type { Beat, Chapter, ManuscriptSelection } from "./types";

/**
 * 作者自己拆章、合章（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」）里不碰 React 的那几件：光标停在哪儿能不能拆、拆在哪儿（`splitPointAt`），
 * 一章在同一卷里的下一章是谁、合不合得了（`mergeTarget`）。界面先照它们灰掉、说清为什么，不等后端回错（后端的规矩在
 * `backend/manuscript_structure.py`：拆点 `0 < offset < 正文长`、不能落在节拍范围严格的里面、新章名规整后不空；合只合同一卷里挨着的）。
 */

/** 拆点前后各摆几个字给作者看（确认框里「断在『……｜……』」那一句）。 */
const PEEK = 14;

export type SplitBeat = { id: string; title: string; start: number; end: number };

export type SplitPoint =
  | {
      ok: true;
      /** 发给后端的拆点（UTF-16，同编辑器里光标的口径：`ManuscriptSelection` 的 `from` 就是 JS 字符串下标）。 */
      offset: number;
      /** 留在这一章的节拍（没定范围的节拍也留下，同后端）、跟去新章的节拍：名字，按先后。 */
      staying: readonly string[];
      moving: readonly string[];
      /** 拆点前后那几个字（换行收成空格），确认框里摆。 */
      before: string;
      after: string;
      /** 前后各多少字（去掉空白不算）。 */
      beforeCount: number;
      afterCount: number;
    }
  | { ok: false; why: string; beat: SplitBeat | null };

/**
 * 光标停在一段的段尾（或者段与段之间的空行里）：拆点挪到下一段的段首。~~照光标原样拆~~：段尾那一下拆开，新的一章开头是一个空行；合回去时合章那一路
 * 再补一个换行（前一章不以换行结尾就补，`plan_chapter_merge`），段与段之间多出一行。挪到下一段段首，前一章以那一个换行结尾，合回去一个字都不差。
 * 段中间、段首不挪。后面已经没有下一段了交回正文长度（= 章尾，拆不了）。
 */
export function snapToParagraphStart(text: string, at: number): number {
  const paragraphs = manuscriptParagraphRanges(text);
  if (paragraphs.some((one) => one.from <= at && at < one.to)) return at;
  return paragraphs.find((one) => one.from > at)?.from ?? text.length;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** 拆点落在一个代理对中间（光标不会停在那儿，防一手）：往后挪一格，不把一个字劈成两半（后端回 `offset_splits_surrogate`）。 */
function wholeCharacter(text: string, at: number): number {
  return at > 0 && at < text.length && isHighSurrogate(text.charCodeAt(at - 1)) && isLowSurrogate(text.charCodeAt(at)) ? at + 1 : at;
}

const peek = (text: string) => text.replace(/\s+/g, " ").trim();
const counted = (text: string) => [...text.replace(/\s/g, "")].length;

/**
 * 光标停在这儿，能不能从这儿拆成两章；能的话拆在哪儿、哪几拍跟过去。说不能的那一句给作者看（灰着的那颗按钮、点它时工具条下面那一行）。
 *
 * - 没有光标 / 选着一段：拆在哪儿要一个光标。
 * - 光标在章首、章尾（前面 / 后面只有空白）：拆不了（后端回 `offset_out_of_range`）。
 * - 落在一个节拍的范围里（严格的里面；正好在开头、结尾可以）：说是哪个节拍挡着、怎么办（`beat` 交出去，界面给「挪到节拍开头 / 结尾」）。
 */
export function splitPointAt(text: string, selection: ManuscriptSelection | null, beats: readonly Beat[]): SplitPoint {
  if (selection === null) return { ok: false, why: "先在正文里点一下要拆开的地方，光标后面那一段会成为新的一章。", beat: null };
  if (selection.to > selection.from) return { ok: false, why: "正选着一段字。拆在哪儿要一个光标：点一下要拆开的地方再拆。", beat: null };
  const offset = wholeCharacter(text, snapToParagraphStart(text, selection.from));
  if (text.slice(0, offset).trim() === "") return { ok: false, why: "光标在这一章的开头，前面没有字，拆不了：把光标放到要拆开的地方。", beat: null };
  if (text.slice(offset).trim() === "") return { ok: false, why: "光标在这一章的末尾，后面没有字，拆不了：把光标放到要拆开的地方。", beat: null };
  const crossing = beats.find((beat) => beat.range !== null && beat.range.start < offset && offset < beat.range.end);
  if (crossing !== undefined && crossing.range !== null) {
    const title = crossing.title.trim() === "" ? "（没起名的节拍）" : crossing.title;
    return {
      ok: false,
      why: `光标在节拍「${title}」中间：一个节拍不能拆到两章里。把光标挪到这个节拍的开头或结尾再拆。`,
      beat: { id: crossing.id, title, start: crossing.range.start, end: crossing.range.end },
    };
  }
  const ordered = [...beats].sort((a, b) => a.position - b.position);
  const name = (beat: Beat) => (beat.title.trim() === "" ? "（没起名的节拍）" : beat.title);
  return {
    ok: true,
    offset,
    staying: ordered.filter((beat) => beat.range === null || beat.range.start < offset).map(name),
    moving: ordered.filter((beat) => beat.range !== null && beat.range.start >= offset).map(name),
    before: [...peek(text.slice(0, offset))].slice(-PEEK).join(""),
    after: [...peek(text.slice(offset))].slice(0, PEEK).join(""),
    beforeCount: counted(text.slice(0, offset)),
    afterCount: counted(text.slice(offset)),
  };
}

/**
 * 「挪到节拍开头 / 结尾」那两颗把光标挪到哪儿（`splitPointAt` 交出来的 `beat`）。开头那一下就是节拍的起点；结尾那一下是节拍的终点（段尾，拆的时候
 * 挪到下一段段首，同 `snapToParagraphStart`）。挪过去也拆不了（节拍从章首起、到章尾止）的那一头不给。
 */
export function beatEdges(text: string, beat: SplitBeat, beats: readonly Beat[]): { start: number | null; end: number | null } {
  const usable = (at: number) => splitPointAt(text, { from: at, to: at, text: "", paragraphIndex: 0 }, beats).ok;
  return { start: usable(beat.start) ? beat.start : null, end: usable(beat.end) ? beat.end : null };
}

export type MergeTarget = { ok: true; next: Chapter } | { ok: false; why: string };

/**
 * 「和下一章合并」：同一卷里排在它后面的那一章（未分卷那一组也是一组）。卷里最后一章没有下一章：灰着、说为什么（不跨卷——后端只合同一卷里挨着的，
 * `not_same_group`）。
 */
export function mergeTarget(chapters: readonly Chapter[], chapterId: string): MergeTarget {
  const self = chapters.find((one) => one.id === chapterId);
  if (self === undefined) return { ok: false, why: "这一章已经不在了。" };
  const group = chapters.filter((one) => one.volumeId === self.volumeId).sort((a, b) => a.position - b.position);
  const next = group[group.findIndex((one) => one.id === chapterId) + 1];
  if (next === undefined) return { ok: false, why: lastInGroupWhy(self.volumeId === null) };
  return { ok: true, next };
}

/** 一组（一卷，或者未分卷那一组）的最后一章为什么不能和下一章合并：章树那一行灰着那一颗、点了说的都是这一句。 */
export function lastInGroupWhy(unvolumed: boolean): string {
  return unvolumed ? "这是未分卷里的最后一章，后面没有下一章可合。" : "这是这一卷的最后一章，后面没有下一章可合（不跨卷合并）。";
}
