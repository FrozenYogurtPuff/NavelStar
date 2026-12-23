import type { components } from "./api/schema";
import { rememberedStatus } from "./chapterStatus";
import { insertChapterAt } from "./model";
import { manuscriptCharacterCount } from "./manuscript";
import type { Beat, Chapter, PlanNode, TextRef } from "./types";

/**
 * 拆章 / 拆节拍（以后合章 / 合节拍）用的**两种结构**（`design.md §6.1.0`），前端这一侧**只有这一份**：
 *
 * - 回包验型（`api/writes.ts` 的三条写入口）、
 * - 采纳记录验型（`changeList.ts` 的 `parseApplication`）、
 * - 判定与撤回判定里「本地现在是什么结构」（`chapterStructureNow` / `beatStructureNow`）、
 * - 落地（`session.tsx` 把回包的结构落进本地作品，本地状态与写入链已存值用同一组函数）。
 *
 * 三份各写一遍，就是三份会各自漂的「这一行有哪几个键」。纯函数，不 import react、不 import session。
 *
 * 形状逐键照后端 `backend/manuscript_structure.py` 的 `chapter_row` / `beat_row` / `text_ref_row` 与
 * `capture_chapter_structure` / `capture_beat_structure`，验型照 `backend/change_set.py` 的
 * `_chapter_row` / `_beat_row` / `_text_ref_row` / `_chapter_structure` / `_beat_structure`。
 */

export type ChapterRow = components["schemas"]["ChapterRow"];
export type BeatRow = components["schemas"]["BeatRow"];
export type TextRefRow = components["schemas"]["TextRefRow"];
export type ChapterStructure = components["schemas"]["ChapterStructure"];
export type BeatStructure = components["schemas"]["BeatStructure"];
export type Structure = ChapterStructure | BeatStructure;
/**
 * 「拆分内容并入下一章」那一下的前后（作者 11-12 拆章重做，be 82a1bbd `ChapterPairStructure`）：这一章、全书顺序的下一章（可以不在同一卷），两章的节拍、
 * 碰到两章的对应正文。**不进 `Structure` 那个联合**：它没有 `siblings`，`isChapterShaped` 会把它当成节拍那一种落；落地走自己那几个函数（`landPairChapters` /
 * `landPairBeatGroups`，引用照 `landTextRefs`）。
 */
export type ChapterPairStructure = components["schemas"]["ChapterPairStructure"];

// ---------------------------------------------------------------------------
// 验型：键**恰好**这些（后端 `_exact_keys`），多一个少一个都不认
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isInt = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value);

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every((key) => key in value);
}

export const CHAPTER_ROW_KEYS = ["id", "volumeId", "position", "title", "text", "outline", "timePointId"] as const;
export const BEAT_ROW_KEYS = [
  "id",
  "chapterId",
  "position",
  "title",
  "rangeStart",
  "rangeEnd",
  "color",
  "tailFollowing",
] as const;
export const TEXT_REF_ROW_KEYS = [
  "id",
  "nodeId",
  "position",
  "fromChapterId",
  "fromBeatId",
  "toChapterId",
  "toBeatId",
  "timePointId",
] as const;

export function isChapterRow(value: unknown): value is ChapterRow {
  return (
    hasExactKeys(value, CHAPTER_ROW_KEYS) &&
    isString(value.id) &&
    isStringOrNull(value.volumeId) &&
    isInt(value.position) &&
    value.position >= 0 &&
    isString(value.title) &&
    isString(value.text) &&
    isString(value.outline) &&
    isStringOrNull(value.timePointId)
  );
}

/** 范围两格：同为 `null`，或同为整数且 `0 ≤ start < end`（后端 `_valid_range`）。 */
function isRangePair(start: unknown, end: unknown): boolean {
  return (start === null && end === null) || (isInt(start) && isInt(end) && 0 <= start && start < end);
}

