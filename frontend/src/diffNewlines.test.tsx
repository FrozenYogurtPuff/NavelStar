import { fireEvent, render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardFaces, CardPeek, FieldRows } from "./agent/proposalFaces";
import { TextChange } from "./agent/changeText";
import { markNewlines } from "./diffMarks";
import { emptyWork } from "./fixture";
import { LiveCharDiff } from "./variants/liveShadowUi";
import { PreviewManuscript } from "./variants/PreviewManuscript";
import { VersionDiff } from "./variants/VersionDiff";

/**
 * diff 里的换行（作者 2026-10-05：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里，可读性极差。」）。
 *
 * 每一处画逐字 diff 的地方问三件事：
 *
 * 1. **那一格自己带着 `whitespace-pre-wrap`**——原文的换行照样换行。jsdom 不跑 Tailwind，量不到计算样式，所以认类名；真浏览器里的
 *    计算样式和「三段各在各的行上」在 e2e（`live-fields-placement.spec.ts`）里量。
 * 2. **字里的换行还在**：三段的原文 diff 出来还是三段（去掉 ↵ 记号之后按 `\n` 切）。
 * 3. **加上 / 删掉的那一处换行看得见**：一枚绿 / 红的「↵」（`data-newline`）；加上的后面真的换行，删掉的不换行（`markNewlines` 头上）。
 *
 * 一格挂在整页里才画得出来的那几处（资料卡、设定卡描述、提议中的卡、章纲、历史对照）在各自的整页测试里问同样三件事。
 */

/** 去掉 ↵ 记号之后屏幕上那一串字。 */
function shown(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  for (const mark of copy.querySelectorAll("[data-newline]")) mark.remove();
  return copy.textContent ?? "";
}

/** 三段的原文；第二段里改一处、第一二段之间加一处换行、第二三段之间删一处换行（两段接成一段）。 */
const BEFORE = "雨落到第三更才停。\n沈砚站在巡夜司廊下。\n信是用旧年的青绫纸封的。";
const AFTER_EDIT = "雨落到第三更才停。\n沈砚立在巡夜司廊下。\n信是用旧年的青绫纸封的。";
const AFTER_ADD_BREAK = "雨落到第三更\n才停。\n沈砚站在巡夜司廊下。\n信是用旧年的青绫纸封的。";
const AFTER_DROP_BREAK = "雨落到第三更才停。\n沈砚站在巡夜司廊下。信是用旧年的青绫纸封的。";

