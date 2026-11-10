import { describe, expect, it } from "vitest";
import { beatEdges, lastInGroupWhy, mergeTarget, snapToParagraphStart, splitPointAt } from "./chapterSplit";
import type { Beat, Chapter, ManuscriptSelection } from "./types";

/*
 * 作者自己拆章、合章（EXP-BATCH10 单 29）不碰 React 的那几件：光标停在哪儿能不能拆、拆在哪儿；一章在同一卷里的下一章。后端的规矩（`manuscript_structure.py`）：
 * 拆点 `0 < offset < 正文长`、不劈代理对、不落在节拍范围严格的里面；合只合同一卷里挨着的。
 */

const caret = (at: number): ManuscriptSelection => ({ from: at, to: at, text: "", paragraphIndex: 0 });
const beat = (id: string, position: number, title: string, range: { start: number; end: number } | null): Beat =>
  ({ id, position, title, range, color: "", follows: false }) as unknown as Beat;

// 三段三拍：「甲甲甲」[0,3)、「乙乙乙」[4,7)、「丙丙丙」[8,11)，段与段之间一个换行。
const TEXT = "甲甲甲\n乙乙乙\n丙丙丙";
const BEATS = [beat("b1", 0, "一", { start: 0, end: 3 }), beat("b2", 1, "二", { start: 4, end: 7 }), beat("b3", 2, "三", { start: 8, end: 11 })];

describe("splitPointAt：光标停在这儿能不能拆、拆在哪儿", () => {
  it("第二、三拍之间（第三段段首）：拆在那儿，前两拍留下、第三拍跟去新章；前后各几个字", () => {
    const point = splitPointAt(TEXT, caret(8), BEATS);
    expect(point).toMatchObject({ ok: true, offset: 8, staying: ["一", "二"], moving: ["三"], before: "甲甲甲 乙乙乙", after: "丙丙丙", beforeCount: 6, afterCount: 3 });
  });

  it("光标停在第二段段尾：挪到第三段段首再拆（新章开头不留空行，合回去一个字都不差）", () => {
    expect(snapToParagraphStart(TEXT, 7)).toBe(8);
    expect(splitPointAt(TEXT, caret(7), BEATS)).toMatchObject({ ok: true, offset: 8 });
    // 段与段之间隔着空行（`\n\n`、带空格的空行）：一样挪到下一段段首。
    expect(snapToParagraphStart("甲\n\n  \n乙", 1)).toBe(6);
    expect(snapToParagraphStart("甲\n\n  \n乙", 3)).toBe(6);
  });

  it("光标在第二拍中间：拆不了，说是哪个节拍挡着、怎么办；交出那一拍（界面给「挪到开头 / 结尾」）", () => {
    const point = splitPointAt(TEXT, caret(5), BEATS);
    expect(point).toEqual({
      ok: false,
      why: "光标在节拍「二」中间：一个节拍不能拆到两章里。把光标挪到这个节拍的开头或结尾再拆。",
      beat: { id: "b2", title: "二", start: 4, end: 7 },
    });
  });

  it("「挪到节拍开头 / 结尾」：开头是节拍起点、结尾是节拍终点（拆时挪到下一段段首）；挪过去也拆不了的那一头不给", () => {
    expect(beatEdges(TEXT, { id: "b2", title: "二", start: 4, end: 7 }, BEATS)).toEqual({ start: 4, end: 7 });
    // 第一拍从章首起：开头那一头拆不了。
    expect(beatEdges(TEXT, { id: "b1", title: "一", start: 0, end: 3 }, BEATS)).toEqual({ start: null, end: 3 });
    // 最后一拍到章尾止：结尾那一头拆不了。
    expect(beatEdges(TEXT, { id: "b3", title: "三", start: 8, end: 11 }, BEATS)).toEqual({ start: 8, end: null });
  });

  it("章首、章尾拆不了（前面 / 后面只有空白也算）", () => {
    expect(splitPointAt(TEXT, caret(0), BEATS)).toMatchObject({ ok: false, why: expect.stringContaining("这一章的开头") });
    expect(splitPointAt(TEXT, caret(11), BEATS)).toMatchObject({ ok: false, why: expect.stringContaining("这一章的末尾") });
    expect(splitPointAt("\n\n正文", caret(2), [])).toMatchObject({ ok: false, why: expect.stringContaining("这一章的开头") });
    expect(splitPointAt("正文\n\n", caret(2), [])).toMatchObject({ ok: false, why: expect.stringContaining("这一章的末尾") });
  });

  it("没有光标、选着一段：说要一个光标", () => {
    expect(splitPointAt(TEXT, null, BEATS)).toMatchObject({ ok: false, why: expect.stringContaining("先在正文里点一下"), beat: null });
    expect(splitPointAt(TEXT, { from: 4, to: 6, text: "乙乙", paragraphIndex: 1 }, BEATS)).toMatchObject({ ok: false, why: expect.stringContaining("正选着一段字") });
  });

  it("没定范围的节拍留在这一章（同后端）；节拍正好起在拆点上的跟过去", () => {
    const beats = [beat("b1", 0, "一", { start: 0, end: 3 }), beat("bx", 1, "没写的", null), beat("b3", 2, "三", { start: 4, end: 7 })];
    expect(splitPointAt("甲甲甲\n丙丙丙", caret(4), beats)).toMatchObject({ ok: true, staying: ["一", "没写的"], moving: ["三"] });
  });

  it("UTF-16 口径（同编辑器光标、同后端）：emoji、生僻字（扩展 B）各占两格，拆点照 JS 字符串下标走", () => {
    const text = "前😀后𠀀尾\n第二段";
    // 「前😀后」后面：前 1 + 😀 2 + 后 1 = 4（按字数是 3）。
    expect(splitPointAt(text, caret(4), [])).toMatchObject({ ok: true, offset: 4, before: "前😀后", after: "𠀀尾 第二段" });
    // 第一段段尾（「尾」后面）挪到第二段段首：1+2+1+2+1+1 = 8。
    expect(splitPointAt(text, caret(7), [])).toMatchObject({ ok: true, offset: 8, beforeCount: 5, afterCount: 3 });
    // 光标落在代理对中间（不会发生，防一手）：往后挪一格，不把一个字劈开（后端回 offset_splits_surrogate）。
    expect(splitPointAt(text, caret(2), [])).toMatchObject({ ok: true, offset: 3 });
  });
});

