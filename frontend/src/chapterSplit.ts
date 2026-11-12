import { manuscriptParagraphRanges } from "./manuscript";
import { buildNarrativeOrder } from "./model";
import type { Beat, Chapter, Work } from "./types";

/**
 * 作者自己拆章、合章（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」；作者 11-12 重做，单子 `orders/order-split-merge-redesign.md`）里不碰 React 的那几件：
 * 正文里哪几处能拆（`splitCandidates`：只在两段之间）、拆点落在哪个节拍中间（`crossingBeat`，不拦，后端拆节拍）、「并入下一章」的下一章（`nextInBook`，全书顺序）、
 * 「与上一章 / 下一章合并」各合谁（`mergeTargets`，同一卷里挨着的）。界面先照它们灰掉、说清为什么，不等后端回错（后端的规矩在 `backend/manuscript_structure.py`）。
 *
 * ~~光标停在哪儿能不能拆、拆在哪儿（`splitPointAt`、`snapToParagraphStart`），光标在节拍中间拦着、「挪到节拍开头 / 结尾」（`beatEdges`），只和下一章合（`mergeTarget`）~~：
 * 作者 11-12 取消，删了。
 */

/** 拆走的那一截有多少字（空白不算）。 */
const counted = (text: string) => [...text.replace(/\s/g, "")].length;

// ~~`lastInGroupWhy`（一组的最后一章为什么不能和下一章合并）~~：合并按全书顺序找上一章 / 下一章以后不用了（`mergeTargets`）。

// ---------------------------------------------------------------------------
// 拆章 / 合章重做（作者 11-12「拆章的功能非常难用，不知所云」，单子 `orders/order-split-merge-redesign.md`）
// ---------------------------------------------------------------------------

/** 工具条上拆章那一颗按下去时选的那一种：拆出来的那一截并入下一章 / 独立成一章。 */
export type SplitMode = "intoNext" | "independent";

/** 下拉里两项的字，同工具条按下时旁边标的那几个字。 */
export const SPLIT_MODE_LABEL: Readonly<Record<SplitMode, string>> = {
  intoNext: "拆分内容并入下一章",
  independent: "拆分内容独立成章",
};
/** 按下状态时按钮旁标的当前模式（短的那一截）。 */
export const SPLIT_MODE_SHORT: Readonly<Record<SplitMode, string>> = {
  intoNext: "并入下一章",
  independent: "独立成章",
};

/** 正文里那条细线上的字。 */
export const SPLIT_HERE_LABEL = "✂ 在这里拆分章节";

/**
 * 正文里能拆的地方：**只在两段之间**（CONTROL 补定：段落边界，不在一段中间）——第二段起每一段的段首，前后都还有字。空行不算一段
 * （`manuscriptParagraphRanges` 跳过空行），拆点落在空行后面那一段的段首：前一章以换行结尾，合回去一个字不差（同 `snapToParagraphStart`）。
 */
export function splitCandidates(text: string): number[] {
  return manuscriptParagraphRanges(text)
    .slice(1)
    .map((one) => one.from)
    .filter((at) => text.slice(0, at).trim() !== "" && text.slice(at).trim() !== "");
}

/** 一个节拍没起名时说成什么（同从前拦截那一句）。 */
const beatName = (beat: Beat) => (beat.title.trim() === "" ? "（未命名节拍）" : beat.title);

/**
 * 拆点落在哪个节拍中间（严格的里面；正好在开头、结尾不算）。不拦（CONTROL 补定）：后端把它拆成两段，上半留原名、下半叫「{原名}（续）」，
 * 确认框里说一句（`crossingSentence`）。
 */
export function crossingBeat(beats: readonly Beat[], offset: number): Beat | null {
  return beats.find((beat) => beat.range !== null && beat.range.start < offset && offset < beat.range.end) ?? null;
}

/** 节拍被拆开时下半段的名字（同后端 `split_beat` 那一套）。 */
export const continuedBeatTitle = (title: string): string => `${title}（续）`;

/** 确认框里跨节拍那一句。 */
export function crossingSentence(beat: Beat): string {
  const name = beatName(beat);
  return `拆分处在节拍「${name}」中间：这个节拍会拆成两段，后半段叫「${continuedBeatTitle(name)}」。`;
}

