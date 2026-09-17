import { describe, expect, it } from "vitest";
import {
  beatStructureNow,
  chapterStructureNow,
  isBeatRow,
  isBeatStructure,
  isChapterRow,
  isChapterStructure,
  isTextRefRow,
  sameStructure,
  type ManuscriptNow,
} from "./manuscriptStructure";
import { manuscriptOf, SA_TEXT, SB_TEXT, splitBook } from "./structureSplit.testkit";

const book = splitBook();
/** `n1` 上那三处引用的号接在夹具原有的后面，号从书上读，不在这里再数一遍。 */
const refPosition = (id: string): number => {
  const found = book.nodes.flatMap((node) => node.textRefs).find((ref) => ref.id === id);
  if (found === undefined) throw new Error(`fixture broken: 没有 ${id}`);
  return found.position;
};

/**
 * `sA`「雨夜」的 `ChapterStructure`，**照后端 `capture_chapter_structure`（`backend/manuscript_structure.py:107`）手写**：
 *
 * - `siblings`：卷 `vs` 全部章按 `(position, id)`；
 * - `chapters`：参与的章的 `chapter_row`（`:22`），恰好七个键——没有 `wordCount` / `version` / `beats`；
 * - `beats`：参与的章的全部节拍，`beat_row`（`:45`）八个键，按章序再按 `position`；
 * - `textRefs`：任一端落在参与的章上的引用，`text_ref_row`（`:70`）八个键，`ORDER BY id`——`rs1` 在 `rs2` 前面，
 *   尽管书里 `rs2` 排在前面；`rs3` 两端都在 `sB`，不在里面。
 */
const SA_BASE = {
  volumeId: "vs",
  siblings: ["sA", "sB", "sC"],
  chapters: [
    { id: "sA", volumeId: "vs", position: 0, title: "雨夜", text: SA_TEXT, outline: "", timePointId: "t3" },
  ],
  beats: [
    { id: "bA1", chapterId: "sA", position: 0, title: "雨", rangeStart: 0, rangeEnd: 3, color: "#64748b", tailFollowing: false },
    { id: "bA2", chapterId: "sA", position: 1, title: "信", rangeStart: 5, rangeEnd: 9, color: "#b45309", tailFollowing: false },
    { id: "bA3", chapterId: "sA", position: 2, title: "火", rangeStart: 11, rangeEnd: 14, color: "#be123c", tailFollowing: true },
  ],
  textRefs: [
    { id: "rs1", nodeId: "n1", position: refPosition("rs1"), fromChapterId: "sB", fromBeatId: null, toChapterId: "sA", toBeatId: "bA3", timePointId: "t4" },
    { id: "rs2", nodeId: "n1", position: refPosition("rs2"), fromChapterId: "sA", fromBeatId: "bA1", toChapterId: "sA", toBeatId: "bA3", timePointId: null },
  ],
};

/** `sB` 里 `bB1` 的 `BeatStructure`，照后端 `capture_beat_structure`（`:125`）手写：这一章全部节拍；任一端是 `bB1` 的引用。 */
const SB_BEAT_BASE = {
  chapterId: "sB",
  beats: [
    { id: "bB1", chapterId: "sB", position: 0, title: "两段一起", rangeStart: 0, rangeEnd: 8, color: "#0f766e", tailFollowing: true },
  ],
  textRefs: [
    { id: "rs3", nodeId: "n1", position: refPosition("rs3"), fromChapterId: "sB", fromBeatId: "bB1", toChapterId: "sB", toBeatId: "bB1", timePointId: null },
  ],
};