export function isBeatRow(value: unknown): value is BeatRow {
  return (
    hasExactKeys(value, BEAT_ROW_KEYS) &&
    isString(value.id) &&
    isString(value.chapterId) &&
    isInt(value.position) &&
    isString(value.title) &&
    isRangePair(value.rangeStart, value.rangeEnd) &&
    isString(value.color) &&
    typeof value.tailFollowing === "boolean"
  );
}

export function isTextRefRow(value: unknown): value is TextRefRow {
  return (
    hasExactKeys(value, TEXT_REF_ROW_KEYS) &&
    isString(value.id) &&
    isString(value.nodeId) &&
    isInt(value.position) &&
    isString(value.fromChapterId) &&
    isStringOrNull(value.fromBeatId) &&
    isString(value.toChapterId) &&
    isStringOrNull(value.toBeatId) &&
    isStringOrNull(value.timePointId)
  );
}

/**
 * `ChapterStructure`：五个键；`siblings` 不重复；参与的章都在 `siblings` 里、都在这一卷；节拍都挂在参与的章上
 * （后端 `_chapter_structure` 一条一条）。**缺一组、行里多一个键少一个键都不认**——落地那一步要读每一格，少验一格
 * 就是往本地作品里塞 `undefined`。
 */
export function isChapterStructure(value: unknown): value is ChapterStructure {
  if (!hasExactKeys(value, ["volumeId", "siblings", "chapters", "beats", "textRefs"])) return false;
  const { volumeId, siblings, chapters, beats, textRefs } = value;
  if (!isStringOrNull(volumeId)) return false;
  if (!Array.isArray(siblings) || !siblings.every(isString) || new Set(siblings).size !== siblings.length) {
    return false;
  }
  if (!Array.isArray(chapters) || !chapters.every(isChapterRow)) return false;
  if (chapters.some((row) => !siblings.includes(row.id) || row.volumeId !== volumeId)) return false;
  const chapterIds = new Set(chapters.map((row) => row.id));
  if (!Array.isArray(beats) || !beats.every(isBeatRow)) return false;
  if (beats.some((row) => !chapterIds.has(row.chapterId))) return false;
  return Array.isArray(textRefs) && textRefs.every(isTextRefRow);
}

/** `BeatStructure`：三个键；节拍都在这一章（后端 `_beat_structure`）。 */
export function isBeatStructure(value: unknown): value is BeatStructure {
  if (!hasExactKeys(value, ["chapterId", "beats", "textRefs"])) return false;
  const { chapterId, beats, textRefs } = value;
  if (!isString(chapterId)) return false;
  if (!Array.isArray(beats) || !beats.every(isBeatRow)) return false;
  if (beats.some((row) => row.chapterId !== chapterId)) return false;
  return Array.isArray(textRefs) && textRefs.every(isTextRefRow);
}

/** `ChapterPairStructure`：三个键；两章、不重复；节拍都挂在这两章上（后端 `capture_chapter_pair`）。键集合和另外两种都不一样。 */
export function isChapterPairStructure(value: unknown): value is ChapterPairStructure {
  if (!hasExactKeys(value, ["chapters", "beats", "textRefs"])) return false;
  const { chapters, beats, textRefs } = value;
  if (!Array.isArray(chapters) || chapters.length !== 2 || !chapters.every(isChapterRow)) return false;
  const chapterIds = new Set(chapters.map((row) => row.id));
  if (chapterIds.size !== 2) return false;
  if (!Array.isArray(beats) || !beats.every(isBeatRow)) return false;
  if (beats.some((row) => !chapterIds.has(row.chapterId))) return false;
  return Array.isArray(textRefs) && textRefs.every(isTextRefRow);
}

/** 两种结构的键集合不相交，所以按「是不是章那一种」分就够了。 */
export const isChapterShaped = (structure: Structure): structure is ChapterStructure => "siblings" in structure;