/** 独立成章时新章节默认叫什么（作者 11-12：「原章名（下）」，输入框里可以改）。 */
export const defaultSplitTitle = (title: string): string => `${title.trim() === "" ? "未命名章节" : title.trim()}（下）`;

/** 拆点后面要拆走的那一截有多少字（空白不算），确认框「后面 N 字…」那一句用。 */
export const charactersAfter = (text: string, offset: number): number => counted(text.slice(offset));

const bookOrderCache = new WeakMap<Work, Chapter[]>();

/** 全书顺序（同章号：`model.ts` 的 `buildNarrativeOrder`，卷按卷的先后、未分卷的排最后）。同一份作品只排一次。 */
export function chaptersInBookOrder(work: Work): Chapter[] {
  const cached = bookOrderCache.get(work);
  if (cached !== undefined) return cached;
  const { chapterOrder } = buildNarrativeOrder(work);
  const ordered = work.chapters
    .filter((one) => chapterOrder.has(one.id))
    .sort((a, b) => (chapterOrder.get(a.id) ?? 0) - (chapterOrder.get(b.id) ?? 0));
  bookOrderCache.set(work, ordered);
  return ordered;
}

/** 全书最后一章 / 第一章那一句（最后一章那一句同后端 409 `no_next_chapter` 的 detail）。 */
export const LAST_IN_BOOK = "已是全书最后一章，没有下一章。";
export const FIRST_IN_BOOK = "已是全书第一章，没有上一章。";

export type NextInBook = { ok: true; next: Chapter } | { ok: false; why: string };

/**
 * 「拆分内容并入下一章」的下一章：**按全书顺序**（CONTROL 补定，可以是下一卷的第一章；顺序同章号 `buildNarrativeOrder`，卷按卷的先后、未分卷的排最后）。
 * 全书最后一章没有下一章：那一项灰着，旁边一句为什么。
 */
export function nextInBook(order: readonly Chapter[], chapterId: string): NextInBook {
  const at = order.findIndex((one) => one.id === chapterId);
  if (at < 0) return { ok: false, why: "这一章已经不在了。" };
  const next = order[at + 1];
  // 同后端 409 `no_next_chapter` 那一句（be 82a1bbd）。
  return next === undefined ? { ok: false, why: LAST_IN_BOOK } : { ok: true, next };
}

export type MergeSide = "previous" | "next";
/** 合并下拉里一项：合得了是和谁合；合不了是为什么。 */
export type MergeOption = { ok: true; other: Chapter } | { ok: false; why: string };
export type MergeTargets = Readonly<Record<MergeSide, MergeOption>>;

/** 合并下拉里两项的字。 */
export const MERGE_SIDE_LABEL: Readonly<Record<MergeSide, string>> = {
  previous: "与上一章合并",
  next: "与下一章合并",
};

/**
 * 「与上一章合并」「与下一章合并」各合谁：**全书顺序**里挨着的那一章（`order` 是 `chaptersInBookOrder`）。合并只能在同一卷里（后端 `not_same_group`，
 * CONTROL 11-12）：挨着的那一章在另一卷时那一项灰着、说「上一章在另一卷，不能合并。」；全书第一章 / 最后一章没有那一边。合并后一律留前面那一章
 * （名字、时间点用它的，CONTROL 补定）。~~只看同一卷里的先后、「这是这一卷的最后一章」~~：作者看到的是全书顺序。
 */
export function mergeTargets(order: readonly Chapter[], chapterId: string): MergeTargets {
  const at = order.findIndex((one) => one.id === chapterId);
  if (at < 0) {
    const gone: MergeOption = { ok: false, why: "这一章已经不在了。" };
    return { previous: gone, next: gone };
  }
  const self = order[at];
  const option = (other: Chapter | undefined, side: MergeSide): MergeOption => {
    if (other === undefined) return { ok: false, why: side === "previous" ? FIRST_IN_BOOK : LAST_IN_BOOK };
    if (other.volumeId !== self.volumeId) {
      const which = side === "previous" ? "上一章" : "下一章";
      return { ok: false, why: self.volumeId === null || other.volumeId === null ? `${which}不在同一卷，不能合并。` : `${which}在另一卷，不能合并。` };
    }
    return { ok: true, other };
  };
  return { previous: option(order[at - 1], "previous"), next: option(order[at + 1], "next") };
}