describe("稿子那一族 · 本地现算的结构（manuscriptStructure）", () => {
  it("拆章 · 本地现算的结构和提议里的 base 逐字相等", () => {
    // 5174 上：AI 提议「把雨夜从『火起』处拆开」，作者一个字没动，卡上是「这一条可以照原样应用」、有「应用」。
    // 数组先后故意打乱：章表倒着放、节拍倒着放——后端按号排，前端也得按号排，不能照数组先后。
    const base = manuscriptOf(book);
    const shuffled: ManuscriptNow = {
      ...base,
      chapters: [...base.chapters].reverse().map((one) => ({ ...one, beats: [...one.beats].reverse() })),
    };
    expect(chapterStructureNow(shuffled, ["sA"])).toEqual(SA_BASE);
    expect(sameStructure(chapterStructureNow(shuffled, ["sA"]), SA_BASE)).toBe(true);
    // 手写的这一份本身就过后端那一道验型（`_chapter_structure`）：它就是提议里会存的那种形状。
    expect(isChapterStructure(SA_BASE)).toBe(true);
    // 正文用的是屏幕上那一份（含草稿）：作者多打一个字，现算出来就不一样。
    expect(
      sameStructure(chapterStructureNow({ ...base, chapterTexts: { ...base.chapterTexts, sA: `${SA_TEXT}！` } }, ["sA"]), SA_BASE),
    ).toBe(false);
  });

  it("拆章 · 逐字比：多一个键、少一个键、顺序不同，都不等", () => {
    const now = chapterStructureNow(manuscriptOf(book), ["sA"]);
    const [row] = SA_BASE.chapters;
    // 多一个键：前端要是顺手给章那一行带上 `wordCount`（章在前端本来就有这一格），就和后端那份对不上。
    expect(sameStructure(now, { ...SA_BASE, chapters: [{ ...row, wordCount: 9 }] })).toBe(false);
    // 少一个键：少了 `outline`。
    const { outline: _outline, ...withoutOutline } = row;
    expect(sameStructure(now, { ...SA_BASE, chapters: [withoutOutline] })).toBe(false);
    // 顺序不同：节拍倒过来、引用倒过来，各不等（数组是有序的，不做集合比较）。
    expect(sameStructure(now, { ...SA_BASE, beats: [...SA_BASE.beats].reverse() })).toBe(false);
    expect(sameStructure(now, { ...SA_BASE, textRefs: [...SA_BASE.textRefs].reverse() })).toBe(false);
    // 键序不同不算不等：Python dict 的 `==` 不看键序。
    const reordered = Object.fromEntries(Object.entries(SA_BASE).reverse());
    expect(sameStructure(now, reordered)).toBe(true);
  });

  it("拆章 · 参与的章不在、不在同一卷、屏幕上的正文读不到 → 现算不出来（null）", () => {
    const base = manuscriptOf(book);
    expect(chapterStructureNow(base, ["nope"])).toBeNull();
    expect(chapterStructureNow(base, ["sA", "c1"])).toBeNull();
    const { sA: _dropped, ...texts } = base.chapterTexts;
    expect(chapterStructureNow({ ...base, chapterTexts: texts }, ["sA"])).toBeNull();
  });

  it("拆节拍 · 本地现算的结构和提议里的 base 逐字相等", () => {
    expect(beatStructureNow(manuscriptOf(book), "sB", ["bB1"])).toEqual(SB_BEAT_BASE);
    expect(isBeatStructure(SB_BEAT_BASE)).toBe(true);
    // 节拍不在这一章、不在全书、章不在：现算不出来。
    expect(beatStructureNow(manuscriptOf(book), "sA", ["bB1"])).toBeNull();
    expect(beatStructureNow(manuscriptOf(book), "sB", ["nope"])).toBeNull();
    expect(beatStructureNow(manuscriptOf(book), "nope", ["bB1"])).toBeNull();
    // 正文不在 `BeatStructure` 里，拆节拍的 base 不随正文变——正文变没变由后端拆分那一刀的规则管（落在段首）。
    const base = manuscriptOf(book);
    expect(beatStructureNow({ ...base, chapterTexts: { ...base.chapterTexts, sB: `${SB_TEXT}！` } }, "sB", ["bB1"])).toEqual(
      SB_BEAT_BASE,
    );
  });

  it("回包验型：章 / 节拍 / 引用三种行，多一个键、少一个键都不认", () => {
    // 5174 上：后端哪天回包多带一格或少带一格，拆章那一下挂横条说保存失败，侧栏上的章不会缺胳膊少腿地落下来。
    const [chapter] = SA_BASE.chapters;
    const [beat] = SA_BASE.beats;
    const [ref] = SA_BASE.textRefs;
    const cases: [string, (value: unknown) => boolean, Record<string, unknown>][] = [
      ["章", isChapterRow, chapter],
      ["节拍", isBeatRow, beat],
      ["引用", isTextRefRow, ref],
    ];
    for (const [name, guard, row] of cases) {
      expect([name, guard(row)]).toEqual([name, true]);
      expect([name, "多一个键", guard({ ...row, extra: 1 })]).toEqual([name, "多一个键", false]);
      const [first] = Object.keys(row);
      const { [first]: _dropped, ...fewer } = row;
      expect([name, "少一个键", guard(fewer)]).toEqual([name, "少一个键", false]);
    }
    // 范围只有一头、`position` 不是整数：同后端那两道。
    expect(isBeatRow({ ...beat, rangeEnd: null })).toBe(false);
    expect(isChapterRow({ ...chapter, position: 0.5 })).toBe(false);
    // 结构缺一组。
    for (const group of ["volumeId", "siblings", "chapters", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = SA_BASE as Record<string, unknown>;
      expect([group, isChapterStructure(rest)]).toEqual([group, false]);
    }
    for (const group of ["chapterId", "beats", "textRefs"]) {
      const { [group]: _dropped, ...rest } = SB_BEAT_BASE as Record<string, unknown>;
      expect([group, isBeatStructure(rest)]).toEqual([group, false]);
    }
  });
});
