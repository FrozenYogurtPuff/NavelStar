import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { getAppearance, reloadAppearanceStore, setAppearance } from "./appearance";
import { PlainTextManuscript } from "./PlainTextManuscript";
import { TypographySettingsPanel } from "./settings/TypographySettingsPanel";
import { storageWrittenElsewhere } from "./test-setup";
import { DEFAULT_TEXT_LAYOUT } from "./textLayout";
import { TypographyPanel } from "./TypographyPanel";

/**
 * 正文排版那一整套（作者 11-19，单子 order-1119-layout-text B 第 1–2 条）：正文工具栏「字」那一片和设置 → 正文排版是同一个组件、读写同一份值；每一格能手填、
 * 带上下小箭头，越界夹回来并照实说一句，单位写在框后面。
 */
function openToolbarPanel() {
  render(<TypographyPanel buttonClassName="" />);
  fireEvent.click(screen.getByRole("button", { name: "排版设置" }));
  return screen.getByRole("group", { name: "排版" });
}

const TEXT = "第一段第一句。\n第二段。\n\n第三段。";

describe("两处是同一份值", () => {
  it("「字」里改了，设置 → 正文排版当场跟着变；反过来一样", () => {
    const toolbar = openToolbarPanel();
    render(<TypographySettingsPanel />);
    const settings = document.querySelector<HTMLElement>("[data-typography-panel]")!;
    const sizeIn = (root: HTMLElement) => within(root).getByRole("textbox", { name: "字号" });

    fireEvent.change(sizeIn(toolbar), { target: { value: "26" } });
    fireEvent.keyDown(sizeIn(toolbar), { key: "Enter" });
    expect(getAppearance().fontSize).toBe(26);
    expect(sizeIn(settings)).toHaveValue("26");

    fireEvent.change(within(settings).getByRole("combobox", { name: "行距" }), { target: { value: "double" } });
    expect(within(toolbar).getByRole("combobox", { name: "行距" })).toHaveValue("double");

    // 别的窗口改了（storage 事件）：两处都跟上。
    act(() => storageWrittenElsewhere("navelstar.appearance.v1", JSON.stringify({ ...getAppearance(), spaceBefore: 1 })));
    expect(within(toolbar).getByRole("textbox", { name: "段前" })).toHaveValue("1");
    expect(within(settings).getByRole("textbox", { name: "段前" })).toHaveValue("1");
  });
});

describe("每一格能手填、带箭头、越界夹回来照实说", () => {
  it("字号填 100：夹到 48，下面一句「最大 48 px，已改为 48」；填 5 夹到 12；填「abc」不改、说「请输入数字」", () => {
    const panel = openToolbarPanel();
    const size = within(panel).getByRole("textbox", { name: "字号" });
    fireEvent.change(size, { target: { value: "100" } });
    fireEvent.blur(size);
    expect(getAppearance().fontSize).toBe(48);
    expect(size).toHaveValue("48");
    expect(within(panel).getByRole("status")).toHaveTextContent("最大 48 px，已改为 48");

    fireEvent.change(size, { target: { value: "5" } });
    fireEvent.keyDown(size, { key: "Enter" });
    expect(getAppearance().fontSize).toBe(12);
    expect(within(panel).getByRole("status")).toHaveTextContent("最小 12 px，已改为 12");

    fireEvent.change(size, { target: { value: "abc" } });
    fireEvent.keyDown(size, { key: "Enter" });
    expect(getAppearance().fontSize).toBe(12);
    expect(size).toHaveValue("12");
    expect(within(panel).getByRole("status")).toHaveTextContent("请输入数字");
  });

  it("全角数字照认（中文输入法开着时）；上下小箭头、键盘 ↑ / ↓ 各走一步；单位写在框后面", () => {
    const panel = openToolbarPanel();
    const after = within(panel).getByRole("textbox", { name: "段后" });
    fireEvent.change(after, { target: { value: "１．５" } });
    fireEvent.keyDown(after, { key: "Enter" });
    expect(getAppearance().spaceAfter).toBe(1.5);

    fireEvent.click(within(panel).getByRole("button", { name: "段后增大" }));
    expect(getAppearance().spaceAfter).toBe(2);
    fireEvent.keyDown(after, { key: "ArrowDown" });
    expect(getAppearance().spaceAfter).toBe(1.5);
    // 单位跟在框后面。
    expect(within(within(panel).getByRole("group", { name: "段后" })).getByText("行")).toBeInTheDocument();
    expect(within(within(panel).getByRole("group", { name: "字号" })).getByText("px")).toBeInTheDocument();
    expect(within(within(panel).getByRole("group", { name: "文本之前" })).getByText("字符")).toBeInTheDocument();
  });

  it("行距：单倍 / 1.5 倍 / 2 倍时设置值灰着显示倍数；多倍按倍数手填；固定值按 px 手填", () => {
    const panel = openToolbarPanel();
    const value = () => within(panel).getByRole("textbox", { name: "设置值" });
    expect(value()).toBeDisabled();
    expect(value()).toHaveValue("1.5");
    fireEvent.change(within(panel).getByRole("combobox", { name: "行距" }), { target: { value: "multiple" } });
    expect(value()).toBeEnabled();
    fireEvent.change(value(), { target: { value: "3" } });
    fireEvent.keyDown(value(), { key: "Enter" });
    expect(getAppearance().lineMultiple).toBe(3);
    fireEvent.change(within(panel).getByRole("combobox", { name: "行距" }), { target: { value: "fixed" } });
    expect(value()).toHaveValue("43");
    expect(within(within(panel).getByRole("group", { name: "行距" })).getByText("px")).toBeInTheDocument();
  });

  it("「恢复默认」：字体、字号、宽度、缩进、间距回到缺省；背景（主题）不动", () => {
    setAppearance({ font: "kai", fontSize: 30, measureWidth: 1080, firstLine: "hanging", spaceBefore: 2, lineSpacing: "fixed", blankLineBetween: true });
    const theme = getAppearance().theme;
    const panel = openToolbarPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "恢复默认" }));
    const now = getAppearance();
    expect(now.font).toBe("serif");
    for (const key of Object.keys(DEFAULT_TEXT_LAYOUT) as (keyof typeof DEFAULT_TEXT_LAYOUT)[]) expect(now[key]).toBe(DEFAULT_TEXT_LAYOUT[key]);
    expect(now.theme).toBe(theme);
  });
});

