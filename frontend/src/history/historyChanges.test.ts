import { describe, expect, it } from "vitest";
import type {
  Fetched,
  HistoryChange,
  HistoryChangeDetail,
  HistoryComparison,
  HistoryCurrent,
  HistoryFieldDetail,
  HistoryFieldValue,
  HistoryKind,
  HistorySummary,
} from "../api/writes";
import {
  changeBlocks,
  characterDelta,
  currentSummaryLine,
  fieldViews,
  fieldWord,
  foldDiff,
  gapText,
  KIND_WORD,
  sectionStatusSentence,
  summaryLine,
  valueText,
} from "./historyChanges";

/**
 * 「改了什么」判断层的测试（H2b）。每一条都要能红：摘要那一行逐字断言（单子：「拿一份带多类改动的回包，逐字断言那一行」），
 * 类名表是 `Record<HistoryKind, string>`（后端加一类 typecheck 红），这里再用一份把十五类全摆上的摘要钉住运行时那一半。
 */

const summary = (over: Partial<HistorySummary> = {}): HistorySummary => ({
  status: "ok",
  baseId: "below",
  counts: [],
  plus: 0,
  minus: 0,
  chapterIds: [],
  ...over,
});

const count = (kind: HistoryKind, added = 0, deleted = 0, changed = 0) => ({
  kind,
  added,
  deleted,
  changed,
});

describe("摘要那一行", () => {
  it("带多类改动的一份：先后照 counts，正文写「N 章」加字数、别的类写「类名 条数」、千分位", () => {
    const line = summaryLine(
      summary({
        counts: [
          count("work", 0, 0, 1),
          count("chapter", 1, 0, 2),
          count("concept", 1, 0, 1),
          count("planNode", 0, 1, 0),
        ],
        plus: 1240,
        minus: 86,
        chapterIds: ["c1", "c2", "c3"],
      }),
    );
    expect(line).toEqual({ text: "书名 1 · 3 章 · +1,240 / −86 字 · 设定卡 2 · 计划节点 1", faint: false });
  });

  // 十四 → 十五：分类（`cardCategory`，EXP-BATCH3 单 12 · T7）。
  it("十五类都摆上：每一类都有自己的词，一个 undefined 都不许漏（类名表少一类这里红）", () => {
    const kinds = Object.keys(KIND_WORD) as HistoryKind[];
    expect(kinds).toHaveLength(15);
    const line = summaryLine(
      summary({ counts: kinds.map((kind) => count(kind, 0, 0, 1)), plus: 3, minus: 1 }),
    );
    expect(line.text).toBe(
      "书名 1 · 1 章 · +3 / −1 字 · 卷 1 · 章纲 1 · 节拍 1 · 故事线 1 · 计划节点 1 · 时间点 1 · 设定卡 1 · 关系卡 1 · 分类 1 · 参考资料 1 · 笔记 1 · 文件夹 1 · 写作守则 1",
    );
    expect(line.text).not.toContain("undefined");
  });

  it("只改了章名 / 换了卷（字数一加一减都是 0）：不写「+0 / −0 字」那一截", () => {
    expect(summaryLine(summary({ counts: [count("chapter", 0, 0, 1)], chapterIds: ["c1"] })).text).toBe(
      "1 章",
    );
  });

  it("条数也按千分位写", () => {
    expect(summaryLine(summary({ counts: [count("note", 1200, 0, 34)] })).text).toBe("笔记 1,234");
  });

  it("比不出来的三种各说各的；`missing` 和 `base-missing` 不是同一句", () => {
    expect(summaryLine(summary({ status: "first", baseId: null }))).toEqual({
      text: "最早的版本",
      faint: false,
    });
    expect(summaryLine(summary({ status: "base-missing" }))).toEqual({
      text: "上一版本已不存在，无法比较",
      faint: false,
    });
    expect(summaryLine(summary({ status: "missing" }))).toEqual({
      text: "此版本的文件已不存在",
      faint: false,
    });
  });

  it("一样都没变：「与上一版本没有差别」，再淡一档", () => {
    expect(summaryLine(summary())).toEqual({ text: "与上一版本没有差别", faint: true });
  });
});

