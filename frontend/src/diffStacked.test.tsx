import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { markClass } from "./diff";
import { LiveCharDiff } from "./variants/liveShadowUi";
import { PreviewManuscript } from "./variants/PreviewManuscript";

/**
 * 改得碎的那一句先红后绿（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」；
 * 10-07：「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）。
 *
 * 一篇五段，每一段问一件事：
 *
 * 1. 第一段拆成两段（加一处换行）——「↵」照旧：一枚绿记号，那一段照旧逐字；
 * 2. 第二段只换一个词（「下去」→「退下」）——照旧逐字；
 * 3. 第三段第一句没动、第二句是作者 09-14 那个反例（「北衙与南衙心照谁都不宣的界限」→「两衙之间谁都不提的那条线」）——只有第二句
 *    原句（红、删除线）紧跟改后那一句（绿、不划），就地在这一段里，不另起一行、中间没有间距；读屏念得出「原文」「改后」；
 * 4. 第四段纯追加一大截（加上的字过半，不先放过纯追加，判据二会把它翻成对照）——照旧逐字；
 * 5. 第五段只有一句、整句改碎——整段原文在上、改后在下，中间一道间距（按段判那时候的样子）。
 *
 * 画长字段 diff 的两处各问一遍：正文预览（`PreviewManuscript`：创作页正文、全屏单编的章纲 / 卷纲、参考资料放大全屏）和窄框
 * （`LiveCharDiff` 缺省那一支 = `ParagraphDiff`：详情那一框、设定卡描述、时间点描述、大纲总览的纲、大纲的摘要）。真浏览器里的位置在
 * e2e（`diff-stacked.spec.ts`、`diff-sentence-stack.spec.ts`）里量。
 */

const P1 = "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。";
const P1_SPLIT = "雨落到第三更才停。\n沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。";
const P2_BEFORE = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。";
const P2_AFTER = "伍长应声退下。廊下只剩雨后的滴水和远处隐约的铜铃声。";
const P3_HEAD = "巡夜司不查文官私信。";
const P3_SENTENCE_BEFORE = "这是北衙与南衙心照谁都不宣的界限。";
const P3_SENTENCE_AFTER = "这是两衙之间谁都不提的那条线。";
const P4_BEFORE = "他点头。";
const P4_AFTER = "他点头，转身走进了雨里，再也没有回头看一眼。";
/*
  ~~「夜漏尽，街使巡行。」→「夜尽时，街使巡城。」~~：作者 2026-10-14 起按半句切，逗号两边各只改一两个字、各自逐字，这一段不再整段碎。第 5 段
  问的是「整段碎就整段上下」，换成一句就是一截的写法（去掉那个逗号），照旧整句碎。
*/
const P5_BEFORE = "夜漏尽街使巡行。";
const P5_AFTER = "夜尽时街使巡城。";
const BEFORE = [P1, P2_BEFORE, P3_HEAD + P3_SENTENCE_BEFORE, P4_BEFORE, P5_BEFORE].join("\n");
const AFTER = [P1_SPLIT, P2_AFTER, P3_HEAD + P3_SENTENCE_AFTER, P4_AFTER, P5_AFTER].join("\n");

