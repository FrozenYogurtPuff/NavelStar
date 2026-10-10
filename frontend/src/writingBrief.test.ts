import { describe, expect, it } from "vitest";
import { work as sample } from "./fixture";
import { renderContextList, type ContextList, type ContextSection } from "./contextList";
import { buildWritingBrief } from "./writingBrief";
import type { Concept, FieldDef, Work } from "./types";

/**
 * 写作简报那四块（T5 / P5）。
 *
 * 这一层问的是**内容对不对**：第几段、哪个节拍、谁在场、哪两段样例——不是「那一块在不在」。
 * 只断「有四块」的话，四块各自装什么都可以，而作者一眼就会看出不对。
 *
 * 用的是样例书（`fixture.ts`）里第 3 章「青绫纸」：三个节拍、13 行正文，数得清。
 */

const C3 = { chapterId: "c3", beatId: null };

function brief(
  work: Work,
  at: { chapterId: string; beatId: string | null },
  nowId: string | null,
  caret = 0,
): Record<string, ContextSection> {
  const sections = buildWritingBrief(work, at, nowId, { caret });
  return Object.fromEntries(sections.map((section) => [section.id, section]));
}

/** 一块里真的会发出去的那几条，拼成送出去的样子（同 `renderContextList` 的口径）。 */
function sent(section: ContextSection): string {
  const list: ContextList = {
    now: { id: null, title: "" },
    focus: { chapterId: "c3", beatId: null },
    sections: [section],
  };
  return renderContextList(list);
}

const chapter3 = sample.chapters.find((item) => item.id === "c3")!;

describe("写作简报 · 选区邻近（~~光标前后原文~~，作者 09-30 改名）", () => {
  it("按段给，一条一段，光标那一段标出来", () => {
    const caret = chapter3.text.indexOf("信是用旧年的青绫纸封的");
    expect(caret).toBeGreaterThan(0);
    const passage = brief(sample, C3, "t3", caret).passage;

    // 光标落在第 2 段（一个回车一段，同正文编辑器那一刀）。
    const mine = passage.entries.find((entry) => entry.title.includes("光标在这里"));
    expect(mine?.title).toBe("第 2 段（光标在这里）");
    expect(mine?.detail.kind === "brief" && mine.detail.text.startsWith("信是用旧年的青绫纸封的")).toBe(
      true,
    );
    // 光标那一段带着 `here`（收起态里那一段左边一道线），别的段不带。
    expect(passage.entries.map((entry) => entry.detail.kind === "brief" && entry.detail.here === true)).toEqual([
      false,
      true,
      false,
      false,
    ]);
    // 前后各两段：这里前面只有一段，所以是 1 + 1 + 2 = 4 段。
    expect(passage.entries.map((entry) => entry.title)).toEqual([
      "第 1 段",
      "第 2 段（光标在这里）",
      "第 3 段",
      "第 4 段",
    ]);
  });

  it("**按段，不是整章**：这一章 13 段，这一块最多给 5 段", () => {
    // 变异点：把这一块改回整章，这一条红。
    const paragraphs = chapter3.text.split(/\n(?:[\t ]*\n)*/).filter((one) => one.trim() !== "");
    expect(paragraphs.length).toBeGreaterThan(5);

    const passage = brief(sample, C3, "t3", 0).passage;
    expect(passage.entries.length).toBeLessThanOrEqual(5);
    // 给出去的字也确实少于整章。
    const given = passage.entries.reduce(
      (sum, entry) => sum + (entry.detail.kind === "brief" ? entry.detail.text.length : 0),
      0,
    );
    expect(given).toBeLessThan(chapter3.text.length);
  });

  it("默认勾上", () => {
    const passage = brief(sample, C3, "t3", 0).passage;
    expect(passage.entries.every((entry) => entry.included)).toBe(true);
  });

  it("勾掉就不进送出去的那一段", () => {
    const passage = brief(sample, C3, "t3", 0).passage;
    const off: ContextSection = {
      ...passage,
      entries: passage.entries.map((entry) => ({ ...entry, included: false })),
    };
    expect(sent(off)).toBe("");
    expect(sent(passage)).toContain("【选区邻近");
  });
});