describe("「当前」那一行", () => {
  const current = (over: Partial<HistoryCurrent> = {}): Fetched<HistoryCurrent> => ({
    ok: true,
    value: { latestId: "latest", identical: false, summary: summary(), ...over },
  });

  it("还没回来不画；读不出来说为什么（淡）", () => {
    expect(currentSummaryLine(null, "开工那一版")).toBeNull();
    expect(
      currentSummaryLine({ ok: false, failure: { kind: "unreachable", detail: "x" } }, "开工那一版"),
    ).toEqual({ text: "与最近的版本比较失败：无法连接本机服务。", faint: true });
  });

  it("identical 为真：「与「<最近那一份的名字>」相同」；名字还不知道时退回「最近一份」", () => {
    expect(currentSummaryLine(current({ identical: true }), "开工那一版")).toEqual({
      text: "与「开工那一版」相同",
      faint: true,
    });
    expect(currentSummaryLine(current({ identical: true }), null)?.text).toBe("与最近的版本相同");
  });

  it("identical 为假：摘要照常，和列表行同一种写法", () => {
    expect(
      currentSummaryLine(
        current({ summary: summary({ counts: [count("chapter", 0, 0, 1)], plus: 18, chapterIds: ["c1"] }) }),
        "开工那一版",
      ),
    ).toEqual({ text: "1 章 · +18 / −0 字", faint: false });
  });

  it("一份都没存过：「还没有保存任何版本」；最近那一份读不了（base-missing）照常说——不拦着存", () => {
    expect(
      currentSummaryLine(current({ latestId: null, summary: summary({ status: "first", baseId: null }) }), null),
    ).toEqual({ text: "还没有保存任何版本", faint: true });
    expect(currentSummaryLine(current({ summary: summary({ status: "base-missing" }) }), "x")?.text).toBe(
      "上一版本已不存在，无法比较",
    );
  });
});

const change = (over: Partial<HistoryChange> & Pick<HistoryChange, "kind" | "id">): HistoryChange => ({
  name: "",
  number: null,
  change: "changed",
  fields: [],
  plus: null,
  minus: null,
  ...over,
});

const comparison = (changes: HistoryChange[]): HistoryComparison => ({
  from: "a",
  to: "b",
  changes,
  counts: [],
  plus: 0,
  minus: 0,
  chapterIds: [],
});

describe("详情：按类分块", () => {
  const changes = [
    change({ kind: "chapter", id: "c3", name: "青绫纸", number: 3, plus: 120, minus: 5, fields: ["text"] }),
    change({ kind: "chapter", id: "c9", name: "", number: 9, change: "added", plus: 1200, minus: 0 }),
    change({ kind: "chapter", id: "c4", name: "夜渡", number: 4, fields: ["title", "location"], plus: 0, minus: 0 }),
    change({ kind: "concept", id: "k1", name: "青绫纸", fields: ["title", "description"] }),
    change({ kind: "concept", id: "k2", name: "巡夜司", change: "deleted" }),
    change({ kind: "relation", id: "r1", name: "沈砚 → 伍长", fields: ["aId", "bId", "type"] }),
    change({ kind: "note", id: "o1", name: "", change: "added" }),
  ];

  it("这一份相比上一份：按类分块、先后照清单；正文一行「第3章 青绫纸 · +120 / −5 字」，别的类「新增 / 删掉 / 改了」+ 名字 + 改了哪几格", () => {
    const blocks = changeBlocks(comparison(changes), "since");
    expect(blocks.map((block) => [block.heading, block.rows.length])).toEqual([
      ["正文", 3],
      ["设定卡", 2],
      ["关系卡", 1],
      ["笔记", 1],
    ]);
    const lines = blocks.flatMap((block) =>
      block.rows.map((row) => [row.verb, row.label, row.meta]),
    );
    expect(lines).toEqual([
      [null, "第3章 青绫纸", "+120 / −5 字"],
      ["新增", "第9章 未命名", "+1,200 / −0 字"],
      [null, "第4章 夜渡", "+0 / −0 字 · 名字、位置"],
      ["修改", "青绫纸", "名字、描述"],
      ["删除", "巡夜司", null],
      // 关系卡两端各一格，读起来都是「两端」，只写一次。
      // `type` 是分类（作者 10-06；~~「类型」~~）。
      ["修改", "沈砚 → 伍长", "两端、分类"],
      // 笔记没有名字，界面别处叫它「新笔记」。
      ["新增", "新笔记", null],
    ]);
  });

  /**
   * 「和当前比」：`from=current → to=这一份`，`added` 是这一份有、现在没有的——还原之后它会回来。**用词跟着方向换**，别直接
   * 套「新增 / 删掉」（单子第 5 条）。方向反了（把两套动词对调、或者把 added / deleted 读反），这一条红。
   */
  it("和当前比：同一张清单，读成还原之后会怎样——会多出 / 会没了 / 会改回", () => {
    const blocks = changeBlocks(comparison(changes), "restore");
    const verbs = blocks.flatMap((block) => block.rows.map((row) => [row.label, row.verb]));
    expect(verbs).toEqual([
      ["第3章 青绫纸", "还原后修改"],
      ["第9章 未命名", "还原后新增"],
      ["第4章 夜渡", "还原后修改"],
      ["青绫纸", "还原后修改"],
      ["巡夜司", "还原后删除"],
      ["沈砚 → 伍长", "还原后修改"],
      ["新笔记", "还原后新增"],
    ]);
    expect(verbs.flat()).not.toContain("新增");
    expect(verbs.flat()).not.toContain("删除");
    expect(verbs.flat()).not.toContain("修改");
  });

  it("比不出来时照列表那一行的话说，不报错；最早那一份说清是没得比", () => {
    expect(sectionStatusSentence("first")).toBe("这是最早的版本，没有更早的版本可比较。");
    expect(sectionStatusSentence("base-missing")).toBe("上一版本已不存在，无法比较。");
    expect(sectionStatusSentence("missing")).toBe("此版本的文件已不存在。");
  });

  it("字数那一截：千分位、减号是 U+2212", () => {
    expect(characterDelta(12345, 678)).toBe("+12,345 / −678 字");
  });
});