describe("mergeTarget：同一卷里的下一章", () => {
  const chapter = (id: string, volumeId: string | null, position: number) => ({ id, volumeId, position, title: id }) as unknown as Chapter;
  const chapters = [chapter("a2", "v1", 1), chapter("a1", "v1", 0), chapter("a3", "v1", 2), chapter("b1", "v2", 0), chapter("u1", null, 0), chapter("u2", null, 1)];

  it("按卷里的先后找下一章（不看数组里的顺序）", () => {
    expect(mergeTarget(chapters, "a1")).toMatchObject({ ok: true, next: { id: "a2" } });
    expect(mergeTarget(chapters, "a2")).toMatchObject({ ok: true, next: { id: "a3" } });
    expect(mergeTarget(chapters, "u1")).toMatchObject({ ok: true, next: { id: "u2" } });
  });

  it("卷里最后一章：合不了、不跨卷，说为什么（章树那一行灰着那一颗也是这一句）", () => {
    expect(mergeTarget(chapters, "a3")).toEqual({ ok: false, why: lastInGroupWhy(false) });
    expect(lastInGroupWhy(false)).toBe("这是这一卷的最后一章，后面没有下一章可合（不跨卷合并）。");
    expect(mergeTarget(chapters, "u2")).toEqual({ ok: false, why: lastInGroupWhy(true) });
    expect(mergeTarget(chapters, "gone")).toEqual({ ok: false, why: "这一章已经不在了。" });
  });
});