describe("写作简报 · 节拍进度", () => {
  const titles = (section: ContextSection) => section.entries.map((one) => one.title);

  it("**一拍一条**，标题就是「拍名（N 字）」", () => {
    /*
      作者 2026-09-19：「这节拍进度能不能老老实实写正常一点，这是个卡片！XX 节拍（多少字）
      不好么」。~~原来三拍打成一条，标题是「这一章 3 拍，写了 3 拍」。~~

      变异点：收回成一坨（`entries` 只剩一条）——这一条当场红。
    */
    const beats = brief(sample, C3, "t3", 0).beats;
    expect(beats.entries).toHaveLength(3);
    expect(titles(beats)).toEqual(["雨停（37 字）", "未拆的信（64 字）", "南市火光（198 字）"]);
    // 汇总那一行不要了：屏幕上不该再出现「这一章 N 拍」。
    expect(titles(beats).join("")).not.toContain("这一章");
  });

  it("没落笔的那一拍是 0 字 —— 写没写由字数自己说话", () => {
    // `range` 是 null 是一种真状态（作者起了名还没写），不是缺值。原来这里说「还没写」，
    // 作者要的是一张卡上只写「拍名（N 字）」，所以 0 字就是它。
    const named: Work = {
      ...sample,
      chapters: sample.chapters.map((item) =>
        item.id === "c3"
          ? { ...item, beats: [...item.beats, { ...item.beats[0], id: "b9", title: "还没写的一拍", range: null }] }
          : item,
      ),
    };
    const beats = brief(named, C3, "t3", 0).beats;
    expect(titles(beats)).toContain("还没写的一拍（0 字）");
  });

  it("按正文里的次序列，不按存下的 position；没落笔的那一拍排最后（作者 2026-09-27）", () => {
    // 三拍的 position 和正文次序倒过来，再加一拍没范围、position 排第一。
    const [b4, b5, b6] = chapter3.beats;
    const reordered: Work = {
      ...sample,
      chapters: sample.chapters.map((item) =>
        item.id === "c3"
          ? {
              ...item,
              beats: [
                { ...b6, position: 1 },
                { ...b4, id: "b9", title: "还没写的一拍", range: null, position: 0 },
                { ...b5, position: 2 },
                { ...b4, position: 3 },
              ],
            }
          : item,
      ),
    };
    expect(titles(brief(reordered, C3, "t3", 0).beats)).toEqual([
      "雨停（37 字）",
      "未拆的信（64 字）",
      "南市火光（198 字）",
      "还没写的一拍（0 字）",
    ]);
  });

  it("屏幕上那一行标题，送出去的那一段里原样找得到", () => {
    // 「作者确认的就是送出的」：勾着的每一行标题都要在送出文本里（同 margin-panel 那一条）。
    const beats = brief(sample, C3, "t3", 0).beats;
    const text = sent(beats);
    for (const title of titles(beats)) expect(text).toContain(title);
  });

  it("默认勾上；**勾掉哪一拍，送出去的文字里就没有那一拍**", () => {
    /*
      变异点：勾掉之后那一拍还在送出去的文字里——这一条红。拆成一拍一条之后这件事才问得出口，
      原来整块一条，勾掉就是全没了。
    */
    const beats = brief(sample, C3, "t3", 0).beats;
    expect(beats.entries.every((one) => one.included)).toBe(true);

    const without = {
      ...beats,
      entries: beats.entries.map((one) =>
        one.title.startsWith("未拆的信") ? { ...one, included: false } : one,
      ),
    };
    const text = sent(without);
    expect(text).not.toContain("未拆的信");
    // 别的两拍照旧在——勾掉一条不该把整块带走。
    expect(text).toContain("雨停（37 字）");
    expect(text).toContain("南市火光（198 字）");
  });
});