// ---------------------------------------------------------------------------
// 比较：后端拿 Python `==` 比（`design.md §6.1.0` 末条）
// ---------------------------------------------------------------------------

/**
 * **逐字相等**，照 Python `==` 的口径：数组有序、逐位置比；对象键集合一样、逐键比（不看键序——Python dict 的
 * `==` 也不看）；标量 `===`。拆章判「原文已变」、撤回判「已经修改」都走它。
 */
export function sameStructure(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((one, index) => sameStructure(one, b[index]))
    );
  }
  if (isRecord(a) || isRecord(b)) {
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameStructure(a[key], b[key]));
  }
  return a === b;
}

// ---------------------------------------------------------------------------
// 本地现在是什么结构
// ---------------------------------------------------------------------------

/**
 * 现算结构要读的那几样。**章的正文是屏幕上那一份**（含没落盘的草稿，同 `WorkText.chapters`）——拆章判的就是
 * 「作者看着的那一刀还是不是那一刀」。`UndoWork` 结构上就满足它。
 */
export type ManuscriptNow = {
  chapters: readonly Pick<Chapter, "id" | "volumeId" | "position" | "title" | "outline" | "timePointId" | "beats">[];
  chapterTexts: Readonly<Record<string, string>>;
  nodes: readonly Pick<PlanNode, "id" | "textRefs">[];
};

/**
 * id 升序，和后端 `ORDER BY id` 同序。SQLite 默认按字节比、这里按 UTF-16 码元比，两者只在 BMP 以外的字符上分叉；
 * id 是 ULID（纯 ASCII），碰不到。
 */
const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byPositionThenId = (a: { id: string; position: number }, b: { id: string; position: number }): number =>
  a.position - b.position || byId(a, b);

/** 一章的 `ChapterRow`：**恰好七个键**（`chapter_row`），没有 `wordCount` / `version` / `beats`。 */
export function chapterRowOf(chapter: ManuscriptNow["chapters"][number], text: string): ChapterRow {
  return {
    id: chapter.id,
    volumeId: chapter.volumeId,
    position: chapter.position,
    title: chapter.title,
    text,
    outline: chapter.outline,
    timePointId: chapter.timePointId,
  };
}

/** 一个节拍的 `BeatRow`：恰好八个键（`beat_row`），范围拆成两个数。 */
export function beatRowOf(beat: Beat, chapterId: string): BeatRow {
  return {
    id: beat.id,
    chapterId,
    position: beat.position,
    title: beat.title,
    rangeStart: beat.range?.start ?? null,
    rangeEnd: beat.range?.end ?? null,
    color: beat.color,
    tailFollowing: beat.tailFollowing,
  };
}

/** 一处引用的 `TextRefRow`：恰好八个键（`text_ref_row`），两端摊平。 */
export function textRefRowOf(ref: TextRef, nodeId: string): TextRefRow {
  return {
    id: ref.id,
    nodeId,
    position: ref.position,
    fromChapterId: ref.from.chapterId,
    fromBeatId: ref.from.beatId,
    toChapterId: ref.to.chapterId,
    toBeatId: ref.to.beatId,
    timePointId: ref.timePointId,
  };
}

/**
 * 本地这几章现在的 `ChapterStructure`。**一步一步照后端 `capture_chapter_structure`**：
 *
 * 1. 全书的章按 `(position, id)` 排；参与的章一个都不许缺（缺 → `null`，后端抛 `NotFoundError`）；
 * 2. 参与的章必须同一卷（不同 → `null`，后端抛 `not_same_group`），按 `position` 排；
 * 3. `beats`：参与的章的全部节拍，先按章在 `chapters` 里的先后、再按 `position`；
 * 4. `textRefs`：任一端落在参与的章上的全部引用，按 `id` 升序；
 * 5. `siblings`：这一卷全部章的 id，按 `(position, id)`。
 *
 * 屏幕上的正文读不到（`chapterTexts` 里没有这一章）也回 `null`：拿不准就不给一份结构去比。
 */