describe("markNewlines：一段字里的换行", () => {
  it("没动的、没有换行的：原样一串字", () => {
    expect(markNewlines("甲\n乙", "same")).toBe("甲\n乙");
    expect(markNewlines("甲乙", "added")).toBe("甲乙");
  });

  it("加上的换行：绿记号 + 真的换行；删掉的换行：红记号、不换行；上下对照那一种删掉的也照换", () => {
    const added = render(<span>{markNewlines("甲\n乙", "added")}</span>).container;
    expect(added.querySelector('[data-newline="added"]')?.textContent).toBe("↵");
    expect(shown(added)).toBe("甲\n乙");

    const removed = render(<span>{markNewlines("甲\n乙", "removed")}</span>).container;
    expect(removed.querySelector('[data-newline="removed"]')?.textContent).toBe("↵");
    expect(shown(removed)).toBe("甲乙");

    const stacked = render(<span>{markNewlines("甲\n乙", "removed", { keepBreak: true })}</span>).container;
    expect(stacked.querySelector('[data-newline="removed"]')).not.toBeNull();
    expect(shown(stacked)).toBe("甲\n乙");
  });

  it("换行在这一截开头、后面还跟着字（删最后一段 / 插一段那一截「↵↵这一段的字」）：那几枚挂 data-newline-lead；字后面的、整截只有换行的不挂（OLDPREVIEW）", () => {
    const leads = (text: string, kind: "added" | "removed") => {
      const { container } = render(<span>{markNewlines(text, kind)}</span>);
      return Array.from(container.querySelectorAll("[data-newline]")).map((mark) => mark.hasAttribute("data-newline-lead"));
    };
    expect(leads("\n\n丙段。", "removed")).toEqual([true, true]);
    expect(leads("\n丙段。", "removed")).toEqual([true]);
    expect(leads("\n乙段。\n\n丙段。", "removed")).toEqual([true, false, false]);
    expect(leads("\n\n新写的一段。", "added")).toEqual([true, true]);
    // 删第一段 / 中间一段、插在第一段前面：换行在那一段的字后面。
    expect(leads("甲段。\n\n", "removed")).toEqual([false, false]);
    expect(leads("新写的一段。\n\n", "added")).toEqual([false, false]);
    // 替换时只删 / 只加两段之间的换行：整截只有换行，没有跟着的字。
    expect(leads("\n\n", "removed")).toEqual([false, false]);
    expect(leads("\n\n", "added")).toEqual([false, false]);
    // 记号照打：屏幕上那一串字不变，记号还是那几枚。
    const { container } = render(<span>{markNewlines("\n\n丙段。", "removed")}</span>);
    expect(container.querySelectorAll('[data-newline="removed"]')).toHaveLength(2);
    expect(shown(container)).toBe("丙段。");
  });

  it("加上的换行在这一截开头：后面那一处换行包进 data-newline-break（同样挂 data-newline-lead），字一个不差；能直接改的那一块（skip）、字后面的照旧不包（OLDPREVIEW ③ 补）", () => {
    const lead = render(<span>{markNewlines("\n\n新写的一段。", "added")}</span>).container;
    const breaks = Array.from(lead.querySelectorAll("[data-newline-break]"));
    expect(breaks.map((one) => [one.textContent, one.hasAttribute("data-newline-lead")])).toEqual([
      ["\n", true],
      ["\n", true],
    ]);
    expect(lead.textContent).toBe("↵\n↵\n新写的一段。");
    expect(shown(lead)).toBe("\n\n新写的一段。");

    const editable = render(<span>{markNewlines("\n\n新写的一段。", "added", { skip: true })}</span>).container;
    expect(editable.querySelector("[data-newline-break]")).toBeNull();
    expect(editable.textContent).toBe("↵\n↵\n新写的一段。");

    const trailing = render(<span>{markNewlines("新写的一段。\n\n", "added")}</span>).container;
    expect(trailing.querySelector("[data-newline-break]")).toBeNull();
    // 删掉的换行本来就不换行，没有那一处 `\n` 可包。
    const removed = render(<span>{markNewlines("\n\n丙段。", "removed")}</span>).container;
    expect(removed.querySelector("[data-newline-break]")).toBeNull();
  });
});