describe("写作简报 · 此刻在场", () => {
  // ~~给 k1 加一条称谓（`withForms`）~~：称谓作者 10-06 删了，这一块只剩名单，用样例书本身。
  const withForms: Work = sample;

  it("名单按**此刻那一版**算，不是初始那一版", () => {
    /*
      变异点（派工第 4 刀）：拿初始那一版当在场名单。这里造一张「t4 才登场」的卡——
      此刻停在 t3 时它不该在名单里，停在 t4 时才该在。只看一头的话，把 `nowId` 忽略掉
      照样绿。
    */
    const later: Work = {
      ...withForms,
      concepts: [
        ...withForms.concepts,
        {
          id: "k9",
          title: "后来才来的人",
          type: "人物",
          aliases: [],
          fieldValues: {},
          description: "后半程才出现。",
          snapshots: {},
          existsFrom: "t4",
          existsUntil: null,
        },
      ],
    };

    const names = (section: ContextSection) => section.entries.map((one) => one.title);

    expect(names(brief(later, C3, "t3", 0).cast)).not.toContain("后来才来的人");
    expect(names(brief(later, C3, "t4", 0).cast)).toContain("后来才来的人");
  });

  it("**一人一条**，标题就是卡名，id 是卡 id", () => {
    /*
      作者 2026-09-19 看了面板：「此刻在场与称谓 / 1 项 / 此刻在场 4 人 这是什么奇葩东西」。
      ~~原来四个人打成一条，标题「此刻在场 4 人」、id 写死 `cast:now`。~~

      变异点：收回成一坨（`entries` 只剩一条）——这一条当场红。
      id 那一句单独断：写死 `now` 的话四个人共用一个勾选开关（`overrides` 按 id 记）。
    */
    const cast = brief(withForms, C3, "t3", 0).cast;
    expect(cast.entries.length).toBeGreaterThan(1);
    expect(cast.entries.map((one) => one.title)).toContain("沈砚");
    expect(cast.entries.map((one) => one.id)).toContain("cast:k1");
    expect(cast.entries.map((one) => one.id)).not.toContain("cast:now");
    // 汇总那一行不要了。
    expect(cast.entries.map((one) => one.title).join("")).not.toContain("此刻在场 ");
  });

  // ~~「每个人自己那几条称呼跟着他自己那一条走」~~：称谓作者 10-06 删了，这一块只剩名单（下一条断名单里一个称呼都没有）。
  it("称谓删了：块名是「此刻在场」，送出去的抬头里不再叫模型照着称呼写", () => {
    const cast = brief(withForms, C3, "t3", 0).cast;
    expect(cast.title).toBe("此刻在场");
    expect(sent(cast)).not.toContain("称谓");
    expect(sent(cast)).not.toContain("称呼");
  });

  it("**勾掉一个人，送出去的文字里就没有那个人**", () => {
    /*
      变异点：勾掉之后那个人还在送出去的文字里——这一条红。这正是拆开的理由：这一轮只写
      两个人的对手戏时，作者能把另外两个勾掉，而原来那一坨要么全给要么全不给。
    */
    const cast = brief(withForms, C3, "t3", 0).cast;
    const without = {
      ...cast,
      entries: cast.entries.map((one) => (one.title === "沈砚" ? { ...one, included: false } : one)),
    };
    const text = sent(without);
    expect(text).not.toContain("沈砚");
    // 别人照旧在。
    expect(text).toContain(cast.entries.find((one) => one.title !== "沈砚")!.title);
  });

  it("**不带各人的描述**——那是「关联设定与关系」那一段的事", () => {
    /*
      两边都带的话，作者在那一段里勾掉一张卡，那几个字照样从这一块出去——他的取舍被
      架空了（既有判据「leaves out anything unticked」当场红，第一版真红过）。
    */
    const cast = brief(withForms, C3, "t3", 0).cast;
    const text = cast.entries[0].detail.kind === "brief" ? cast.entries[0].detail.text : "";
    expect(text).not.toContain("巡夜司夜官");
  });

  it("默认勾上；勾掉就不进", () => {
    const cast = brief(withForms, C3, "t3", 0).cast;
    expect(cast.entries[0].included).toBe(true);
    expect(sent(cast)).toContain("【此刻在场的人");
    expect(sent({ ...cast, entries: cast.entries.map((one) => ({ ...one, included: false })) })).toBe("");
  });

  /*
    字段值（C2，作者 10-10）：每人一条后面带一行**那一刻**的字段值（`fieldSummaryLine`，同上下文清单卡条目那一行的拼法），没填就不带。
    「人物」分类两格：单选「阵营」、任意值「境界」。沈砚的阵营最初是正派、「名册被点」起反派；境界最初炼气、「青绫抵司」起金丹——两格
    各自按那一刻取。程录事也是人物，但一格都没填。
  */
  const FACTION: FieldDef = {
    id: "f-faction",
    name: "阵营",
    type: "single",
    options: [
      { id: "o-good", label: "正派" },
      { id: "o-evil", label: "反派" },
    ],
  };
  const REALM: FieldDef = { id: "f-realm", name: "境界", type: "text", options: [] };
  const fielded: Work = {
    ...sample,
    cardCategories: sample.cardCategories.map((one) => (one.name === "人物" ? { ...one, fields: [FACTION, REALM] } : one)),
    concepts: sample.concepts.map((card) =>
      card.id === "k1"
        ? { ...card, fieldValues: { "f-faction": { "": "o-good", t2: "o-evil" }, "f-realm": { "": "炼气", t3: "金丹" } } }
        : card,
    ),
  };
  const lineOf = (section: ContextSection, title: string) => {
    const entry = section.entries.find((one) => one.title === title);
    return entry?.detail.kind === "brief" ? entry.detail.text : undefined;
  };

  it("字段值：每人一条带一行**那一刻**的字段值，两格各自按那一刻取；送出去的那一段里就在名字底下", () => {
    // 变异点：`castSection` 里字段那一行拿掉（`text` 恒为空）——这一条红；按初始那一刻取（忽略 `nowId`）——t1 / t3 两头对不上，红。
    expect(lineOf(brief(fielded, C3, "t1", 0).cast, "沈砚")).toBe("阵营：正派；境界：炼气");
    expect(lineOf(brief(fielded, C3, "t2", 0).cast, "沈砚")).toBe("阵营：反派；境界：炼气");
    const atT3 = brief(fielded, C3, "t3", 0).cast;
    expect(lineOf(atT3, "沈砚")).toBe("阵营：反派；境界：金丹");
    expect(sent(atT3)).toContain("沈砚\n阵营：反派；境界：金丹");
    // 分类有字段、这张卡一格没填：不带那一行（不送一行空的「阵营：；境界：」）。
    expect(lineOf(atT3, "程录事")).toBe("");
    // 别的分类没有字段：照旧只有名字。
    expect(lineOf(atT3, "巡夜司")).toBe("");
  });

  it("字段值：勾掉那个人，他那一行字段值也不出去", () => {
    const cast = brief(fielded, C3, "t3", 0).cast;
    const without = { ...cast, entries: cast.entries.map((one) => (one.title === "沈砚" ? { ...one, included: false } : one)) };
    expect(sent(without)).not.toContain("金丹");
    expect(sent(cast)).toContain("金丹");
  });

  it("**没有字段的书，这一块送出去的字一个都不变**（同 C2 之前）", () => {
    /*
      这一块发给模型的字没有黄金合同钉着（文件头那一段），所以这里把样例书在「青绫抵司」那一刻的整段原样写死：改 C2 之前跑过、绿的。
      变异点：没字段时也带一行（哪怕是空串拼出来的「【】」或一个换行）——这一条红。
    */
    const cast = brief(sample, C3, "t3", 0).cast;
    expect(cast.entries.map((one) => (one.detail.kind === "brief" ? one.detail.text : null))).toEqual(["", "", "", "", ""]);
    expect(sent(cast)).toBe("【此刻在场的人 —— 按此刻这一刻算】\n沈砚\n巡夜司\n青绫纸\n北衙\n程录事");
  });
});