describe("「段落间显示空行」只是显示", () => {
  it("勾上：占位高一整行、`--paragraph-gap` 多一行；正文那串字一个不多（取出来、字数都不变）；存下、刷新还勾着", () => {
    render(<PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={TEXT} resetSelectionToken={0} beatBands={[]} onTextChange={() => undefined} />);
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const gap = () => Number.parseFloat(editor.querySelector<HTMLElement>("[data-paragraph-gap]")!.style.height);
    expect(gap()).toBe(57);

    act(() => setAppearance({ blankLineBetween: true }));
    expect(gap()).toBe(57 + 43);
    expect(editor.style.getPropertyValue("--paragraph-gap")).toBe(`${14 + 43}px`);
    // 空行分段那一处（第二段、第三段之间本来就有空行）不补占位：勾上也不会变成两行空。
    expect(editor.querySelectorAll("[data-paragraph-gap]")).toHaveLength(1);
    expect(editor.textContent).toBe(TEXT);
    const range = document.createRange();
    range.selectNodeContents(editor);
    expect(range.toString()).toBe(TEXT);

    reloadAppearanceStore();
    expect(getAppearance().blankLineBetween).toBe(true);
  });

  it("已经勾着再打开这一章（刷新、换章都是这样铺的）：占位照样高一整行、里头没有字；接着打一个字，交出去的就是原文加这个字", () => {
    act(() => setAppearance({ blankLineBetween: true }));
    const changed = vi.fn();
    render(<PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={TEXT} resetSelectionToken={0} beatBands={[]} onTextChange={changed} />);
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const spacers = [...editor.querySelectorAll<HTMLElement>("[data-paragraph-gap]")];
    expect(spacers.map((one) => Number.parseFloat(one.style.height))).toEqual([57 + 43]);
    expect(spacers.map((one) => one.textContent)).toEqual([""]);
    expect(editor.textContent).toBe(TEXT);

    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    last!.data += "完";
    fireEvent.input(editor);
    expect(changed.mock.lastCall?.[0]).toBe(`${TEXT}完`);
  });
});

describe("不认 `each-line` 的浏览器：悬挂缩进照样画（兜底的占位往左拉回）", () => {
  it("悬挂 2 字符：整块左边多缩 2em、第一行 text-indent −2em，每段开头那个占位不占宽、margin-left −2em；改回首行缩进占位变回 2em 宽；字一个不多", () => {
    const ask = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
    const spy = vi.spyOn(CSS, "supports").mockImplementation(((...args: string[]) => (args.join(" ").includes("each-line") ? false : ask(...args))) as typeof CSS.supports);
    try {
      act(() => setAppearance({ firstLine: "hanging", firstLineChars: 2 }));
      render(<PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={TEXT} resetSelectionToken={0} beatBands={[]} onTextChange={() => undefined} />);
      const editor = screen.getByRole("textbox", { name: "章节正文" });
      const spacers = () => [...editor.querySelectorAll<HTMLElement>("[data-paragraph-indent]")];
      expect(editor.style.textIndent).toBe("-2em");
      expect(editor.style.paddingLeft).toBe("calc(2em + 0.25rem)");
      expect(spacers().length).toBeGreaterThan(0);
      expect(spacers().map((one) => [one.style.width, one.style.marginLeft])).toEqual(spacers().map(() => ["0px", "-2em"]));
      act(() => setAppearance({ firstLine: "first" }));
      expect(spacers().map((one) => [one.style.width, one.style.marginLeft])).toEqual(spacers().map(() => ["2em", ""]));
      expect(editor.textContent).toBe(TEXT);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("缩进落到样式上", () => {
  // jsdom 把 `calc(0.25rem + 2em)` 读回成 `calc(2em + 0.25rem)`（按单位排），比的是读回来的样子。
  it("文本之前 / 之后：左右内边距连着编辑区本来那 4px 一起写；悬挂缩进：负的 text-indent、左边多缩那么多", () => {
    render(<PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={TEXT} resetSelectionToken={0} beatBands={[]} onTextChange={() => undefined} />);
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    expect(editor.style.paddingLeft).toBe("");
    act(() => setAppearance({ indentBefore: 2, indentAfter: 1 }));
    expect(editor.style.paddingLeft).toBe("calc(2em + 0.25rem)");
    expect(editor.style.paddingRight).toBe("calc(1em + 0.25rem)");
    act(() => setAppearance({ firstLine: "hanging", firstLineChars: 2 }));
    expect(editor.style.textIndent).toBe("-2em each-line");
    expect(editor.style.paddingLeft).toBe("calc(4em + 0.25rem)");
    expect(editor.textContent).toBe(TEXT);
  });
});