const value = (over: Partial<HistoryFieldValue> = {}): HistoryFieldValue => ({
  text: null,
  ref: null,
  flag: null,
  items: null,
  number: null,
  range: null,
  spans: null,
  ...over,
});

const field = (over: Partial<HistoryFieldDetail> & Pick<HistoryFieldDetail, "field">): HistoryFieldDetail => ({
  timePointId: null,
  timePointName: null,
  changed: true,
  long: false,
  before: value(),
  after: value(),
  diff: null,
  plus: null,
  minus: null,
  ...over,
});

const entry = (over: Partial<HistoryChangeDetail> = {}): HistoryChangeDetail => ({
  from: "a",
  to: "b",
  kind: "concept",
  id: "k1",
  name: "青绫纸",
  number: null,
  change: "changed",
  fields: [],
  ...over,
});

describe("点开一条：每一格的前后", () => {
  it("只画变了的那几格；长文字格画后端给的 diff，短格子「改前 → 改后」", () => {
    const views = fieldViews(
      entry({
        fields: [
          field({ field: "title", before: value({ text: "青绫" }), after: value({ text: "青绫纸" }) }),
          field({ field: "type", changed: false, before: value({ text: "物件" }), after: value({ text: "物件" }) }),
          field({
            field: "description",
            long: true,
            diff: [
              { text: "一张", kind: "same" },
              { text: "旧", kind: "removed" },
              { text: "新", kind: "added" },
              { text: "纸", kind: "same" },
            ],
            plus: 1,
            minus: 1,
          }),
        ],
      }),
    );
    expect(views).toEqual([
      { key: "title::0", label: "名字", shape: "pair", before: "青绫", after: "青绫纸" },
      {
        key: "description::1",
        label: "描述",
        shape: "diff",
        parts: [
          { text: "一张", kind: "same" },
          { text: "旧", kind: "removed" },
          { text: "新", kind: "added" },
          { text: "纸", kind: "same" },
        ],
        delta: "+1 / −1 字",
      },
    ]);
  });

  it("随时间点变的描述一个时间点一格，抬头带上是哪个时间点", () => {
    const views = fieldViews(
      entry({
        fields: [
          field({ field: "snapshots", timePointId: "t1", timePointName: "青绫抵司", long: true, diff: [{ text: "x", kind: "added" }] }),
          field({ field: "snapshots", timePointId: "t2", timePointName: "结案前夜", long: true, diff: [{ text: "y", kind: "removed" }] }),
        ],
      }),
    );
    expect(views.map((view) => view.label)).toEqual(["描述（时间点：青绫抵司）", "描述（时间点：结案前夜）"]);
  });

  it("新增的那一条：只画有值的几格（空的、「顺序」不画）", () => {
    const views = fieldViews(
      entry({
        change: "added",
        fields: [
          field({ field: "title", before: null, after: value({ text: "新卡" }) }),
          field({ field: "type", before: null, after: value({ text: "" }) }),
          field({ field: "aliases", before: null, after: value({ items: ["阿绫"] }) }),
          field({ field: "order", before: null, after: value({ number: 3 }) }),
        ],
      }),
    );
    expect(views.map((view) => (view.shape === "pair" ? [view.label, view.before, view.after] : []))).toEqual([
      ["名字", null, "新卡"],
      ["别名", null, "阿绫"],
    ]);
  });

  it("位置写成名字、顺序写成「第 N 个」、是 / 否、没设的照卡片上那一格的空话说", () => {
    expect(valueText("location", value({ ref: "v1", text: "卷一" }), "chapter")).toBe("卷一");
    expect(valueText("location", value(), "chapter")).toBe("未分卷");
    expect(valueText("location", value(), "note")).toBe("最外层");
    expect(valueText("order", value({ number: 3 }))).toBe("第 3 个");
    expect(valueText("enabled", value({ flag: false }))).toBe("停用");
    expect(valueText("directed", value({ flag: true }))).toBe("有向 →");
    expect(valueText("timePointId", value())).toBe("未指定");
    expect(valueText("existsFrom", value())).toBe("一开始就在");
    expect(valueText("existsUntil", value())).toBe("一直在");
    expect(valueText("aliases", value({ items: ["阿绫", "青姑娘"] }))).toBe("阿绫、青姑娘");
    expect(valueText("range", value({ range: { start: 0, end: 4 }, text: "海风吹纸" }))).toBe("「海风吹纸」");
    // ~~称谓 `addressForms`~~（作者 10-06 删了）。关系线上的字 `value` 是一格文字、分类 `type` 也是。
    expect(valueText("value", value({ text: "怀疑" }), "relation")).toBe("怀疑");
    expect(fieldWord("relation", "value")).toBe("值");
    expect(fieldWord("concept", "type")).toBe("分类");
    expect(
      valueText(
        "textRefs",
        value({
          spans: [
            {
              from: { chapterId: "c1", chapterName: "入司", chapterNumber: 1, beatId: null, beatName: null },
              to: { chapterId: "c2", chapterName: "夜渡", chapterNumber: 2, beatId: "b1", beatName: "过河" },
              timePointId: null,
              timePointName: null,
            },
          ],
        }),
      ),
    ).toBe("第1章 入司 → 第2章 夜渡 · 过河");
  });
});

