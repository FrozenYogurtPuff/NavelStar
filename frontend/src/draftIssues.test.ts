import { describe, expect, it } from "vitest";
import {
  draftIssueLine,
  draftIssueParagraph,
  draftIssuesOf,
  utf16IndexOfCodePoint,
  type DraftIssue,
} from "./draftIssues";

/**
 * 草稿检查那一份提醒（P4）。这一层只读和换算，判定一个字都不重做。
 *
 * 形状照后端真的发出来的那一份抄（`backend/agent_tools.check_draft`），不是照合同的
 * 字面想出来的：称谓那一类的 `evidence` 上还挂着 `speaker` / `addressee` / `expected` /
 * `source_card_id`，照「键恰好这些」验型会把那一整类整类丢掉，而屏幕上只是少几行。
 */

function issue(overrides: Partial<DraftIssue> = {}): DraftIssue {
  return {
    kind: "not_yet_present",
    target: { id: "k1", name: "程录事" },
    message: "此刻尚未登场",
    evidence: { text: "程录事", start: 0, end: 3 },
    ...overrides,
  };
}

describe("草稿检查 · 读出来", () => {
  it("三类都认，一条一条原样读出来", () => {
    const listed = [
      issue(),
      issue({ kind: "already_gone", message: "此刻已经退场" }),
      {
        kind: "address_mismatch",
        target: { id: "k2", name: "阿箬" },
        message: "称谓应为「阿箬」",
        // 后端这一类真的多带四格。多的键不许把这一条挡在门外。
        evidence: {
          text: "「阿箬姑娘，……」",
          start: 10,
          end: 18,
          speaker: "沈砚",
          addressee: "阿箬",
          expected: "阿箬",
          source_card_id: "k2",
        },
      },
    ];
    expect(draftIssuesOf({ text: "", draftIssues: listed })).toHaveLength(3);
    expect(draftIssuesOf({ text: "", draftIssues: listed })[2].kind).toBe("address_mismatch");
  });

  it("没有这一格、不是数组、认不出的那几种，都当没有", () => {
    // 合同：没问题时是空数组。所以「空」是正常答案，读不出来也退到同一个答案。
    expect(draftIssuesOf({ text: "" })).toEqual([]);
    expect(draftIssuesOf({ draftIssues: null })).toEqual([]);
    expect(draftIssuesOf({ draftIssues: "两条" })).toEqual([]);
    expect(draftIssuesOf(null)).toEqual([]);
    expect(draftIssuesOf({ draftIssues: [] })).toEqual([]);
  });

  it("认不出的那一条跳过，同一批里好的几条照旧显示", () => {
    // 一条坏数据把整批吞掉，屏幕上就是「这一条没有问题」——那是最糟的一种错法。
    const listed = [issue(), { kind: "不认识的类", target: {}, message: 1 }, issue()];
    expect(draftIssuesOf({ draftIssues: listed })).toHaveLength(2);
  });
});

describe("草稿检查 · 第几段", () => {
  /** 三段，一个回车一段（正文编辑器那一刀）。 */
  const TEXT = "第一段的字。\n第二段的字。\n第三段的字。";

  it("从 1 数，不从 0 数", () => {
    // 变异点：段号从 0 起——这一条红。
    expect(draftIssueParagraph(TEXT, 0)).toBe(1);
  });

  it("落在第二段里就是第 2 段", () => {
    expect(draftIssueParagraph(TEXT, TEXT.indexOf("第二段"))).toBe(2);
  });

  it("边界一：落在一段的第一个字上，算这一段", () => {
    const start = TEXT.indexOf("第三段");
    expect(draftIssueParagraph(TEXT, start)).toBe(3);
  });

  it("边界二：落在一段的最后一个字上，算这一段", () => {
    // 「第二段的字。」的最后那个句号：再往后一格就是换行了。
    const start = TEXT.indexOf("第三段") - 2;
    expect(TEXT[start]).toBe("。");
    expect(draftIssueParagraph(TEXT, start)).toBe(2);
  });

  it("空行分段的那一刀不适用：一个回车就是新的一段", () => {
    /*
      `manuscript.ts` 里另有一个 `paragraphIndexAt`（空行才分段），那是「光标落在第几段」
      报给上下文清单用的。拿它数的话，上面这段三行的续写整个算第 1 段——作者在编辑器里
      明明看到三段。这一条钉的就是「用的是哪一刀」。
    */
    expect(draftIssueParagraph(TEXT, TEXT.indexOf("第三段"))).toBe(3);
  });

  it("空白连着几行不算出一堆空段", () => {
    const text = "第一段。\n\n\n第二段。";
    expect(draftIssueParagraph(text, text.indexOf("第二段"))).toBe(2);
  });

  it("新文字整个是空白：给第 1 段，不给第 0 段", () => {
    expect(draftIssueParagraph("", 0)).toBe(1);
    expect(draftIssueParagraph("   ", 5)).toBe(1);
  });
});

