import type { ChangeItemView } from "./api/writes";
import { atProposal, parseApplication, shapeOf, UNDO_CONTEXT, type WorkText } from "./changeList";
import { isUnlocatable, liveRecordedValueOf, liveTargetOf, type LiveTarget } from "./liveTarget";
import { revertInMemory, type TombstoneBook } from "./liveRevert";
import { manuscriptParagraphRanges } from "./manuscript";
import type { Work } from "./types";

/**
 * 已处理的卡 ↗：主界面上看**当时的改动**（作者 10-29：「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？」「之前不是说，
 * 已经放弃的卡片也应该能显示当时的diff么」「所以点击↗ 的时候应该跳转到当时的diff」；单子 order-fe-card-jump-diff）。
 *
 * 画的是卡上 `settledShow` 那一份，不拿今天的书重算：已采纳的照采纳记录里的前 → 后（A 改成 B 采纳了、书后来又改成 C，看到的是 A → B）；已放弃、
 * 作废的照它当初提的那一版。落点和待处理那张卡 ↗ 去的地方一样（`liveTargetOf` 的 `place`），进 live、只能看（会话那一层的 `recallChange`）。
 *
 * - **正文那两类**：画在今天那一章里它那一处。今天的章里还认得出那一截（前后文都在）就画在那一截上；前后文还在、中间后来改过的，照当时的前 → 后
 *   画在那一截上，`moved`；连前后文都认不出（那几段后来删了、挪了）就把当时那几段摆在当时的段号上（段数不够落章末），`moved`——胶囊上说一句
 *   「这一处后来改过，位置是当时的」。那一章整个没了是 `null`（↗ 不画）。
 * - **节点正文、卡面描述**：已采纳的照记录（`liveRecordedValueOf`），没采纳的照提议那一刻的快照（`atProposal`）判。那个节点 / 那张卡没了是 `null`。
 *   章纲、卷纲已采纳的同样照记录画（同一种「整格字换一份」）。
 * - **别的类**：没采纳的作品没被它动过，照今天的书判就是它当初那一版（同 `settledShow` 第 4 条），落点同待处理。已采纳的这里是 `null`：
 *   ~~画不出当时的样子~~（采纳之后真实那一行已经是改后的样子，主界面那一层只会画「还没采纳」的影子）——fix1 起走 `liveRevertTargetOf`：在内存里
 *   把它撤掉、照撤掉之后那一份当待处理画（作者 10-29「其它卡片同理」）。笔记正文（`noteEdit`）记录里有前后，但落点要的笔记所在的文件夹这一层查不到，也照 `null`。
 * - 待处理的不走这里（`liveTargetOf`）。
 */
export type LiveThen = {
  target: LiveTarget;
  /** 正文那一族画 diff 的底（同 `LiveShot.chapterText`：底里 `paint.span` 那一截换成 `paint.text` 就是画出来的「后」）；别的族 `null`。 */
  chapterText: string | null;
  /** 今天的章里那一处后来改过、或者找不到了：照当时的画、位置是当时的。 */
  moved: boolean;
};

export function liveThenTargetOf(item: ChangeItemView, work: WorkText): LiveThen | null {
  if (item.status === "pending") return null;
  const application = item.status === "adopted" ? parseApplication(item.application) : null;
  if (application !== null && application.kind === "chapter") {
    const { contextBefore, before, after, contextAfter } = application;
    // 当时那一章（提议那一刻的快照）里认出记录那一截；快照没有就只拿记录里那一小段当「当时」。
    const was = atProposal(item, work).chapters[application.chapterId];
    const needle = contextBefore + before + contextAfter;
    const found = was === undefined || needle === "" ? -1 : once(was, needle);
    const thenText = found >= 0 && was !== undefined ? was : needle;
    const start = (found >= 0 ? found : 0) + contextBefore.length;
    return placeInToday(
      { itemId: item.id, kind: item.kind, place: { page: "write", chapterId: application.chapterId, beatId: null } },
      application.chapterId,
      thenText,
      start,
      start + before.length,
      after,
      true,
      work,
    );
  }
  if (application !== null) {
    const recorded = liveRecordedValueOf(item, work);
    return recorded === null ? null : { target: recorded, chapterText: null, moved: false };
  }
  if (shapeOf(item.kind) === "text") {
    const then = atProposal(item, work);
    const located = liveTargetOf(item, then);
    if (isUnlocatable(located)) return null;
    const paint = located.paint;
    if (paint.of !== "manuscript") return { target: located, chapterText: null, moved: false };
    const thenText = then.chapters[paint.span.chapterId];
    if (thenText === undefined) return null;
    return placeInToday(located, paint.span.chapterId, thenText, paint.span.start, paint.span.end, paint.text, false, work);
  }
  if (item.status === "adopted") return null;
  const located = liveTargetOf(item, work);
  return isUnlocatable(located) ? null : { target: located, chapterText: null, moved: false };
}