describe("LiveCharDiff：行上、卡上那一份逐字 diff", () => {
  it("改一处：三段还是三段，一个记号都没有", () => {
    const { container } = render(<LiveCharDiff before={BEFORE} after={AFTER_EDIT} />);
    expect(shown(container).split("\n")).toHaveLength(3);
    expect(container.querySelector("[data-newline]")).toBeNull();
  });

  it("加一处换行、删一处换行：各有各的记号", () => {
    const added = render(<LiveCharDiff before={BEFORE} after={AFTER_ADD_BREAK} />).container;
    expect(added.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(shown(added).split("\n")).toHaveLength(4);
    const dropped = render(<LiveCharDiff before={BEFORE} after={AFTER_DROP_BREAK} />).container;
    expect(dropped.querySelectorAll('[data-newline="removed"]')).toHaveLength(1);
    expect(shown(dropped).split("\n")).toHaveLength(2);
  });
});

describe("PreviewManuscript：正文预览、放大全屏的那一份", () => {
  const article = (before: string, after: string) => {
    const view = render(<PreviewManuscript before={before} after={after} />);
    return within(view.container).getByRole("article", { name: "正文预览" });
  };

  it("改一处：那一块带着 pre-wrap，三段还是三段", () => {
    const body = article(BEFORE, AFTER_EDIT);
    expect(body).toHaveClass("whitespace-pre-wrap");
    expect(shown(body).split("\n")).toHaveLength(3);
  });

  it("加一处换行：绿记号，后面另起一行；删一处换行：红记号，那里不另起一行、也不插段距", () => {
    const added = article(BEFORE, AFTER_ADD_BREAK);
    expect(added.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(shown(added).split("\n")).toHaveLength(4);
    const dropped = article(BEFORE, AFTER_DROP_BREAK);
    expect(dropped.querySelectorAll('[data-newline="removed"]')).toHaveLength(1);
    expect(shown(dropped).split("\n")).toHaveLength(2);
    // 段距占位只落在真的换行上：两段之间一处，删掉的那一处没有。
    expect(dropped.querySelectorAll("[data-paragraph-gap]")).toHaveLength(1);
  });
});

describe("VersionDiff：设定卡的版本对照", () => {
  const POINT = { id: "p1", parentId: null, position: 0, kind: "point" as const, title: "某一刻", description: "" };
  const versionDiff = (before: string, after: string) => {
    const { container } = render(
      <VersionDiff
        currentWork={{ ...emptyWork, timeNodes: [POINT] }}
        card={{ description: before, snapshots: { p1: after }, existsFrom: null, existsUntil: null }}
        viewingId="p1"
      />,
    );
    const found = container.querySelector("[data-version-diff]");
    if (found === null) throw new Error("版本对照那一段不在");
    return found;
  };

  it("那一段带着 pre-wrap，三段还是三段；加 / 删换行各有记号", () => {
    const edited = versionDiff(BEFORE, AFTER_EDIT);
    expect(edited).toHaveClass("whitespace-pre-wrap");
    expect(shown(edited).split("\n")).toHaveLength(3);
    expect(versionDiff(BEFORE, AFTER_ADD_BREAK).querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(versionDiff(BEFORE, AFTER_DROP_BREAK).querySelectorAll('[data-newline="removed"]')).toHaveLength(1);
  });
});

describe("TextChange：协作栏提议卡的「前 → 后」（正文类）", () => {
  it("逐字：那一段带着 pre-wrap，三段还是三段，加的换行有记号", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER_ADD_BREAK} layoutKey="nl-inline" />);
    const paragraph = container.querySelector("p");
    expect(paragraph).toHaveClass("whitespace-pre-wrap");
    expect(shown(paragraph as Element).split("\n")).toHaveLength(4);
    expect(container.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
  });

  it("对照：原文、修改后各一整段，删掉的那一处换行在原文那一侧照样换行、带红记号", () => {
    const { container } = render(<TextChange before={BEFORE} after={AFTER_DROP_BREAK} layoutKey="nl-stacked" />);
    fireEvent.click(within(container).getByRole("button", { name: "对照" }));
    const [original, revised] = Array.from(container.querySelectorAll("p"));
    expect(original).toHaveClass("whitespace-pre-wrap");
    expect(revised).toHaveClass("whitespace-pre-wrap");
    expect(shown(original).split("\n")).toHaveLength(3);
    expect(original.querySelectorAll('[data-newline="removed"]')).toHaveLength(1);
    expect(shown(revised).split("\n")).toHaveLength(2);
  });
});

describe("proposalFaces：收着的两行、字段那几行、目标找不到时那一段", () => {
  it("收着的两行：带着 pre-wrap（照旧两行，行内的换行算数），加的换行有记号", () => {
    const { container } = render(<CardPeek view={{ of: "faces", faces: { of: "text", before: BEFORE, after: AFTER_ADD_BREAK } }} />);
    const peek = container.querySelector("[data-card-peek]");
    expect(peek).toHaveClass("whitespace-pre-wrap");
    expect(peek).toHaveClass("line-clamp-2");
    expect(container.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
  });

  it("字段那几行：值里的换行照样换行", () => {
    const { container } = render(
      <FieldRows
        before={{ body: { label: "正文", value: BEFORE } }}
        after={{ body: { label: "正文", value: AFTER_EDIT } }}
      />,
    );
    const value = container.querySelector("dd");
    expect(value).toHaveClass("whitespace-pre-wrap");
    expect(value?.textContent).toContain("\n");
  });

  it("目标找不到时只摆改完之后那一段：照样分段", () => {
    const { container } = render(
      <CardFaces view={{ of: "missing", detail: { of: "text", proposed: AFTER_EDIT } }} layoutKey="nl-missing" />,
    );
    const paragraph = container.querySelector("p");
    expect(paragraph).toHaveClass("whitespace-pre-wrap");
    expect(paragraph?.textContent?.split("\n")).toHaveLength(3);
  });
});
