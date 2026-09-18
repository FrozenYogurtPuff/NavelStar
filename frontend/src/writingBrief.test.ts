import { describe, expect, it } from "vitest";
import { work as sample } from "./fixture";
import { renderContextList, type ContextList, type ContextSection } from "./contextList";
import { buildWritingBrief } from "./writingBrief";
import type { Concept, Work } from "./types";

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

describe("写作简报 · 光标前后原文", () => {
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
    expect(sent(passage)).toContain("【光标前后的原文");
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

describe("写作简报 · 此刻在场与称谓", () => {
  /** 给 k1 加一条称谓：他称呼 k5 作「程兄」。样例书里一条都没有。 */
  const withForms: Work = {
    ...sample,
    concepts: sample.concepts.map((card): Concept =>
      card.id === "k1"
        ? {
            ...card,
            addressForms: [
              { speakerCardId: "k1", addresseeCardId: "k5", form: "程兄", note: "私下" },
            ],
          }
        : card,
    ),
  };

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
          addressForms: [],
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

  it("每个人自己那几条称呼跟着他自己那一条走", () => {
    const cast = brief(withForms, C3, "t3", 0).cast;
    const shen = cast.entries.find((one) => one.title === "沈砚");
    expect(shen).toBeDefined();
    const text = shen!.detail.kind === "brief" ? shen!.detail.text : "";
    expect(text).toContain("称呼程录事作「程兄」（私下）");
    // 称呼不该跑到别人那一条上去。
    const other = cast.entries.find((one) => one.title !== "沈砚" && one.detail.kind === "brief");
    const otherText = other?.detail.kind === "brief" ? other.detail.text : "";
    expect(otherText).not.toContain("「程兄」");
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
});

describe("写作简报 · 文风样例", () => {
  it("挑的是离落点最近的两段已写正文", () => {
    // 光标放在第三拍里，最近的两段就是它前面那两拍（从近到远）。
    const caret = chapter3.text.indexOf("南市");
    const voice = brief(sample, C3, "t3", caret > 0 ? caret : 120).voice;
    expect(voice.entries.map((entry) => entry.title)).toEqual([
      "青绫纸 · 未拆的信",
      "青绫纸 · 雨停",
    ]);
  });

  it("当前章不够两段就一直往前找，直到凑够两段", () => {
    /*
      光标放在这一章开头：前面一拍都没有，两段都得往前借。**前一章只写了一拍**（样例书
      里 c2 就是），所以只看前一章的话这里只有一段——这一条钉的就是「一直往前找」。
    */
    const voice = brief(sample, C3, "t3", 0).voice;
    expect(voice.entries).toHaveLength(2);
    expect(voice.entries.every((entry) => entry.title.startsWith("青绫纸 · "))).toBe(false);
  });

  it("**默认不勾**——四块里唯一按整段计费的一块", () => {
    const voice = brief(sample, C3, "t3", 0).voice;
    expect(voice.entries.every((entry) => entry.included)).toBe(false);
    // 不勾就不进送出去的那一段。
    expect(sent(voice)).toBe("");
  });

  it("勾上就进，抬头说清「学笔调，别抄情节」", () => {
    const voice = brief(sample, C3, "t3", 0).voice;
    const on: ContextSection = {
      ...voice,
      entries: voice.entries.map((entry) => ({ ...entry, included: true })),
    };
    const text = sent(on);
    expect(text).toContain("【文风样例");
    expect(text).toContain("不要抄它的情节");
  });
});

describe("写作简报 · 空包与没有章的时候", () => {
  it("找不到当前章：跟着章走的那三块都空着", () => {
    /*
      **「此刻在场」不跟着章走**，它只问此刻——所以那一块照旧有内容，这是对的：作者
      还没建章的时候，「书里此刻有谁」这件事仍然成立。三块空着，那一块照常。
    */
    const [passage, beats, cast, voice] = buildWritingBrief(
      sample,
      { chapterId: "没有这一章", beatId: null },
      "t3",
    );
    expect([passage, beats, voice].map((section) => section.entries.length)).toEqual([0, 0, 0]);
    [passage, beats, voice].forEach((section) => expect(sent(section)).toBe(""));
    expect(cast.entries.length).toBeGreaterThan(0);
  });
});