describe("写作简报 · 空包与没有章的时候", () => {
  it("找不到当前章：三块都空着——「此刻在场」也不例外", () => {
    /*
      ~~**「此刻在场」不跟着章走**，它只问此刻——所以那一块照旧有内容，这是对的：作者
      还没建章的时候，「书里此刻有谁」这件事仍然成立。两块空着，那一块照常。~~

      **CONTROL 2026-10-01 推翻了上面那一段**（作者：「没有上下文嵌入的条目你就留空」；CONTROL 列的依赖「这一章」的
      那几段里有「此刻在场」）：「此刻」是从光标那一处读出来的，书里没有章就没有台上可言，列一份「此刻在场」是替作者
      编了一场戏。设定卡照常在「关联设定与关系」那一段里（`buildContextList`，不归这一块）。

      变异点：把 `buildWritingBrief` 里 `chapter === undefined ? emptySection("cast") :` 那一截拿掉——这一条红。

      ~~三块~~：文风样例 2026-09-19 整块取消了（作者：「文风样例 取消掉吧」）。
    */
    const [passage, beats, cast] = buildWritingBrief(
      sample,
      { chapterId: "没有这一章", beatId: null },
      "t3",
    );
    expect([passage, beats, cast].map((section) => section.entries.length)).toEqual([0, 0, 0]);
    [passage, beats, cast].forEach((section) => expect(sent(section)).toBe(""));
    // 地基：同一个此刻、落在真有的一章上时，这一块是有人的——不然上面那个 0 问的不是「没章就空」。
    const onStage = buildWritingBrief(sample, { chapterId: "c3", beatId: null }, "t3")[2];
    expect(onStage.entries.length).toBeGreaterThan(0);
  });

  it("简报这几块，次序钉死 —— 文风样例整块没了，前情提要那一格也没了", () => {
    /*
      变异点：把 `voiceSection` 加回 `buildWritingBrief`——这一条红。

      断「只有三块」而不是「第四块是空的」：空着的块在面板上照样占一格抬头，而作者要的是
      它整个不见。下面那一条另问「送出去的文字里也没有它」。
    */
    const built = buildWritingBrief(sample, { chapterId: "c3", beatId: null }, "t3");
    // ~~第四块「前情提要」~~：作者 2026-09-23 让面板上那一格删掉；送不送由 `includeRecap` 恒为 true 管（`VariantAWrite.test.tsx`）。
    expect(built.map((section) => section.id)).toEqual(["passage", "beats", "cast"]);
  });
});
