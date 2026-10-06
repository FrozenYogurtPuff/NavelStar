import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { markClass } from "./diff";
import { LiveCharDiff } from "./variants/liveShadowUi";
import { PreviewManuscript } from "./variants/PreviewManuscript";

/**
 * 改得碎的那一段整段先红后绿（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」）。
 *
 * 一篇四段，每一段问一件事：
 *
 * 1. 第一段拆成两段（加一处换行）——「↵」照旧：一枚绿记号，那一段照旧逐字；
 * 2. 第二段只换一个词（「下去」→「退下」）——照旧逐字；
 * 3. 第三段是作者 09-14 那个反例（「北衙与南衙心照谁都不宣的界限」→「两衙之间谁都不提的那条线」）——整段原文（红、删除线）在上、
 *    改后（绿、不划）在下，中间一道间距，读屏念得出「原文」「改后」；
 * 4. 第四段纯追加一大截（加上的字过半，不先放过纯追加，判据二会把它翻成对照）——照旧逐字。
 *
 * 画长字段 diff 的两处各问一遍：正文预览（`PreviewManuscript`：创作页正文、全屏单编的章纲 / 卷纲、参考资料放大全屏）和窄框
 * （`LiveCharDiff` 缺省那一支 = `ParagraphDiff`：详情那一框、设定卡描述、时间点描述、大纲总览的纲、大纲的摘要）。真浏览器里的上下
 * 位置在 e2e（`diff-stacked.spec.ts`）里量。
 */

const P1 = "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。";
const P1_SPLIT = "雨落到第三更才停。\n沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。";
const P2_BEFORE = "伍长应声下去。廊下只剩雨后的滴水和远处隐约的铜铃声。";
const P2_AFTER = "伍长应声退下。廊下只剩雨后的滴水和远处隐约的铜铃声。";
const P3_BEFORE = "巡夜司不查文官私信。这是北衙与南衙心照谁都不宣的界限。";
const P3_AFTER = "巡夜司不查文官私信。这是两衙之间谁都不提的那条线。";
const P4_BEFORE = "他点头。";
const P4_AFTER = "他点头，转身走进了雨里，再也没有回头看一眼。";
const BEFORE = [P1, P2_BEFORE, P3_BEFORE, P4_BEFORE].join("\n");
const AFTER = [P1_SPLIT, P2_AFTER, P3_AFTER, P4_AFTER].join("\n");

/** 不在「原文」「改后」那两块里的、某一种颜色的片段的字。 */
function inlineMarks(root: HTMLElement, kind: "added" | "removed"): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-diff="${kind}"]`))
    .filter((one) => one.closest("[data-stacked]") === null)
    .map((one) => one.textContent ?? "");
}

/** 一处画法里四段各自的样子。 */
function expectFourParagraphs(root: HTMLElement) {
  // 第三段：原文、改后各一整块，原文在上、紧跟着一道间距、再是改后；整篇就这一段是对照。
  const groups = within(root).getAllByRole("group");
  expect(groups).toHaveLength(2);
  const before = within(root).getByRole("group", { name: "原文" });
  const after = within(root).getByRole("group", { name: "改后" });
  expect(before.textContent).toBe(P3_BEFORE);
  expect(after.textContent).toBe(P3_AFTER);
  expect(before.dataset.diff).toBe("removed");
  expect(after.dataset.diff).toBe("added");
  expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const gap = before.nextElementSibling as HTMLElement | null;
  expect(gap?.dataset.stackedGap).toBe("");
  expect(gap?.getAttribute("aria-hidden")).toBe("true");
  expect(gap?.nextElementSibling).toBe(after);
  // 红那段带删除线、绿那段不带；颜色就是逐字那一套（`markClass`），不另起一份。
  expect(before.className).toBe(markClass("removed"));
  expect(after.className).toBe(markClass("added"));
  expect(before).toHaveClass("line-through");
  expect(after).not.toHaveClass("line-through");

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
  // 第四段纯追加：不进对照（原文那一块只有第三段）。
  expect(root.textContent).toContain(P4_AFTER);
  expect(before.textContent).not.toContain(P4_BEFORE);
}

describe("正文预览：改得碎的那一段先红后绿，别的段逐字", () => {
  it("四段各是各的样子", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} />);
    expectFourParagraphs(within(view.container).getByRole("article", { name: "正文预览" }));
  });

  it("原文与改后之间那道间距就是正文的段距（同一份 `--paragraph-gap`）", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} />);
    const article = within(view.container).getByRole("article", { name: "正文预览" });
    expect(article.style.getPropertyValue("--paragraph-gap")).toMatch(/^\d+px$/);
    expect(article.querySelector<HTMLElement>("[data-stacked-gap]")?.style.height).toBe("var(--paragraph-gap)");
  });

  it("已应用的那一条画淡一档：原文、改后两块一起淡", () => {
    const view = render(<PreviewManuscript before={BEFORE} after={AFTER} faint />);
    const article = within(view.container).getByRole("article", { name: "正文预览" });
    expect(within(article).getByRole("group", { name: "原文" }).className).toBe(markClass("removed", true));
    expect(within(article).getByRole("group", { name: "改后" }).className).toBe(markClass("added", true));
  });
});

describe("窄框（LiveCharDiff）：同一套按段排", () => {
  it("四段各是各的样子", () => {
    const { container } = render(
      <div className="whitespace-pre-wrap">
        <LiveCharDiff before={BEFORE} after={AFTER} />
      </div>,
    );
    expectFourParagraphs(container);
  });

  it("一行的格（oneLine）只画逐字：一行字长不到要上下对照，行上那几格外面是 line-clamp-1", () => {
    const { container } = render(<LiveCharDiff before={P3_BEFORE} after={P3_AFTER} oneLine />);
    expect(within(container).queryAllByRole("group")).toHaveLength(0);
    expect(Array.from(container.querySelectorAll('[data-diff="removed"]')).map((one) => one.textContent)).toEqual([
      "北衙与南",
      "心照",
      "宣",
      "界限",
    ]);
  });
});
