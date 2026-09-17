import { work } from "./fixture";
import {
  chapterStructureNow,
  type BeatStructure,
  type ChapterStructure,
  type ManuscriptNow,
} from "./manuscriptStructure";
import type { Chapter, Work } from "./types";

/**
 * 拆章 / 拆节拍那几份测试共用的夹具（提议卡 S7）。**只给测试用**——文件名不是 `*.test.ts`，vitest 不把它当一份测试跑；
 * 产品代码一处都不 import 它。
 *
 * 回包里的 `after` 由下面两个规划函数造：**照后端 `backend/manuscript_structure.py` 的 `plan_chapter_split` /
 * `plan_beat_split` 一行一行手抄**，不调前端任何一个落地函数——拿被测的那一份去造「后端回来的东西」，落地错了
 * 测试也跟着错，红不出来。
 */

/** 卷「拆章卷」`vs` 里第一章「雨夜」的正文，三段。UTF-16 偏移：「雨夜。」[0,3)、「信到了。」[5,9)、「火起。」[11,14)。 */
export const SA_TEXT = "雨夜。\n\n信到了。\n\n火起。";
/** 第二章「两段」的正文。「一段。」[0,3)、「二段。」[5,8)。 */
export const SB_TEXT = "一段。\n\n二段。";

const chapter = (one: Omit<Chapter, "wordCount" | "version" | "outline"> & { outline?: string }): Chapter => ({
  outline: "",
  wordCount: 0,
  version: 3,
  ...one,
});

/**
 * 夹具那本书，外加一卷 `vs`「拆章卷」三章：
 *
 * - `sA`「雨夜」：三个节拍 `bA1`（第一段）、`bA2`（第二段）、`bA3`（第三段），钉着 `t3`；
 * - `sB`「两段」：一个节拍 `bB1` 盖住两段；
 * - `sC`「空章」：没有正文、没有节拍。
 *
 * 计划节点 `n1` 上添三处引用（号接在它原有的后面）：`rs2` 从 `sA/bA1` 到 `sA/bA3`，`rs1` 从 `sB` 整章到 `sA/bA3`，
 * `rs3` 从 `sB/bB1` 到 `sB/bB1`。数组里 `rs2` 排在 `rs1` 前面，好问「按 id 升序」。
 */
export function splitBook(): Work {
  const n1 = work.nodes.find((node) => node.id === "n1");
  if (n1 === undefined) throw new Error("fixture broken: 没有 n1");
  const next = n1.textRefs.reduce((max, ref) => Math.max(max, ref.position), -1) + 1;
  return {
    ...work,
    volumes: [...work.volumes, { id: "vs", position: work.volumes.length, title: "拆章卷", outline: "" }],
    chapters: [
      ...work.chapters,
      chapter({
        id: "sA",
        volumeId: "vs",
        position: 0,
        title: "雨夜",
        timePointId: "t3",
        text: SA_TEXT,
        beats: [
          { id: "bA1", position: 0, title: "雨", range: { start: 0, end: 3 }, color: "#64748b", tailFollowing: false },
          { id: "bA2", position: 1, title: "信", range: { start: 5, end: 9 }, color: "#b45309", tailFollowing: false },
          { id: "bA3", position: 2, title: "火", range: { start: 11, end: 14 }, color: "#be123c", tailFollowing: true },
        ],
      }),
      chapter({
        id: "sB",
        volumeId: "vs",
        position: 1,
        title: "两段",
        timePointId: null,
        text: SB_TEXT,
        beats: [
          { id: "bB1", position: 0, title: "两段一起", range: { start: 0, end: 8 }, color: "#0f766e", tailFollowing: true },
        ],
      }),
      chapter({ id: "sC", volumeId: "vs", position: 2, title: "空章", timePointId: null, text: "", beats: [] }),
    ],
    nodes: work.nodes.map((node) =>
      node.id !== "n1"
        ? node
        : {
            ...node,
            textRefs: [
              ...node.textRefs,
              { id: "rs2", position: next, from: { chapterId: "sA", beatId: "bA1" }, to: { chapterId: "sA", beatId: "bA3" }, timePointId: null },
              { id: "rs1", position: next + 1, from: { chapterId: "sB", beatId: null }, to: { chapterId: "sA", beatId: "bA3" }, timePointId: "t4" },
              { id: "rs3", position: next + 2, from: { chapterId: "sB", beatId: "bB1" }, to: { chapterId: "sB", beatId: "bB1" }, timePointId: null },
            ],
          },
    ),
  };
}

