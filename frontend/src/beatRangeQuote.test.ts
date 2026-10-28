import { describe, expect, it, vi } from "vitest";
import { toolSummary } from "./agent/toolSummary";
import type { ChangeItemView } from "./api/writes";
import { BEAT_RANGE_UNSET, quoteBeatRange } from "./beatRangeQuote";
import { assess, type BeatNow, type WorkText } from "./changeList";

/**
 * 节拍范围的引法（CONTROL 2026-09-17，`design-proposal-cards.md §3.3`）。
 *
 * 这一份里最要紧的是最后那条：提议卡上「范围」那一行和「过程」里那两句摘要**走的是同一个函数**。
 * 只断两处出来的字一样，拦不住「一处抄一份一模一样的实现」——今天一样，明天各改各的。所以把
 * 模块换成一个包着真实现的探针，问两处各自有没有调它。
 */
vi.mock("./beatRangeQuote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./beatRangeQuote")>();
  return { ...actual, quoteBeatRange: vi.fn(actual.quoteBeatRange) };
});

const quoteSpy = vi.mocked(quoteBeatRange);

describe("节拍范围的引法 · 首尾都引", () => {
  it("长范围：从「首 8 字」到「尾 8 字」", () => {
    // 5174 上：卡上「范围」那一行、「过程」里那一句，都是这个样子。
    expect(quoteBeatRange("信是用旧年的青绫纸封的。这种纸只在北衙内库里有。")).toBe(
      "从「信是用旧年的青绫」到「在北衙内库里有。」",
    );
  });

  it("不超过 16 个字：整段引一次，不拆成两截", () => {
    expect(quoteBeatRange("可火光已经亮了。")).toBe("「可火光已经亮了。」");
    // 边界两侧各钉一条：16 个字整段引，17 个字才拆。拆的话首 8 与尾 8 正好拼成全文、或者
    // 重叠着把同几个字印两遍。
    expect(quoteBeatRange("一二三四五六七八九十甲乙丙丁戊己")).toBe("「一二三四五六七八九十甲乙丙丁戊己」");
    expect(quoteBeatRange("一二三四五六七八九十甲乙丙丁戊己庚")).toBe(
      "从「一二三四五六七八」到「十甲乙丙丁戊己庚」",
    );
  });

  it("含换行：一处或连着几处换行都折成一个空格，折完再数", () => {
    // 范围按段对齐，跨段的范围中间必有一个空行。
    expect(quoteBeatRange("雨落到第三更才停。\n\n可火光已经亮了。")).toBe(
      "从「雨落到第三更才停」到「可火光已经亮了。」",
    );
    // 折之前 19 个字符、折完 16 个——数的是屏幕上摆出来的那几个字，所以整段引。
    expect(quoteBeatRange("一二三四五六七\r\n\r\n九十甲乙丙丁戊己")).toBe("「一二三四五六七 九十甲乙丙丁戊己」");
  });

  it("空范围：卡上与摘要写「还没定范围」；空串原样引成「「」」", () => {
    expect(BEAT_RANGE_UNSET).toBe("还没定范围");
    // 两头同为 null 的范围不进这个函数（调用方先拦，见下面两条）；范围落不进删短了的正文时
    // 切出来是空串，照实摆「那个位置上现在没有字」。
    expect(quoteBeatRange("")).toBe("「」");
  });

  it("按字数，不按 UTF-16：边界不许切出半个字", () => {
    const text = `甲${"🌊".repeat(20)}`;
    const quoted = quoteBeatRange(text);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(quoted)).toBe(false);
    expect(quoted).toBe(`从「甲${"🌊".repeat(7)}」到「${"🌊".repeat(8)}」`);
  });
});

/* ------------------------------------------------------------------------ */

const LONG = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有。";
const TEXT = `雨落到第三更才停。\n\n${LONG}\n\n可火光已经亮了。`;

function beatNow(one: Partial<BeatNow> & { id: string }): BeatNow {
  return {
    chapterId: "c3",
    title: one.id,
    rangeStart: null,
    rangeEnd: null,
    color: "#64748b",
    tailFollowing: false,
    afterId: null,
    siblings: ["b4"],
    ...one,
  };
}