export function chapterStructureNow(now: ManuscriptNow, chapterIds: readonly string[]): ChapterStructure | null {
  const all = [...now.chapters].sort(byPositionThenId);
  const chosen: ManuscriptNow["chapters"][number][] = [];
  for (const id of chapterIds) {
    const found = all.find((chapter) => chapter.id === id);
    if (found === undefined || now.chapterTexts[id] === undefined) return null;
    chosen.push(found);
  }
  if (chosen.length === 0) return null;
  const volumeId = chosen[0].volumeId;
  if (chosen.some((chapter) => chapter.volumeId !== volumeId)) return null;
  chosen.sort((a, b) => a.position - b.position);
  const ids = new Set(chosen.map((chapter) => chapter.id));
  return {
    volumeId,
    siblings: all.filter((chapter) => chapter.volumeId === volumeId).map((chapter) => chapter.id),
    chapters: chosen.map((chapter) => chapterRowOf(chapter, now.chapterTexts[chapter.id])),
    beats: chosen.flatMap((chapter) =>
      [...chapter.beats].sort(byPositionThenId).map((beat) => beatRowOf(beat, chapter.id)),
    ),
    textRefs: now.nodes
      .flatMap((node) =>
        node.textRefs
          .filter((ref) => ids.has(ref.from.chapterId) || ids.has(ref.to.chapterId))
          .map((ref) => textRefRowOf(ref, node.id)),
      )
      .sort(byId),
  };
}

/**
 * 本地这一章现在的 `BeatStructure`（参与的节拍是 `beatIds`）。**照后端 `capture_beat_structure`**：章不在 → `null`；
 * 参与的节拍全书找，缺一个 → `null`，有不在这一章的 → `null`（`not_same_chapter`）；`beats` 是这一章**全部**节拍、
 * 按 `(position, id)`；`textRefs` 是任一端的节拍是参与节拍的引用，按 `id`。
 */
export function beatStructureNow(
  now: ManuscriptNow,
  chapterId: string,
  beatIds: readonly string[],
): BeatStructure | null {
  const chapter = now.chapters.find((one) => one.id === chapterId);
  if (chapter === undefined) return null;
  for (const id of beatIds) {
    const holder = now.chapters.find((one) => one.beats.some((beat) => beat.id === id));
    if (holder === undefined || holder.id !== chapterId) return null;
  }
  const ids = new Set(beatIds);
  return {
    chapterId,
    beats: [...chapter.beats].sort(byPositionThenId).map((beat) => beatRowOf(beat, chapterId)),
    textRefs: now.nodes
      .flatMap((node) =>
        node.textRefs
          .filter(
            (ref) =>
              (ref.from.beatId !== null && ids.has(ref.from.beatId)) ||
              (ref.to.beatId !== null && ids.has(ref.to.beatId)),
          )
          .map((ref) => textRefRowOf(ref, node.id)),
      )
      .sort(byId),
  };
}

// ---------------------------------------------------------------------------
// 落地：把回包里的结构落进本地（`design.md §6.1.5`「前端把结构落进本地 state」）
// ---------------------------------------------------------------------------

/** `BeatRow` 换回领域里的 `Beat`：两个数换回 `range`。 */
export function beatOfRow(row: BeatRow): Beat {
  return {
    id: row.id,
    position: row.position,
    title: row.title,
    range: row.rangeStart === null || row.rangeEnd === null ? null : { start: row.rangeStart, end: row.rangeEnd },
    color: row.color,
    tailFollowing: row.tailFollowing,
  };
}

/** 一组里节拍按 `position` 排（`Chapter.beats` 的数组先后不作数，同 `beatMove`）。 */
const beatsOfChapter = (structure: Pick<ChapterStructure, "beats">, chapterId: string): Beat[] =>
  structure.beats
    .filter((row) => row.chapterId === chapterId)
    .sort((a, b) => a.position - b.position)
    .map(beatOfRow);

