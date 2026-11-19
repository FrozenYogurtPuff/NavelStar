import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端读的是同一个文件
// （`?raw` 而非 JSON import，同 `contextList.golden.test.ts`）。
import rawContract from "../../contracts/manuscript-paragraph-cases.json?raw";
import type { ChangeItemView } from "./api/writes";
import { manuscriptParagraphRanges } from "./manuscript";
import {
  assess,
  landParagraphs,
  paragraphReplacement,
  paragraphTarget,
  paragraphTargetLabel,
  textPlacement,
  type WorkText,
} from "./changeList";

/**
 * 改正文按段落定位（T4-b，设计见
 * `.trellis/tasks/09-18-ai-tools-rework/design-t4-paragraph-addressing.md`）。
 *
 * 老写法是抄一段原文当锚点；新写法说段号。这一份问的是**采纳那一侧**：段号切对了没有、
 * 采纳当下还核不核校验头、越界怎么办、老条目有没有被带跑。
 *
 * 段号**从 1 起**，分段规则是一个回车一段（`manuscriptParagraphRanges`）。
 */

/** 四段，各自开头都不一样，好认。 */
const CHAPTER = "第一段的字。\n第二段的字。\n第三段的字。\n第四段的字。";

function work(text = CHAPTER): WorkText {
  return {
    chapters: { c1: text },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

function item(
  target: Record<string, unknown>,
  overrides: Partial<ChangeItemView> = {},
): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", ...target },
    payload: { text: "换上去的字。" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: CHAPTER },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 采纳之后那一章长什么样。判定不给 `apply` 就回 `null`。 */
function applied(one: ChangeItemView, on = work()): string | null {
  const verdict = assess(one, on);
  const apply =
    verdict.outcome === "ready" || verdict.outcome === "drifted" ? verdict.apply : null;
  return apply !== null && apply.to === "chapter" ? apply.text : null;
}

describe("按段号定位 · 分段规则两边是同一刀（跨层合同）", () => {
  /*
    `contracts/manuscript-paragraph-cases.json` 是 be 交的跨层合同：分段规则、段号从 1 起、
    以及五条用例。两边照同一份切，段号才指得是同一段——切法差一条空行，「第 5 段」在两边
    就是两段不同的字，而谁都不会报错。

    读的是**仓库根那一份合同正文**，不是抄一份进来（同 `contextList.golden.test.ts`）。
  */
  const contract = JSON.parse(rawContract) as {
    headLength: number;
    cases: { id: string; text: string; paragraphs: string[] }[];
  };

  it("用例表不是空的", () => {
    // 合同读不进来或被清空时，下面那条 `it.each` 一条都不跑，而整个文件仍然是绿的。
    expect(contract.cases.length).toBeGreaterThan(0);
  });

  it.each(contract.cases.map((one) => [one.id, one] as const))(
    "分段 · %s",
    (_id, one) => {
      const got = manuscriptParagraphRanges(one.text).map((range) =>
        one.text.slice(range.from, range.to),
      );
      expect(got).toEqual(one.paragraphs);
    },
  );

  it("校验头是**那一段**开头的前几个字，比的是前缀不是整段", () => {
    /*
      长度由后端定（合同里那一格，今天 12）。这一侧**不假设它是多少**——只问「那一段是
      不是以 `head` 开头」，所以合同改长度这一侧不用动。

      这一条要有意义，那一段得比 `headLength` 长：一段只有七个字的话，「截到 12 个字」
      和「整段」是同一个串，前缀比和整段比就分不开了。
    */
    expect(contract.headLength).toBeGreaterThan(0);
    const long = `${"很长的一段".repeat(6)}。\n第二段的字。`;
    const first = long.split("\n")[0];
    expect([...first].length).toBeGreaterThan(contract.headLength);

    const head = [...first].slice(0, contract.headLength).join("");
    const one = item({ replace_from: 1, replace_to: 1, head, anchor: "" });
    expect(assess(one, work(long)).outcome).toBe("ready");

    // 同样长度、但不是这一段开头的那一串：对不上。
    const wrong = [...first].slice(1, contract.headLength + 1).join("");
    expect(
      assess(item({ replace_from: 1, replace_to: 1, head: wrong, anchor: "" }), work(long)).outcome,
    ).toBe("drifted");
  });
});

describe("按段号定位 · 三种写法切对了", () => {
  it("替换第 2–3 段：换掉的正是那两段，别的一个字没动", () => {
    const one = item({ replace_from: 2, replace_to: 3, head: "第二段", anchor: "" });
    expect(assess(one, work()).outcome).toBe("ready");
    expect(applied(one)).toBe("第一段的字。\n换上去的字。\n第四段的字。");
  });

  it("替换第 1 段：一段也是闭区间的两头同号", () => {
    const one = item({ replace_from: 1, replace_to: 1, head: "第一段", anchor: "" });
    expect(applied(one)).toBe("换上去的字。\n第二段的字。\n第三段的字。\n第四段的字。");
  });

  it("在第 2 段后插入：新的一段排在第 2 段和第 3 段之间，自带换行", () => {
    /*
      不补那个换行的话，插进去的字会和第 3 段黏成同一段，此后作者数的段全错一位——
      而屏幕上只是「那一段变长了」，看不出插错了地方。
    */
    const one = item(
      { after_paragraph: 2, head: "第二段", anchor: "" },
      { kind: "text.insert" },
    );
    expect(applied(one)).toBe(
      "第一段的字。\n第二段的字。\n换上去的字。\n第三段的字。\n第四段的字。",
    );
  });

  it("在第 0 段后插入 = 插在全章最前，那一档不核校验头（没有「那一段」可核）", () => {
    const one = item(
      { after_paragraph: 0, head: "", anchor: "" },
      { kind: "text.insert" },
    );
    expect(assess(one, work()).outcome).toBe("ready");
    expect(applied(one)).toBe("换上去的字。\n" + CHAPTER);
  });

  it("删除第 2–3 段：那两段连着的换行一起吃掉，不留空段", () => {
    // 只删字不删换行，章里会留下一个空段，而作者说的是「删掉这几段」。
    const one = item({ delete_from: 2, delete_to: 3, head: "第二段", anchor: "" });
    expect(applied(one)).toBe("第一段的字。\n第四段的字。");
  });

  it("删除最后一段：后面没有换行可吃，连着前面那一处接缝一起删，章尾不多一个换行", () => {
    // ~~也不该多吃前面那个~~（章尾留下「第三段的字。\n」）：DELBLANK 起删最后一段从上一段末尾删起（`deletedSpan` 第 2 条）。
    const one = item({ delete_from: 4, delete_to: 4, head: "第四段", anchor: "" });
    expect(applied(one)).toBe("第一段的字。\n第二段的字。\n第三段的字。");
  });
});

describe("删段连着一处接缝：删完还是这一章原来的样子（DELBLANK，作者 11-19「看这一章原来的样子」）", () => {
  /*
    `deletedSpan` 那三条：后面还有段删到下一段开头；删的是最后一段从上一段末尾删起、章尾原来有的照留；整章删光同从前。
    ~~只连着后面那一个换行一起删~~：段间空一行的章删中间一段留两个空行、删第一段章首留空行、删最后一段章尾留空行。
    后端叠待定提议那一份（`agent_tools._deleted_span`）对拍 `contracts/paragraph-overlay-golden.json` 的 seam/ 那几条。
  */
  const [A, B, C] = ["甲段的字。", "乙段的字。", "丙段的字。"];
  const spaced = `${A}\n\n${B}\n\n${C}`;
  const del = (from: number, to: number, head: string, extra: Record<string, unknown> = {}) =>
    item({ delete_from: from, delete_to: to, head, anchor: "", ...extra });

  it.each([
    { name: "段间空一行，删中间一段（~~留两个空行~~）", text: spaced, from: 2, to: 2, head: "乙段", expected: `${A}\n\n${C}` },
    { name: "段间空一行，删第一段（~~章首留一个空行~~）", text: spaced, from: 1, to: 1, head: "甲段", expected: `${B}\n\n${C}` },
    { name: "段间空一行，删最后一段（~~章尾留空行~~）", text: spaced, from: 3, to: 3, head: "丙段", expected: `${A}\n\n${B}` },
    { name: "段间空一行，删第 2–3 段（删到最后）", text: spaced, from: 2, to: 3, head: "乙段", expected: A },
    { name: "段间空一行，整章删光（同从前）", text: spaced, from: 1, to: 3, head: "甲段", expected: "" },
    { name: "段间空两行，删中间一段（~~那一处成了四个空行~~）", text: `${A}\n\n\n${B}\n\n\n${C}`, from: 2, to: 2, head: "乙段", expected: `${A}\n\n\n${C}` },
    { name: "段间空两行，删最后一段", text: `${A}\n\n\n${B}\n\n\n${C}`, from: 3, to: 3, head: "丙段", expected: `${A}\n\n\n${B}` },
    { name: "段间不空行，删中间一段（同从前）", text: `${A}\n${B}\n${C}`, from: 2, to: 2, head: "乙段", expected: `${A}\n${C}` },
    { name: "段间不空行，删第一段（同从前）", text: `${A}\n${B}\n${C}`, from: 1, to: 1, head: "甲段", expected: `${B}\n${C}` },
    { name: "段间不空行，删最后一段（~~章尾多一个换行~~）", text: `${A}\n${B}\n${C}`, from: 3, to: 3, head: "丙段", expected: `${A}\n${B}` },
    { name: "混着的章删中间一段：留它和前一段之间那一处接缝", text: `${A}\n${B}\n\n${C}`, from: 2, to: 2, head: "乙段", expected: `${A}\n${C}` },
    { name: "章尾本来有一个换行，删最后一段：章尾那个照留", text: `${spaced}\n`, from: 3, to: 3, head: "丙段", expected: `${A}\n\n${B}\n` },
    { name: "章首本来有一个换行，删第一段：章首那个照留", text: `\n${spaced}`, from: 1, to: 1, head: "甲段", expected: `\n${B}\n\n${C}` },
    { name: "只有空格、制表符的空行也算接缝", text: `${A}\n \t\n${B}\n \t\n${C}`, from: 2, to: 2, head: "乙段", expected: `${A}\n \t\n${C}` },
  ])("$name", ({ text, from, to, head, expected }) => {
    expect(applied(del(from, to, head), work(text))).toBe(expected);
  });

  it("记着那几段原文、原样对上（`landByTexts` 第一支）：照段号落，连着一处接缝", () => {
    const one = del(2, 2, "乙段", { paragraph_texts: [B] });
    expect(assess(one, work(spaced)).outcome).toBe("ready");
    expect(applied(one, work(spaced))).toBe(`${A}\n\n${C}`);
  });

  it("前面多了一段（作者在提议之后加的）：找回原来那一段（「覆盖应用」），删它连着一处接缝", () => {
    const now = `新加的一段。\n\n${spaced}`;
    const one = del(2, 2, "乙段", { paragraph_texts: [B] });
    expect(assess(one, work(now)).outcome).toBe("drifted");
    expect(applied(one, work(now))).toBe(`新加的一段。\n\n${A}\n\n${C}`);
  });

  it("最后一段在提议之后改过（「覆盖应用」照段号落）：从上一段末尾删起，章尾不留空行", () => {
    const now = `${A}\n\n${B}\n\n丙段作者后来改过。`;
    const one = del(3, 3, "丙段", { paragraph_texts: [C] });
    expect(assess(one, work(now)).outcome).toBe("drifted");
    expect(applied(one, work(now))).toBe(`${A}\n\n${B}`);
  });

  it("live 画的那一截和采纳改的那一截是同一对数（删第一段 / 中间一段 / 最后一段）", () => {
    // 接缝算进 `[start, end)`，不在采纳那一侧另外吃：两处各吃一次就会差一个换行（真出过：live 画的少一个）。
    for (const [from, head] of [
      [1, "甲段"],
      [2, "乙段"],
      [3, "丙段"],
    ] as const) {
      const one = del(from, from, head);
      const placed = textPlacement(one, work(spaced));
      const verdict = assess(one, work(spaced));
      if (placed?.at !== "found" || verdict.outcome !== "ready" || verdict.apply.to !== "chapter") throw new Error(`删第 ${from} 段切不出来`);
      expect(verdict.apply.edits).toEqual([{ start: placed.start, end: placed.end, text: "" }]);
      expect(spaced.slice(0, placed.start) + placed.text + spaced.slice(placed.end)).toBe(verdict.apply.text);
    }
  });
});

describe("按段号定位 · 采纳那一刻仍然核对", () => {
  it("校验头对不上 → 落「原文已变」，作品一个字不改", () => {
    /*
      后端在记进清单**之前**已经核过一次（设计 §3）。那一次替代不了这一次：提议记下来
      之后作者可能又改了正文，而他点采纳可能是半小时以后。

      变异点（派工第 2 刀）：这一侧不再核校验头——它会照旧 `ready`，把作者新写的那一段
      顶掉，而屏幕上看着像成功了。
    */
    const changed = work("第一段的字。\n作者后来重写了这一段。\n第三段的字。\n第四段的字。");
    const one = item({ replace_from: 2, replace_to: 2, head: "第二段", anchor: "" });

    const verdict = assess(one, changed);
    expect(verdict.outcome).toBe("drifted");
    expect(applied(one, changed)).toBeNull();
  });

  it("校验头只对上第一个字不算数", () => {
    // 变异点（派工第 3 刀）：只比第一个字——「第二段」和「第九段」都以「第」开头，
    // 那一刀之后这一条会变成 `ready`。
    const changed = work("第一段的字。\n第九段的字。\n第三段的字。\n第四段的字。");
    const one = item({ replace_from: 2, replace_to: 2, head: "第二段", anchor: "" });
    expect(assess(one, changed).outcome).toBe("drifted");
  });

  it("校验头缺了也算核不了：不许说 ready", () => {
    const one = item({ replace_from: 2, replace_to: 2, anchor: "" });
    expect(assess(one, work()).outcome).toBe("drifted");
  });
});

describe("按段号定位 · 越界", () => {
  it("段号超出这一章的段数 → 落「原文已变」，不截断到最后一段", () => {
    /*
      变异点（派工第 4 刀）：越界截到最后一段——那样改掉的是另一段字，而屏幕上看着像
      成功了。这一条断的是「没有 apply」，不是「没崩」。
    */
    const one = item({ replace_from: 9, replace_to: 9, head: "第九段", anchor: "" });
    expect(assess(one, work()).outcome).toBe("drifted");
    expect(applied(one)).toBeNull();
  });

  it("越界那一条**只能靠范围拦住**：校验头恰好对得上最后一段，也不许截过去", () => {
    /*
      上一条其实拦不住「截断到最后一段」那一刀——`head` 是「第九段」，截过去之后和第 4
      段对不上，是**校验头**把它挡下的，范围检查根本没出手（实测：那一刀下上一条照样绿）。

      这一条把校验头设成第 4 段的开头：截过去就「对上了」，于是只剩范围检查能拦。变异
      （派工第 4 刀）之后这一条当场红。
    */
    const one = item({ replace_from: 9, replace_to: 9, head: "第四段", anchor: "" });
    expect(assess(one, work()).outcome).toBe("drifted");
    expect(applied(one)).toBeNull();
  });

  it("倒着写（from > to）同样算越界", () => {
    const one = item({ replace_from: 3, replace_to: 2, head: "第三段", anchor: "" });
    expect(assess(one, work()).outcome).toBe("drifted");
    expect(applied(one)).toBeNull();
  });

  it("段号从 1 起：第 1 段指的是头一段，不是第二段", () => {
    // 变异点（派工第 1 刀）：段号从 0 起——第 1 段会切成「第二段的字。」，
    // 而校验头「第一段」对不上，这一条当场红。
    const one = item({ replace_from: 1, replace_to: 1, head: "第一段", anchor: "" });
    expect(assess(one, work()).outcome).toBe("ready");
    expect(applied(one)?.startsWith("换上去的字。")).toBe(true);
  });

  it("越界不抛", () => {
    const wild = item({ replace_from: 0, replace_to: 0, head: "第一段", anchor: "" });
    expect(() => assess(wild, work())).not.toThrow();
    expect(assess(wild, work()).outcome).toBe("drifted");
  });
});

describe("按段号定位 · 落点这一层（live 与卡共用）", () => {
  it("`textPlacement` 也按段号切，切出来的正是那几段", () => {
    /*
      「一条正文提议指着哪儿」全仓只许有一份说法：live 那一层只调 `textPlacement`、自己
      一格 `target` 都不碰。它要是没跟着走段号，live 画的位置和采纳改的位置就会分家。

      变异点（派工第 5 刀）：有段号时仍然走 `anchor`——`anchor` 是空串，那一支会把它当成
      认不出来的一条（或者对 insert 落到章末），这一条红。
    */
    const one = item({ replace_from: 2, replace_to: 3, head: "第二段", anchor: "" });
    const placed = textPlacement(one, work());
    expect(placed?.at).toBe("found");
    if (placed?.at !== "found") throw new Error("切不出来");
    expect(CHAPTER.slice(placed.start, placed.end)).toBe("第二段的字。\n第三段的字。");
  });

  it("落点那一层**逐格等于** `landParagraphs` 说的那一份，不是另算一遍", () => {
    /*
      `vi.mock` 在这里**观察不到**：`textPlacement` 调 `landParagraphs` 是
      `changeList.ts` 模块**内部**的调用，走的是本地绑定，模块级替身拦不住它——试过，
      把 `landParagraphs` 包成 `vi.fn` 再断「被调过」，一次都不会被调到，那种探针在这里
      造不出来（证据与结论写进了 T4-c 的收尾）。

      退而求其次，钉**逐格相等**：`textPlacement` 交出来的 `[start, end)` 和顶上去的字，
      必须和 `landParagraphs` / `paragraphReplacement` 各自算出来的一模一样。它比模块探针
      弱——逐字抄一份一样的实现能骗过它——但抄歪一格（漏掉吃换行、漏掉补换行、漏掉核
      校验头）当场就红，而那正是真会发生的那几种。
    */
    const cases: { target: Record<string, unknown>; kind: string }[] = [
      { target: { replace_from: 2, replace_to: 3, head: "第二段" }, kind: "text.replace" },
      { target: { after_paragraph: 2, head: "第二段" }, kind: "text.insert" },
      { target: { after_paragraph: 0, head: "" }, kind: "text.insert" },
      { target: { delete_from: 2, delete_to: 3, head: "第二段" }, kind: "text.replace" },
    ];
    for (const one of cases) {
      const view = item({ ...one.target, anchor: "" }, { kind: one.kind });
      const span = paragraphTarget(view.target as Record<string, unknown>)!;
      const landed = landParagraphs(CHAPTER, span, (one.target["head"] as string) ?? null);
      expect(landed.at, JSON.stringify(one.target)).toBe("found");
      if (landed.at !== "found") continue;

      const placed = textPlacement(view, work());
      expect(placed, JSON.stringify(one.target)).toEqual({
        at: "found",
        chapterId: "c1",
        start: landed.start,
        end: landed.end,
        text: paragraphReplacement(span, "换上去的字。"),
      });
    }
  });

  it("校验头对不上 / 越界，落点这一层分成两支各说各的（T4-c 要用）", () => {
    /*
      ~~两种都回 `no-anchor`~~：那样 live 那一层只能退回一句笼统的话。分开之后它说得出
      「第 2 段现在的开头和提议里记的对不上」和「这一章只有 4 段」——而这一层照旧不碰
      `target`，靠的就是这两支递出去的数。
    */
    const changed = work("第一段的字。\n换过了。\n第三段的字。\n第四段的字。");
    const moved = textPlacement(
      item({ replace_from: 2, replace_to: 2, head: "第二段", anchor: "" }),
      changed,
    );
    expect(moved?.at).toBe("head-mismatch");
    expect(moved?.at === "head-mismatch" && moved.paragraph).toBe(2);

    const over = textPlacement(
      item({ replace_from: 9, replace_to: 9, head: "第九段", anchor: "" }),
      work(),
    );
    expect(over?.at).toBe("out-of-range");
    expect(over?.at === "out-of-range" && over.count).toBe(4);
  });
});

describe("按段号定位 · 老条目一个字不变", () => {
  it("只有 anchor 的那一条照旧走老路", () => {
    const one = item({ anchor: "第三段的字。" });
    expect(assess(one, work()).outcome).toBe("ready");
    expect(applied(one)).toBe("第一段的字。\n第二段的字。\n换上去的字。\n第四段的字。");
  });

  it("老的 text.insert 照旧追加到章末", () => {
    const one = item({ anchor: "" }, { kind: "text.insert" });
    expect(applied(one)).toBe(CHAPTER + "换上去的字。");
  });

  it("老条目的锚点在本章有好几处，照旧是「目标不止一处」", () => {
    const repeated = work("同一句。\n同一句。");
    const one = item(
      { anchor: "同一句。" },
      { base: { exists: true, chapter_id: "c1", text: "同一句。\n同一句。" } },
    );
    expect(assess(one, repeated).outcome).toBe("ambiguous");
  });
});

describe("按段号定位 · 卡上那一句话", () => {
  it("替换：一段说「第 5 段」，几段说「第 5–7 段」", () => {
    expect(paragraphTargetLabel(item({ replace_from: 5, replace_to: 7, anchor: "" }))).toBe(
      "替换第 5–7 段",
    );
    expect(paragraphTargetLabel(item({ replace_from: 5, replace_to: 5, anchor: "" }))).toBe(
      "替换第 5 段",
    );
  });

  it("插入：说「在第 3 段后插入」；第 0 段说「插在全章最前」", () => {
    expect(paragraphTargetLabel(item({ after_paragraph: 3, anchor: "" }))).toBe(
      "在第 3 段后插入",
    );
    expect(paragraphTargetLabel(item({ after_paragraph: 0, anchor: "" }))).toBe("插在全章最前");
  });

  it("删除：说「删除第 9 段」", () => {
    expect(paragraphTargetLabel(item({ delete_from: 9, delete_to: 9, anchor: "" }))).toBe(
      "删除第 9 段",
    );
  });

  it("老条目没有这一句", () => {
    expect(paragraphTargetLabel(item({ anchor: "第三段的字。" }))).toBeNull();
  });
});