/** 「青绫纸」一章，只有 `b4` 一个节拍、还没定范围——任何一段范围都落得下。 */
function book(text: string): WorkText {
  return {
    chapters: { c3: text },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: (id) =>
      id === "c3"
        ? {
            id: "c3",
            title: "青绫纸",
            volumeId: null,
            afterId: null,
            siblings: ["c3"],
            hasBeats: true,
            beats: ["b4"],
            hasTextRefs: false,
            outline: "",
          }
        : undefined,
    beat: (id) => (id === "b4" ? beatNow({ id: "b4", title: "雨停" }) : undefined),
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

function proposal(kind: string, payload: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return {
    id: "q1",
    versionRootId: "q1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target: {},
    payload,
    rationale: "",
    base,
    variantGroup: "g-q1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const summaryOf = (name: string, args: Record<string, unknown>): string | null =>
  toolSummary(
    name,
    args,
    (id) => (id === "c3" ? "青绫纸" : null),
    () => null,
    () => null,
    (id) => (id === "b4" ? "雨停" : null),
    () => null,
    null,
  );

/** 卡上「范围」那一行后一侧的字。 */
function cardRange(item: ChangeItemView, work: WorkText): string | null {
  const verdict = assess(item, work);
  if (verdict.outcome !== "ready") throw new Error(`应当是 ready，实际是 ${verdict.outcome}`);
  if (verdict.detail.of !== "structural") throw new Error("应当是字段那一族的 detail");
  return verdict.detail.after["range"]?.value ?? null;
}

describe("节拍范围的引法 · 「过程」里那两句摘要", () => {
  it("propose_beat（add）：有 range_text 就首尾引；没有写「还没定范围」（原来是「暂不定范围」）", () => {
    // 5174 上「过程」页签：「节拍新增 · 在青绫纸 · 排在「雨停」之后 · 从「信是用旧年的青绫」到「在北衙内库里有。」」。
    expect(summaryOf("propose_beat", { action: "add", chapter_id: "c3", after_id: "b4", range_text: LONG })).toBe(
      "节拍新增 · 在青绫纸 · 排在「雨停」之后 · 从「信是用旧年的青绫」到「在北衙内库里有。」",
    );
    expect(summaryOf("propose_beat", { action: "add", chapter_id: "c3", after_id: null, range_text: "可火光已经亮了。" })).toBe(
      "节拍新增 · 在青绫纸 · 排在最前 · 「可火光已经亮了。」",
    );
    expect(summaryOf("propose_beat", { action: "add", chapter_id: "c3", after_id: null, range_text: null })).toBe(
      "节拍新增 · 在青绫纸 · 排在最前 · 还没定范围",
    );
  });

  it("propose_beat（set_range）：有 range_text 是「改为〈引文〉」；没有是「清掉范围」（原来是「清除范围」）", () => {
    // ~~改为「前 12 字」~~：和卡上那一行引法不一样，CONTROL 2026-09-17 统一成同一个函数。
    expect(summaryOf("propose_beat", { action: "set_range", id: "b4", range_text: LONG, rationale: "收一收" })).toBe(
      "节拍范围修改 · 雨停 · 改为从「信是用旧年的青绫」到「在北衙内库里有。」 · 理由「收一收」",
    );
    expect(summaryOf("propose_beat", { action: "set_range", id: "b4", range_text: "可火光已经亮了。" })).toBe(
      "节拍范围修改 · 雨停 · 改为「可火光已经亮了。」",
    );
    expect(summaryOf("propose_beat", { action: "set_range", id: "b4", range_text: null })).toBe(
      "节拍范围修改 · 雨停 · 清掉范围",
    );
  });
});

describe("节拍范围的引法 · 卡上与摘要是同一个函数", () => {
  it("卡上「范围」那一行和两句摘要都调 quoteBeatRange，引出来逐字一样；拆开其中一处要红", () => {
    // 三种长度各过一遍：长（首尾各 8）、短（整段）、跨段（换行折成空格）。
    const ranges: [number, number][] = [
      [11, 11 + LONG.length],
      [TEXT.length - 8, TEXT.length],
      [0, 11 + LONG.length],
    ];
    for (const [start, end] of ranges) {
      const sliced = TEXT.slice(start, end);
      const expected = quoteBeatRange(sliced);

      quoteSpy.mockClear();
      const add = cardRange(
        proposal(
          "beat.add",
          {
            beatId: "b9",
            chapterId: "c3",
            afterId: null,
            title: "新",
            rangeStart: start,
            rangeEnd: end,
            color: "#64748b",
            tailFollowing: false,
          },
          {},
        ),
        book(TEXT),
      );
      expect([sliced, quoteSpy.mock.calls.some(([arg]) => arg === sliced)], "卡上没走 quoteBeatRange").toEqual([
        sliced,
        true,
      ]);
      expect(add).toBe(expected);

      quoteSpy.mockClear();
      const range = cardRange(
        proposal(
          "beat.range",
          { beatId: "b4", rangeStart: start, rangeEnd: end },
          { chapterId: "c3", rangeStart: null, rangeEnd: null },
        ),
        book(TEXT),
      );
      expect(quoteSpy.mock.calls.some(([arg]) => arg === sliced), "节拍范围修改卡上没走 quoteBeatRange").toBe(true);
      expect(range).toBe(expected);

      quoteSpy.mockClear();
      const addSummary = summaryOf("propose_beat", { action: "add", chapter_id: "c3", after_id: null, range_text: sliced });
      expect(quoteSpy.mock.calls.some(([arg]) => arg === sliced), "propose_beat_add 摘要没走 quoteBeatRange").toBe(
        true,
      );
      expect(addSummary).toBe(`节拍新增 · 在青绫纸 · 排在最前 · ${add}`);

      quoteSpy.mockClear();
      const rangeSummary = summaryOf("propose_beat", { action: "set_range", id: "b4", range_text: sliced });
      expect(
        quoteSpy.mock.calls.some(([arg]) => arg === sliced),
        "propose_beat_range 摘要没走 quoteBeatRange",
      ).toBe(true);
      expect(rangeSummary).toBe(`节拍范围修改 · 雨停 · 改为${range}`);
    }
  });
});