/** 前一份有、后一份没有的章（`prior` 为 `null` 时一个都没有）。 */
export function chaptersDropped(prior: Structure | null, next: Structure): Set<string> {
  if (prior === null || !isChapterShaped(prior) || !isChapterShaped(next)) return new Set();
  const kept = new Set(next.chapters.map((row) => row.id));
  return new Set(prior.chapters.map((row) => row.id).filter((id) => !kept.has(id)));
}

/**
 * 章表落地：**章按 id 覆盖**；`prior` 有、`next` 没有的章删掉（采纳时比 `before`，撤回时比 `application.after`）；
 * 这一卷的顺序照 `next.siblings`，**数组先后跟着排**（全书先后与侧栏按 `work.chapters` 的数组先后画，同
 * `relocateChapterIn`）。
 *
 * - **字数前端自己按正文数**（`manuscriptCharacterCount`，同 `chapterWords`）；
 * - **`version` 后端不回传，照旧**（`design.md §6.1.5`）：已有的章留本地那个号；本地原来没有的章（拆出来的新章）
 *   记 0——后端 `split_chapter` 建它时写的就是 0（`§6.1.3`「n 的 version = 0」），`addChapter` 建新章同样记 0；
 * - `beats` 跟着这一章在 `next` 里的那一组（本地真正读节拍的是 `beatsByChapter`，这里只是不留一份旧的）。
 *
 * 本地状态与写入链的已存值用**同一个函数**落（同 `relocateChapterIn` 那条规矩），各算一遍迟早差一格。
 */
export function landChapters(chapters: readonly Chapter[], prior: Structure | null, next: ChapterStructure): Chapter[] {
  const dropped = chaptersDropped(prior, next);
  const rows = new Map(next.chapters.map((row) => [row.id, row] as const));
  const fresh = next.chapters.filter((row) => !chapters.some((chapter) => chapter.id === row.id));
  const freshIds = new Set(fresh.map((row) => row.id));
  // 先不算新来的那几章：已有的这几章照 `siblings` 去掉新章之后的先后编号，新章再用 `insertChapterAt` 插进去顺延。
  const rank = new Map(
    next.siblings.filter((id) => !freshIds.has(id)).map((id, position) => [id, position] as const),
  );
  const numbered = chapters
    .filter((chapter) => !dropped.has(chapter.id))
    .map((chapter): Chapter => {
      const row = rows.get(chapter.id);
      const landed: Chapter =
        row === undefined
          ? chapter
          : {
              ...chapter,
              volumeId: row.volumeId,
              title: row.title,
              text: row.text,
              outline: row.outline,
              timePointId: row.timePointId,
              wordCount: manuscriptCharacterCount(row.text, 0, row.text.length),
              beats: beatsOfChapter(next, row.id),
            };
      const position = landed.volumeId === next.volumeId ? rank.get(chapter.id) : undefined;
      return position === undefined || position === landed.position ? landed : { ...landed, position };
    });
  // 这一卷在数组里占的那几格不动，格子里的章按新号排好。
  const slots = numbered.flatMap((chapter, index) =>
    chapter.volumeId === next.volumeId && rank.has(chapter.id) ? [index] : [],
  );
  const group = slots.map((index) => numbered[index]).sort((a, b) => a.position - b.position);
  slots.forEach((slot, order) => {
    numbered[slot] = group[order];
  });
  let placed = numbered;
  for (const row of [...fresh].sort((a, b) => next.siblings.indexOf(a.id) - next.siblings.indexOf(b.id))) {
    placed = insertChapterAt(
      placed,
      {
        ...row,
        wordCount: manuscriptCharacterCount(row.text, 0, row.text.length),
        version: 0,
        // 状态不在行上（CHAPTERSTATE）：按原 id 插回来的那一章照它最后一次见到的（后端那一边自己回来），拆出来的新章是草稿。
        status: rememberedStatus(row.id),
        beats: beatsOfChapter(next, row.id),
      },
      next.siblings.indexOf(row.id),
    );
  }
  return placed;
}

