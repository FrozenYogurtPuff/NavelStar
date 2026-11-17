import { fireEvent, render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { cardLayout, diffParagraphs, diffText, markClass } from "../diff";
import { TextChange } from "./changeText";
import { CardPeek } from "./proposalFaces";

/**
 * 协作栏改动卡也按句判（CONTROL 10-07，接作者那一句：「只有一小块改得很碎 可以这一小块（如当前句）先红后绿。」）。
 *
 * ~~卡对整条改动判一次~~：一长段里只有一句改得碎，几处改动挤在一起，整条翻成了上下对照（`diff-sentence-stack` 那一单截图里右栏那张卡）。
 * 现在缺省（自动）那一档和改动预览同一份（`diffParagraphs` / `laidParts`）；「逐字 / 对照」手动切换照旧两档、语义不变——点了就是整条。
 *
 * 一段四句：第一句没动、第二句只换一个词（「下去」→「退下」）、第三句是作者 09-14 那个反例改碎了、第四句没动。
 */
const CALM = "雨落到第三更才停。";
const ONE_WORD = ["伍长应声下去。", "伍长应声退下。"] as const;
const BROKEN = ["这是北衙与南衙心照谁都不宣的界限。", "这是两衙之间谁都不提的那条线。"] as const;
const TAIL = "他点头，转身走进了雨里。";
const BEFORE = [CALM, ONE_WORD[0], BROKEN[0], TAIL].join("");
const AFTER = [CALM, ONE_WORD[1], BROKEN[1], TAIL].join("");

const pressed = (root: HTMLElement) =>
  within(within(root).getByRole("group", { name: "显示方式" })).getByRole("button", { pressed: true }).textContent;
/** 不在先红后绿那两块里的、某一种颜色的片段。 */
const inlineMarks = (root: HTMLElement, kind: "removed" | "added") =>
  [...root.querySelectorAll<HTMLElement>(kind === "removed" ? ".line-through" : '[class~="bg-(color:--c-dff0e2)"]')]
    .filter((one) => one.closest("[data-stacked]") === null)
    .map((one) => one.textContent);

describe("改动卡缺省（自动）那一档：按段、按句排", () => {
  it("只一句碎：只那一句原句紧跟改后（先红后绿、就地在段里），别的逐字；「显示方式」亮「逐字」", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-auto" />);
    const groups = within(container).getAllByRole("group").filter((one) => one.dataset.stacked !== undefined);
    expect(groups.map((one) => [one.getAttribute("aria-label"), one.dataset.stackedScope, one.textContent])).toEqual([
      ["原文", "sentence", BROKEN[0]],
      ["改后", "sentence", BROKEN[1]],
    ]);
    const [before, after] = groups;
    // 原句紧跟改后，中间没有间距；红的划线、绿的不划，颜色就是逐字那一套（`markClass`）。
    expect(before.nextElementSibling).toBe(after);
    expect(container.querySelector("[data-stacked-gap]")).toBeNull();
    expect(before.className).toBe(markClass("removed"));
    expect(after.className).toBe(markClass("added"));
    // 第二句那个词照旧逐字；不是整条对照（没有「原文」「修改后」那两行小字）。
    expect(inlineMarks(container, "removed")).toEqual(["去"]);
    expect(inlineMarks(container, "added")).toEqual(["退"]);
    expect(within(container).queryByText("原文")).toBeNull();
    expect(within(container).queryByText("修改后")).toBeNull();
    expect(pressed(container)).toBe("逐字");
  });

  it("每一句都碎（一句一段、整句改碎）：照旧整条上下对照，亮「对照」", () => {
    const { container } = render(<TextChange before={BROKEN[0]} after={BROKEN[1]} layoutKey="sentence-whole" />);
    expect(pressed(container)).toBe("对照");
    expect(within(container).getByText("原文")).toBeInTheDocument();
    expect(within(container).getByText("修改后")).toBeInTheDocument();
    expect(container.querySelector("[data-stacked]")).toBeNull();
  });

  it("两段：一段整段重写、一段只一句碎——那一段照旧上下、这一段只那一句就地先红后绿，亮「逐字」，不翻成整条对照", () => {
    // 整段重写那一段：三句都改碎（同 `diff-sentence-stack.spec.ts` 第 3 条）。卡上只要有一段不是整段碎，缺省就照段里按句画：
    // ~~有一段整段碎就整张卡画成「对照」~~——那样另一段只改了一个词也看不出是哪个字（CONTROL 那一刀：`cardLayout` 的 every 换成 some）。
    const letter = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";
    /*
      ~~「……外头仿得再真，……他原不该识得，……」~~：作者 2026-10-14 起按半句切，那两截各只改一两个字、逐字了，这一段不再整段碎。这一条问的是
      「一段整段碎、另一段只一句碎」，把那两截改成也碎的（同 `diff-sentence-stack.spec.ts` 第 3 条）。
    */
    const letterAfter = "信封用的是陈年青绫笺。此纸唯北衙内库所藏，坊间纵有赝品，颜色总差一层。按说他无从知晓，偏偏三年前在北衙誊档时碰过同一批。";
    const before = `${letter}\n${BEFORE}`;
    const after = `${letterAfter}\n${AFTER}`;
    expect(diffParagraphs(diffText(before, after)).map((one) => one.layout)).toEqual(["stacked", "inline"]);
    expect(cardLayout(diffParagraphs(diffText(before, after)))).toBe("inline");

    const { container } = render(<TextChange before={before} after={after} layoutKey="sentence-two-paragraphs" />);
    expect(pressed(container)).toBe("逐字");
    expect(within(container).queryByText("原文")).toBeNull();
    expect(within(container).queryByText("修改后")).toBeNull();
    const groups = [...container.querySelectorAll<HTMLElement>("[data-stacked]")];
    expect(groups.map((one) => [one.getAttribute("aria-label"), one.dataset.stackedScope, one.textContent])).toEqual([
      ["原文", "paragraph", letter],
      ["改后", "paragraph", letterAfter],
      ["原文", "sentence", BROKEN[0]],
      ["改后", "sentence", BROKEN[1]],
    ]);
    // 整段那一种原文、改后之间一道间距；段里那一句原句紧跟改后。
    expect(groups[0].nextElementSibling?.hasAttribute("data-stacked-gap")).toBe(true);
    expect(container.querySelectorAll("[data-stacked-gap]")).toHaveLength(1);
    expect(groups[2].nextElementSibling).toBe(groups[3]);
    // 这一段那个词照旧逐字：删的「去」、加的「退」在那几块外面。
    expect(inlineMarks(container, "removed")).toEqual(["去"]);
    expect(inlineMarks(container, "added")).toEqual(["退"]);
  });

  it("已处理那张卡压暗：先红后绿那两块也走淡那一档", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-faint" faint />);
    expect(container.querySelector('[data-stacked="before"]')?.className).toBe(markClass("removed", true));
    expect(container.querySelector('[data-stacked="after"]')?.className).toBe(markClass("added", true));
  });
});

