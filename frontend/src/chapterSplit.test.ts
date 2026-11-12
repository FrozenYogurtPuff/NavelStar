import { describe, expect, it } from "vitest";
import {
  charactersAfter,
  crossingBeat,
  crossingSentence,
  defaultSplitTitle,
  mergeTargets,
  nextInBook,
  splitCandidates,
} from "./chapterSplit";
import type { Beat, Chapter } from "./types";

/*
 * 作者自己拆章、合章（EXP-BATCH10 单 29；作者 11-12 重做）不碰 React 的那几件：哪几处能拆（只在两段之间）、拆点跨不跨节拍、并入下一章的下一章（全书顺序）、
 * 与上一章 / 下一章合并各合谁（同一卷里挨着的）。~~光标停在哪儿能不能拆、不落在节拍范围严格的里面~~：作者 11-12 取消。
 */

const beat = (id: string, position: number, title: string, range: { start: number; end: number } | null): Beat =>
  ({ id, position, title, range, color: "", follows: false }) as unknown as Beat;

// 三段三拍：「甲甲甲」[0,3)、「乙乙乙」[4,7)、「丙丙丙」[8,11)，段与段之间一个换行。
const TEXT = "甲甲甲\n乙乙乙\n丙丙丙";
const BEATS = [beat("b1", 0, "一", { start: 0, end: 3 }), beat("b2", 1, "二", { start: 4, end: 7 }), beat("b3", 2, "三", { start: 8, end: 11 })];

// ~~splitPointAt（光标停在这儿能不能拆、拆在哪儿）、mergeTarget（同一卷里的下一章）那两组~~：作者 11-12 重做拆合，函数删了，这两组跟着删。

describe("拆章 / 合章重做（作者 11-12，单子 order-split-merge-redesign）", () => {
  const chapter = (id: string, volumeId: string | null, position: number, title = id): Chapter =>
    ({ id, volumeId, position, title, text: "", beats: [] }) as unknown as Chapter;

  it("splitCandidates：只在两段之间（第二段起每段段首），空行跳过、拆点落在空行后面那一段的段首；只有一段 / 空正文没有", () => {
    expect(splitCandidates(TEXT)).toEqual([4, 8]);
    expect(splitCandidates("甲\n\n  \n乙\n丙")).toEqual([6, 8]);
    expect(splitCandidates("只有一段")).toEqual([]);
    expect(splitCandidates("")).toEqual([]);
    // 末尾只剩空行：那一处后面没有字，不算。
    expect(splitCandidates("甲\n乙\n\n")).toEqual([2]);
  });

  it("crossingBeat：拆点在节拍严格的里面才算跨；正好在开头 / 结尾不算；没定范围的节拍不算", () => {
    const wide = [beat("w", 0, "大段", { start: 0, end: 11 }), beat("n", 1, "没范围", null)];
    expect(crossingBeat(wide, 4)?.id).toBe("w");
    expect(crossingBeat(BEATS, 4)).toBeNull();
    expect(crossingBeat(BEATS, 8)).toBeNull();
    expect(crossingSentence(wide[0])).toBe("拆分处在节拍「大段」中间：这个节拍会拆成两段，后半段叫「大段（续）」。");
    expect(crossingSentence(beat("u", 0, "  ", { start: 0, end: 9 }))).toBe(
      "拆分处在节拍「（未命名节拍）」中间：这个节拍会拆成两段，后半段叫「（未命名节拍）（续）」。",
    );
  });

  it("新章默认名「原章名（下）」；后面要拆走多少字（空白不算）", () => {
    expect(defaultSplitTitle("青绫纸")).toBe("青绫纸（下）");
    expect(defaultSplitTitle(" 青绫纸 ")).toBe("青绫纸（下）");
    expect(defaultSplitTitle("")).toBe("未命名章节（下）");
    expect(charactersAfter(TEXT, 4)).toBe(6);
  });

  it("nextInBook：按全书顺序（跨卷）；全书最后一章说为什么", () => {
    const order = [chapter("a", "v1", 0), chapter("b", "v1", 1), chapter("c", "v2", 0)];
    expect(nextInBook(order, "b")).toEqual({ ok: true, next: order[2] });
    // 同后端 409 `no_next_chapter` 那一句。
    expect(nextInBook(order, "c")).toEqual({ ok: false, why: "已是全书最后一章，没有下一章。" });
    expect(nextInBook(order, "x")).toEqual({ ok: false, why: "这一章已经不在了。" });
  });

  it("mergeTargets：全书顺序里挨着的上一章 / 下一章；在另一卷的灰着（只能同一卷里合，CONTROL 11-12）；全书第一章 / 最后一章没有那一边", () => {
    // 全书顺序：卷一 a、b，卷二 c，未分卷 u。
    const order = [chapter("a", "v1", 0), chapter("b", "v1", 1), chapter("c", "v2", 0), chapter("u", null, 0)];
    expect(mergeTargets(order, "a")).toEqual({ previous: { ok: false, why: "已是全书第一章，没有上一章。" }, next: { ok: true, other: order[1] } });
    expect(mergeTargets(order, "b")).toEqual({ previous: { ok: true, other: order[0] }, next: { ok: false, why: "下一章在另一卷，不能合并。" } });
    expect(mergeTargets(order, "c")).toEqual({
      previous: { ok: false, why: "上一章在另一卷，不能合并。" },
      next: { ok: false, why: "下一章不在同一卷，不能合并。" },
    });
    expect(mergeTargets(order, "u")).toEqual({
      previous: { ok: false, why: "上一章不在同一卷，不能合并。" },
      next: { ok: false, why: "已是全书最后一章，没有下一章。" },
    });
  });
});