describe("逐字对照：没变的长段折起来", () => {
  const long = (char: string, length: number) => char.repeat(length);

  it("改动一个字都不藏；没变的长段只留改动两边各一截，中间写「这里 N 字没变」", () => {
    const parts = [
      { text: long("甲", 1000), kind: "same" as const },
      { text: "乙", kind: "removed" as const },
      { text: "丙", kind: "added" as const },
      { text: long("丁", 1000), kind: "same" as const },
    ];
    const { pieces, folded } = foldDiff(parts);
    expect(folded).toBe(true);
    expect(pieces).toEqual([
      { shape: "gap", characters: 880 },
      { shape: "text", text: long("甲", 120), kind: "same" },
      { shape: "text", text: "乙", kind: "removed" },
      { shape: "text", text: "丙", kind: "added" },
      { shape: "text", text: long("丁", 120), kind: "same" },
      { shape: "gap", characters: 880 },
    ]);
  });

  it("夹在两处改动中间的长段两头都留；数字数用不数空白的那把尺", () => {
    const middle = `${long("甲", 300)}\n\n${long("乙", 300)}`;
    const { pieces } = foldDiff([
      { text: "一", kind: "added" },
      { text: middle, kind: "same" },
      { text: "二", kind: "added" },
    ]);
    expect(pieces.map((piece) => (piece.shape === "gap" ? `gap:${piece.characters}` : piece.text.length))).toEqual([
      1,
      120,
      "gap:360",
      120,
      1,
    ]);
    expect(gapText(1234)).toBe("⋯ 此处 1,234 字未修改 ⋯");
  });

  it("短的不折", () => {
    const parts = [
      { text: "短的一段", kind: "same" as const },
      { text: "改", kind: "added" as const },
    ];
    expect(foldDiff(parts)).toEqual({
      pieces: parts.map((part) => ({ shape: "text", ...part })),
      folded: false,
    });
  });
});