describe("「逐字 / 对照」手动切换照旧两档：点了就是整条", () => {
  it("手动「对照」：整条原文在上、改后在下（「原文」「修改后」两行），不按句", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-manual-stacked" />);
    fireEvent.click(within(container).getByRole("button", { name: "对照" }));
    expect(pressed(container)).toBe("对照");
    expect(within(container).getByText("原文")).toBeInTheDocument();
    expect(within(container).getByText("修改后")).toBeInTheDocument();
    expect(container.querySelector("[data-stacked]")).toBeNull();
    // 「原文」「修改后」两行小字底下各一整段（`StackedDiff`）。
    const [original, revised] = [...container.querySelectorAll(".space-y-1\\.5 p")];
    expect(original.textContent).toBe(BEFORE);
    expect(revised.textContent).toBe(AFTER);
  });

  it("手动「逐字」：整条逐字交错（那一句也拆成一处处红绿），不按句", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-manual-inline" />);
    // 自动那一档本来就亮「逐字」：点一下就是作者手动选了整条逐字。
    fireEvent.click(within(container).getByRole("button", { name: "逐字" }));
    expect(pressed(container)).toBe("逐字");
    expect(container.querySelector("[data-stacked]")).toBeNull();
    expect(within(container).queryByText("原文")).toBeNull();
    // 那一句的反例拆成几处：「北衙与南」「心照」「宣」「界限」都是逐字的红。
    expect(inlineMarks(container, "removed")).toEqual(expect.arrayContaining(["北衙与南", "心照", "宣", "界限"]));
  });

  it("手动选过的记在本页：重挂之后还是整条的那一种，不被自动盖掉", () => {
    const first = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-remember" />);
    fireEvent.click(within(first.container).getByRole("button", { name: "对照" }));
    first.unmount();
    const { container } = render(<TextChange before={BEFORE} after={AFTER} layoutKey="sentence-remember" />);
    expect(pressed(container)).toBe("对照");
    expect(within(container).getByText("修改后")).toBeInTheDocument();
    expect(container.querySelector("[data-stacked]")).toBeNull();
  });
});

describe("收着那两行（`CardPeek`）：照 `peekParts` 那一套", () => {
  it("只一句碎：那一句只留改后（新字标绿），原句一个字都不在；别的那一处照旧红绿", () => {
    const { container } = render(<CardPeek view={{ of: "faces", faces: { of: "text", before: BEFORE, after: AFTER } }} />);
    const peek = container.querySelector<HTMLElement>("[data-card-peek]")!;
    expect(peek.textContent).toBe([CALM, "伍长应声退下去。", BROKEN[1], TAIL].join(""));
    expect([...peek.querySelectorAll(".line-through")].map((one) => one.textContent)).toEqual(["去"]);
  });
});