/** 不在「原文」「改后」那几块里的、某一种颜色的片段的字。 */
function inlineMarks(root: HTMLElement, kind: "added" | "removed"): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-diff="${kind}"]`))
    .filter((one) => one.closest("[data-stacked]") === null)
    .map((one) => one.textContent ?? "");
}

/** 一处画法里五段各自的样子。 */
function expectFiveParagraphs(root: HTMLElement) {
  // 整篇两处先红后绿：第三段第二句（段里那一种）、第五段（整段那一种）。
  const groups = within(root).getAllByRole("group");
  expect(groups.map((one) => [one.getAttribute("aria-label"), one.dataset.stackedScope, one.textContent])).toEqual([
    ["原文", "sentence", P3_SENTENCE_BEFORE],
    ["改后", "sentence", P3_SENTENCE_AFTER],
    ["原文", "paragraph", P5_BEFORE],
    ["改后", "paragraph", P5_AFTER],
  ]);
  const [sentenceBefore, sentenceAfter, paragraphBefore, paragraphAfter] = groups;
  // 第三段：原句紧跟改后那一句，中间什么都没有（没有间距、不另起一行）；前面紧挨着的是这一段没动的第一句。
  expect(sentenceBefore.nextElementSibling).toBe(sentenceAfter);
  expect(root.querySelectorAll("[data-stacked-gap]")).toHaveLength(1);
  expect(sentenceBefore.previousElementSibling?.textContent?.endsWith(`\n${P3_HEAD}`)).toBe(true);
  // 第五段：原文在上、紧跟着一道间距、再是改后。
  const gap = paragraphBefore.nextElementSibling as HTMLElement | null;
  expect(gap?.dataset.stackedGap).toBe("");
  expect(gap?.getAttribute("aria-hidden")).toBe("true");
  expect(gap?.nextElementSibling).toBe(paragraphAfter);
  // 红那块带删除线、绿那块不带；颜色就是逐字那一套（`markClass`），不另起一份。
  for (const before of [sentenceBefore, paragraphBefore]) {
    expect(before.dataset.diff).toBe("removed");
    expect(before.className).toBe(markClass("removed"));
    expect(before).toHaveClass("line-through");
  }
  for (const after of [sentenceAfter, paragraphAfter]) {
    expect(after.dataset.diff).toBe("added");
    expect(after.className).toBe(markClass("added"));
    expect(after).not.toHaveClass("line-through");
  }

  // 第二段：只换一个词，照旧逐字。
  expect(inlineMarks(root, "removed")).toEqual(["去"]);
  // 第一段那一处换行、第二段那个词、第四段加上的那一截：都是逐字的绿。
  const added = inlineMarks(root, "added");
  expect(added).toContain("退");
  expect(added.some((text) => text.startsWith("，转身走进了雨里"))).toBe(true);
  // 「↵」照旧：第一段拆成两段，一枚绿记号，在逐字那一段里。
  const marks = root.querySelectorAll('[data-newline="added"]');
  expect(marks).toHaveLength(1);
  expect(marks[0].closest("[data-stacked]")).toBeNull();
  // 第四段纯追加：不进先红后绿那几块。
  expect(root.textContent).toContain(P4_AFTER);
  expect(groups.some((one) => one.textContent?.includes(P4_BEFORE))).toBe(false);
}

describe("正文预览：改得碎的那一句先红后绿，整段都碎才上下两段，别的逐字", () => {
  it("五段各是各的样子", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} />);
    expectFiveParagraphs(within(view.container).getByRole("article", { name: "正文预览" }));
  });

  it("整段那一种原文与改后之间那道间距就是正文的段距（同一份 `--paragraph-gap`）", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} />);
    const article = within(view.container).getByRole("article", { name: "正文预览" });
    expect(article.style.getPropertyValue("--paragraph-gap")).toMatch(/^\d+px$/);
    expect(article.querySelector<HTMLElement>("[data-stacked-gap]")?.style.height).toBe("var(--paragraph-gap)");
  });

  it("已应用的那一条画淡一档：原文、改后几块一起淡", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} faint />);
    const article = within(view.container).getByRole("article", { name: "正文预览" });
    for (const one of within(article).getAllByRole("group", { name: "原文" })) expect(one.className).toBe(markClass("removed", true));
    for (const one of within(article).getAllByRole("group", { name: "改后" })) expect(one.className).toBe(markClass("added", true));
  });
});

describe("窄框（LiveCharDiff）：同一套按段、按句排", () => {
  it("五段各是各的样子", () => {
    const { container } = render(
      <div className="whitespace-pre-wrap">
        <LiveCharDiff before={BEFORE} after={AFTER} />
      </div>,
    );
    expectFiveParagraphs(container);
  });

  it("一行的格（oneLine）只画逐字：一行字长不到要上下对照，行上那几格外面是 line-clamp-1", () => {
    const { container } = render(<LiveCharDiff before={P3_SENTENCE_BEFORE} after={P3_SENTENCE_AFTER} oneLine />);
    expect(within(container).queryAllByRole("group")).toHaveLength(0);
    expect(Array.from(container.querySelectorAll('[data-diff="removed"]')).map((one) => one.textContent)).toEqual([
      "北衙与南",
      "心照",
      "宣",
      "界限",
    ]);
  });
});