/**
 * 已采纳、`liveThenTargetOf` 画不出来的那几类（结构那几族、参考资料、写作守则、笔记……，作者 10-29：「其它卡片同理」；单子 order-fe-card-jump-diff-fix1）：
 * **在内存里**把这一条撤掉（`liveRevert.ts`，一个字不写），得到它采纳之前那一处的样子（`work`），再把它当作待处理、照那一份交给待处理预览那一套
 * （`liveTargetOf`）。看历史修改的那一会儿主界面照 `work` 画（会话的 `planWork`）。
 *
 * `moved`：撤回判定说「已经修改，无法撤回」（后来又改过），照样照记下的「前」画，旁边说一句（同正文那一套）。`textOf` 是接线层那一份 `workTextOf`
 * （这一层不碰草稿和锁）。撤不出来、或者撤出来的那一份上它定位不住，是 `null`（↗ 不画）。
 */
export function liveRevertTargetOf(
  item: ChangeItemView,
  book: Work,
  tombstones: TombstoneBook,
  textOf: (work: Work) => WorkText,
  moved: boolean,
): (LiveThen & { work: Work }) | null {
  const before = revertInMemory(book, item, tombstones);
  if (before === null) return null;
  const text = textOf(before);
  const located = liveTargetOf({ ...item, status: "pending" }, text);
  if (isUnlocatable(located)) return null;
  const chapterText = located.paint.of === "manuscript" ? (text.chapters[located.paint.span.chapterId] ?? null) : null;
  return { target: located, chapterText, moved, work: before };
}

/** `needle` 在 `text` 里恰好一处：那一处；没有、不止一处、空串是 -1。 */
function once(text: string, needle: string): number {
  if (needle === "") return -1;
  const first = text.indexOf(needle);
  return first >= 0 && text.indexOf(needle, first + 1) < 0 ? first : -1;
}

/**
 * 当时那一章里 `[start, end)` 那一截改成 `after`，画进**今天**那一章。次序：
 *
 * 1. 今天的章就是当时那一份：原样画。
 * 2. 已采纳、今天的章里还是写进去的那一截（前文 + 新文 + 后文恰好一处）：把它换回当时的「前」当底。
 * 3. 今天的章里还是当时的「前」（前文 + 旧文 + 后文恰好一处，没采纳的多半是这样）：底就是今天的章。
 * 4. 前文、后文都还在、中间那一截后来改过（A → B 采纳了、后来又改成 C）：中间那一截换成当时的「前」当底，画当时的前 → 后，`moved`。
 * 5. 都认不出：当时那几段（改动落在的那几段整段）摆在今天这一章的同一个段号上，段数不够落章末，`moved`。
 *
 * 前后文各取 `UNDO_CONTEXT` 个字，同采纳记录、撤回判定那一把尺。今天那一章不在了是 `null`。
 */
function placeInToday(
  skeleton: Pick<LiveTarget, "itemId" | "kind" | "place">,
  chapterId: string,
  thenText: string,
  start: number,
  end: number,
  after: string,
  adopted: boolean,
  work: WorkText,
): LiveThen | null {
  const today = work.chapters[chapterId];
  if (today === undefined) return null;
  const before = thenText.slice(start, end);
  const draw = (base: string, at: number, moved: boolean): LiveThen => ({
    target: {
      ...skeleton,
      paint: { of: "manuscript", span: { chapterId, start: at, end: at + before.length }, text: after, current: before, proposed: after },
      drifted: false,
    },
    chapterText: base,
    moved,
  });
  if (thenText === today) return draw(today, start, false);
  const head = thenText.slice(Math.max(0, start - UNDO_CONTEXT), start);
  const tail = thenText.slice(end, end + UNDO_CONTEXT);
  if (adopted) {
    const written = once(today, head + after + tail);
    if (written >= 0) {
      const at = written + head.length;
      return draw(today.slice(0, at) + before + today.slice(at + after.length), at, false);
    }
  }
  const untouched = once(today, head + before + tail);
  if (untouched >= 0) return draw(today, untouched + head.length, false);
  if (head !== "" && tail !== "") {
    const lead = once(today, head);
    const at = lead + head.length;
    const close = lead < 0 ? -1 : today.indexOf(tail, at);
    // 中间那一截不跨出当时那几段：多出来的换行说明认到的是别处的前后文。
    const lines = (text: string) => text.split("\n").length;
    if (close >= 0 && lines(today.slice(at, close)) <= Math.max(lines(before), lines(after))) {
      return draw(today.slice(0, at) + before + today.slice(close), at, true);
    }
  }
  const ranges = manuscriptParagraphRanges(thenText);
  const first = ranges.findIndex((range) => range.to >= start);
  const last = ranges.findIndex((range) => range.to >= end);
  const from = first < 0 ? start : Math.min(ranges[first].from, start);
  const to = last < 0 ? Math.max(end, thenText.length) : Math.max(ranges[last].to, end);
  const block = thenText.slice(from, to);
  const slots = manuscriptParagraphRanges(today);
  const paragraph = first < 0 ? ranges.length : first;
  if (paragraph < slots.length) {
    const at = slots[paragraph].from;
    return draw(today.slice(0, at) + block + "\n" + today.slice(at), at + (start - from), true);
  }
  const gap = today === "" || today.endsWith("\n") ? "" : "\n";
  return draw(today + gap + block, today.length + gap.length + (start - from), true);
}