/** 一本书现算结构要的那一份：正文取章上的（测试里没有草稿）。 */
export function manuscriptOf(book: Work): ManuscriptNow {
  return {
    chapters: book.chapters,
    chapterTexts: Object.fromEntries(book.chapters.map((one) => [one.id, one.text])),
    nodes: book.nodes,
  };
}

/** 这本书上某一章现在的结构；现算不出来就抛（夹具坏了）。 */
export function chapterStructureOf(book: Work, chapterId: string): ChapterStructure {
  const structure = chapterStructureNow(manuscriptOf(book), [chapterId]);
  if (structure === null) throw new Error(`fixture broken: 现算不出 ${chapterId} 的结构`);
  return structure;
}

const deep = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * 照后端 `plan_chapter_split` 手抄：原章留 `text[:offset]`，新章紧跟在后面、得 `text[offset:]`、章纲空、钉同原章；起点
 * `>= offset` 的节拍挪进新章、范围各减 `offset`，两章各自从 0 重编；引用逐端看，那一端的节拍挪走了，那一端的章就改成
 * 新章。`beats` 排成「留下的 + 挪走的」，`chapters` 是 `[原章, 新章]`。
 */
export function plannedChapterSplit(
  before: ChapterStructure,
  offset: number,
  newChapterId: string,
  newTitle: string,
): ChapterStructure {
  const after = deep(before);
  const current = after.chapters[0];
  const left = current.text.slice(0, offset);
  const right = current.text.slice(offset);
  current.text = left;
  const at = after.siblings.indexOf(current.id);
  after.siblings.splice(at + 1, 0, newChapterId);
  current.position = at;
  const created = { ...current, id: newChapterId, position: at + 1, title: newTitle, text: right, outline: "" };
  after.chapters = [current, created];
  const moved = after.beats.filter((beat) => beat.rangeStart !== null && beat.rangeStart >= offset);
  const staying = after.beats.filter((beat) => !moved.includes(beat));
  staying.forEach((beat, position) => {
    beat.position = position;
  });
  moved.forEach((beat, position) => {
    beat.chapterId = newChapterId;
    beat.rangeStart = (beat.rangeStart as number) - offset;
    beat.rangeEnd = (beat.rangeEnd as number) - offset;
    beat.position = position;
  });
  after.beats = [...staying, ...moved];
  const movedIds = new Set(moved.map((beat) => beat.id));
  for (const ref of after.textRefs) {
    if (ref.fromBeatId !== null && movedIds.has(ref.fromBeatId)) ref.fromChapterId = newChapterId;
    if (ref.toBeatId !== null && movedIds.has(ref.toBeatId)) ref.toChapterId = newChapterId;
  }
  return after;
}

/**
 * 照后端 `plan_beat_split` 手抄：新节拍抄原节拍、起点改成 `offset`、紧跟在后面；原节拍的终点改成 `offset`、不再跟着
 * 正文长；整章重编；`toBeatId` 是原节拍的引用改指新节拍（`fromBeatId` 不动）。
 */
export function plannedBeatSplit(
  before: BeatStructure,
  beatId: string,
  offset: number,
  newBeatId: string,
  newTitle: string,
): BeatStructure {
  const after = deep(before);
  const at = after.beats.findIndex((beat) => beat.id === beatId);
  const beat = after.beats[at];
  const created = { ...beat, id: newBeatId, title: newTitle, rangeStart: offset };
  beat.rangeEnd = offset;
  beat.tailFollowing = false;
  after.beats.splice(at + 1, 0, created);
  after.beats.forEach((one, position) => {
    one.position = position;
  });
  for (const ref of after.textRefs) {
    if (ref.toBeatId === beatId) ref.toBeatId = newBeatId;
  }
  return after;
}