describe("草稿检查 · 码点与 UTF-16", () => {
  /**
   * 后端是 Python，`start` 数的是**码点**；JS 的 `slice` 数的是 **UTF-16 码元**。
   * BMP 之外的字（网文里的生僻字、异体字）在 JS 里占两格。漏掉这一步的话，那种字
   * 后面的每一处偏移都要差，而中文常用字全在 BMP 里——**平时一直是对的**，只有作者
   * 用了生僻字那几章才错，且没有任何提示。
   */
  const RARE = "𠀀"; // U+20000，JS 里 length 是 2

  it("那个字本身就占两个码元", () => {
    // 扫空了下面几条就没有意义：先确认夹具真的是 BMP 之外的字。
    expect(RARE.length).toBe(2);
    expect([...RARE].length).toBe(1);
  });

  it("生僻字之后的偏移换算得过去", () => {
    const text = `${RARE}一二三`;
    // 码点 2 是「二」；不换算的话 JS 下标 2 指的是「一」。
    expect(utf16IndexOfCodePoint(text, 2)).toBe(3);
    expect(text.slice(utf16IndexOfCodePoint(text, 2))).toBe("二三");
  });

  it("生僻字把段号推过一整段时，段号仍然不偏", () => {
    /*
      第一段里塞四个 BMP 之外的字：码点数 5、UTF-16 数 9。第二段的第一个字在码点 6、
      UTF-16 9。不换算的话，拿 6 去切会落在第一段里，卡上就说「第 1 段」。
    */
    const text = `${RARE}${RARE}${RARE}${RARE}。\n第二段。`;
    const start = [...text].indexOf("第");
    expect(start).toBe(6);
    expect(draftIssueParagraph(text, start)).toBe(2);
  });

  it("越界的偏移落到最后一段，不抛", () => {
    expect(draftIssueParagraph("一段。\n二段。", 999)).toBe(2);
    expect(utf16IndexOfCodePoint("abc", 999)).toBe(3);
    expect(utf16IndexOfCodePoint("abc", -1)).toBe(0);
  });
});

describe("草稿检查 · 那一行字", () => {
  it("段号 + 人物名 + 那句话", () => {
    const text = "一段。\n二段，程录事在这里。";
    const one = issue({ evidence: { text: "程录事", start: text.indexOf("程录事"), end: 0 } });
    // 变异点：丢掉 `target.name`——这一条红。
    expect(draftIssueLine(one, text)).toBe("第 2 段：程录事此刻尚未登场");
  });

  it("称谓那一类照样是名字 + 那句话", () => {
    const one = issue({
      kind: "address_mismatch",
      target: { id: "k2", name: "阿箬" },
      message: "称谓应为「阿箬姑娘」",
      evidence: { text: "「阿箬，……」", start: 0, end: 6 },
    });
    expect(draftIssueLine(one, "「阿箬，你来。」")).toBe("第 1 段：阿箬称谓应为「阿箬姑娘」");
  });
});