/**
 * 节拍落地：**按章整组覆盖**。章那一种：`next` 里每一章的那一组换成它在 `next.beats` 里的那一组，删掉的章那一组
 * 摘掉；节拍那一种：`next.chapterId` 那一组整组换成 `next.beats`（`prior` 有、`next` 没有的节拍跟着整组覆盖没了）。
 */
export function landBeatGroups(
  groups: Readonly<Record<string, Beat[]>>,
  prior: Structure | null,
  next: Structure,
): Record<string, Beat[]> {
  const landed: Record<string, Beat[]> = { ...groups };
  if (isChapterShaped(next)) {
    for (const id of chaptersDropped(prior, next)) delete landed[id];
    for (const row of next.chapters) landed[row.id] = beatsOfChapter(next, row.id);
    return landed;
  }
  landed[next.chapterId] = [...next.beats].sort((a, b) => a.position - b.position).map(beatOfRow);
  return landed;
}

/**
 * 「拆分内容并入下一章」那一份的章表落地（`ChapterPairStructure`）：两章按 id 覆盖正文、名字、章纲、钉的时间点，节拍跟着它那一组；不增删章、不挪章
 * （位置照回包写，回包里就是原来那个）。字数、`version` 的口径同 `landChapters`。本地状态和写入链已存值用这同一个函数落。
 */
export function landPairChapters(chapters: readonly Chapter[], next: ChapterPairStructure): Chapter[] {
  const rows = new Map(next.chapters.map((row) => [row.id, row] as const));
  return chapters.map((chapter) => {
    const row = rows.get(chapter.id);
    if (row === undefined) return chapter;
    return {
      ...chapter,
      volumeId: row.volumeId,
      position: row.position,
      title: row.title,
      text: row.text,
      outline: row.outline,
      timePointId: row.timePointId,
      wordCount: manuscriptCharacterCount(row.text, 0, row.text.length),
      beats: beatsOfChapter(next, row.id),
    };
  });
}

/** 「拆分内容并入下一章」那一份的节拍落地：两章各自那一组整组换成回包里的（挪过去的那几拍从这一章那一组没了、进了下一章那一组）。 */
export function landPairBeatGroups(groups: Readonly<Record<string, Beat[]>>, next: ChapterPairStructure): Record<string, Beat[]> {
  const landed: Record<string, Beat[]> = { ...groups };
  for (const row of next.chapters) landed[row.id] = beatsOfChapter(next, row.id);
  return landed;
}

/**
 * 引用落地：**按 id 覆盖到 `nodeId` 那个计划节点下**，号照回包、不重编；那一组按号排（同 `applyRestored` 里引用那一段）。三种结构（含「并入下一章」那一份）都走它。
 */
export function landTextRefs(nodes: readonly PlanNode[], next: Pick<Structure, "textRefs"> | ChapterPairStructure): PlanNode[] {
  const rows = new Map(next.textRefs.map((row) => [row.id, row] as const));
  if (rows.size === 0) return [...nodes];
  return nodes.map((node) => {
    const mine = next.textRefs.filter((row) => row.nodeId === node.id);
    const touched = node.textRefs.some((ref) => rows.has(ref.id)) || mine.length > 0;
    if (!touched) return node;
    const kept = node.textRefs.filter((ref) => !rows.has(ref.id));
    const landed: TextRef[] = mine.map((row) => ({
      id: row.id,
      position: row.position,
      from: { chapterId: row.fromChapterId, beatId: row.fromBeatId },
      to: { chapterId: row.toChapterId, beatId: row.toBeatId },
      timePointId: row.timePointId,
    }));
    return { ...node, textRefs: [...kept, ...landed].sort((a, b) => a.position - b.position) };
  });
}
