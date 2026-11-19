import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAppearance } from "./appearance";
import { enterSplitsIntoBlocks, paragraphBreakHTML, PlainTextManuscript, type ManuscriptBeatBand } from "./PlainTextManuscript";

/**
 * Firefox 里在正文中间按一次回车，书里多出两个空行（CONTROL 10-20 在真应用里核过：local-29 和 88b7ad3，Firefox 158 / 109）。夹具是 CONTROL 从真
 * Firefox 里抓下来的（`src/test-fixtures/`，原样拷自 `.worktree/control-tools/evidence/`）：回车前后的 `innerHTML`、`innerText`，书里存下的字
 * （`savedAfterEnter`），和该存的字（`want`）。
 *
 * 修法（`PlainTextManuscript` 的 `enterSplitsIntoBlocks`）：Firefox 里截住 `beforeinput` 的回车，自己插 `paragraphBreakHTML` 那一截（`execCommand`）。
 * jsdom 没有 `execCommand`，这里垫一个最小的 `insertHTML`（在选区那里插、派一次 `input`，同浏览器；光标落在插进去的最后一个节点后面，最后一个是元素时
 * 落在它里面——同真 Firefox 109）。
 */

type Fixture = {
  ua: string;
  indent: string;
  before: { html: string; innerText: string; textContent: string };
  afterEnter: { html: string; innerText: string; textContent: string };
  savedAfterEnter: string;
  want: string;
};

const fixture = (name: string): Fixture =>
  JSON.parse(readFileSync(join(import.meta.dirname, "test-fixtures", name), "utf-8")) as Fixture;

const FF158 = fixture("firefox-enter-ff158-indent0.json");
const FF109 = fixture("firefox-enter-ff109-indent2.json");
const NO_BEATS: readonly ManuscriptBeatBand[] = [];

function asBrowser(ua: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(`Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15) ${ua}`);
}

function withoutEachLine() {
  const ask = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
  vi.spyOn(CSS, "supports").mockImplementation(((...args: string[]) =>
    args.join(" ").includes("each-line") ? false : ask(...args)) as typeof CSS.supports);
}

/** 浏览器那一手 `insertHTML`：在选区那里插、派一次 `input`；光标落在插进去的最后一个节点后面（是元素就落在它里面，同真 Firefox 109）。记下每一次调用。 */
function stubExecCommand() {
  const calls: [string, string][] = [];
  const exec = (command: string, _ui?: boolean, value?: string) => {
    calls.push([command, value ?? ""]);
    if (command !== "insertHTML") return false;
    const selection = window.getSelection()!;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    // 光标在一个文本节点的末尾：插在它后面，不把它劈成两截（劈出来的那个空文本节点会碰巧替产品把光标放对）。
    if (range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset === (range.startContainer.textContent ?? "").length) {
      range.setStartAfter(range.startContainer);
      range.collapse(true);
    }
    const template = document.createElement("template");
    template.innerHTML = value ?? "";
    const last = template.content.lastChild;
    range.insertNode(template.content);
    if (last !== null) {
      // 最后插进去的是一个元素（缩进占位）时，光标落在它**里面**——真 Firefox 109 就是这样（接着打的字打进了占位），产品在交字那一下（下面派的 `input`）把光标挪出来。
      const after = document.createRange();
      if (last instanceof Element) after.setStart(last, 0);
      else after.setStartAfter(last);
      after.collapse(true);
      selection.removeAllRanges();
      selection.addRange(after);
    }
    const host = (range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : (range.startContainer as Element))?.closest(
      "[contenteditable]",
    );
    host?.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertHTML" }));
    return true;
  };
  Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
  return calls;
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "execCommand");
});

function renderEditor(text: string) {
  const onTextChange = vi.fn();
  render(
    <PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={text} resetSelectionToken={0} beatBands={NO_BEATS} onTextChange={onTextChange} />,
  );
  return { editor: screen.getByRole("textbox", { name: "章节正文" }), onTextChange };
}

/** 光标放在含 `needle` 的文本节点里第 `at` 个字前面。 */
function caretIn(editor: HTMLElement, needle: string, at: number) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node.textContent ?? "").includes(needle)) continue;
    const range = document.createRange();
    range.setStart(node, (node.textContent ?? "").indexOf(needle) + at);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return;
  }
  throw new Error(`没有「${needle}」`);
}

/**
 * 新分出来那一段开头那个字所在的文本节点往前数的几个兄弟：插进去的那一截长什么样（不拿 `paragraphBreakHTML` 自己去比——那样拆掉段距占位，两边
 * 一起变，照样相等）。
 */
function breakBefore(editor: HTMLElement, needle: string) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node.textContent ?? "").startsWith(needle)) continue;
    const back: Node[] = [];
    for (let at = node.previousSibling; at !== null && back.length < 3; at = at.previousSibling) back.push(at);
    return back.map((one) =>
      one instanceof HTMLElement
        ? one.dataset.paragraphGap !== undefined
          ? `gap:${one.style.height}`
          : one.dataset.paragraphIndent !== undefined
            ? `indent:${one.style.width}`
            : one.tagName
        : JSON.stringify(one.textContent),
    );
  }
  throw new Error(`没有以「${needle}」开头的文本节点`);
}

/** 按一下回车（浏览器派的那一个 `beforeinput`）：交回它被没被拦下。 */
function pressEnter(editor: HTMLElement, inputType: "insertParagraph" | "insertLineBreak" = "insertParagraph", isComposing = false): boolean {
  const event = new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType, isComposing });
  act(() => {
    editor.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("Firefox 里按回车：正文那串字正好多一个 \\n", () => {
  it("夹具（真 Firefox 158、缩进 0）：铺出来的样子就是它抓到的回车前那一份；在「乙段六 | 七」按回车，存的是 want，不是它当时存下的那一份", () => {
    asBrowser(FF158.ua);
    expect(enterSplitsIntoBlocks()).toBe(true);
    const calls = stubExecCommand();
    const { editor, onTextChange } = renderEditor(FF158.before.innerText);
    expect(editor.innerHTML).toBe(FF158.before.html);
    act(() => editor.focus());
    caretIn(editor, "乙段六七", 3);
    expect(pressEnter(editor)).toBe(true);
    expect(calls.map(([command]) => command)).toEqual(["insertHTML"]);
    // 插进去的那一截同重铺出来的样子：段距占位（这个字号、段距那一档的高）、一个换行；认 each-line，没有缩进占位。
    expect(breakBefore(editor, "七八九十。")).toEqual(['"\\n"', "gap:57px", '"乙段六"']);
    expect(editor.querySelectorAll("[data-paragraph-gap]")).toHaveLength(3);
    // 只比交出去的正文（第一个参数）：单 36 · R14 起编辑器还交第二个参数（改在哪儿，`editEndingAt`）。~~整个调用比~~：多一个参数，`not.toHaveBeenCalledWith` 就永远比不上、碰巧绿。
    expect(onTextChange.mock.calls.at(-1)?.[0]).toBe(FF158.want);
    expect(onTextChange.mock.calls.map((call) => call[0])).not.toContain(FF158.savedAfterEnter);
    expect(editor.textContent).toBe(FF158.want);
    // 一个 `<div>` 都没有：同重铺出来的样子（字、段距占位、换行、字）。
    expect(editor.querySelector("div")).toBeNull();
  });

  it("夹具（真 Firefox 109、缩进 2、不认 each-line）：同上；插进去的那一截带着缩进占位，光标落在占位后面（接着打的字不进占位）", () => {
    asBrowser(FF109.ua);
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: Number(FF109.indent) }));
    const calls = stubExecCommand();
    const { editor, onTextChange } = renderEditor(FF109.before.innerText);
    expect(editor.innerHTML).toBe(FF109.before.html);
    act(() => editor.focus());
    caretIn(editor, "乙段六七", 3);
    expect(pressEnter(editor)).toBe(true);
    expect(calls.map(([command]) => command)).toEqual(["insertHTML"]);
    // 段距占位、一个换行、缩进占位（2 字宽）——同重铺出来的样子。
    expect(breakBefore(editor, "七八九十。")).toEqual(["indent:2em", '"\\n"', "gap:57px"]);
    expect(onTextChange.mock.calls.at(-1)?.[0]).toBe(FF109.want);
    expect(editor.textContent).toBe(FF109.want);
    const selection = window.getSelection()!;
    expect(selection.anchorNode?.textContent).toBe("七八九十。");
    expect(selection.anchorOffset).toBe(0);
    expect((selection.anchorNode?.previousSibling as HTMLElement).dataset.paragraphIndent).toBe("");
    // 新分出来那一段只有一个缩进占位（不在 `<div>` 里，不会继承了 text-indent 再加一个）。
    expect(editor.querySelectorAll("[data-paragraph-indent]")).toHaveLength(3);
    expect(editor.querySelector("div")).toBeNull();
  });

  it("Shift+回车（insertLineBreak）：同一个规矩，正好多一个 \\n", () => {
    asBrowser(FF158.ua);
    stubExecCommand();
    const { editor, onTextChange } = renderEditor(FF158.before.innerText);
    act(() => editor.focus());
    caretIn(editor, "乙段六七", 3);
    expect(pressEnter(editor, "insertLineBreak")).toBe(true);
    expect(onTextChange.mock.calls.at(-1)?.[0]).toBe(FF158.want);
  });

  it("在整章最末尾按回车（认 each-line）：补一个 0 宽的缩进占位，新的那一行画得出来、光标落在它后面那个（补的空）文本节点里", () => {
    asBrowser(FF158.ua);
    const calls = stubExecCommand();
    const { editor, onTextChange } = renderEditor(FF158.before.innerText);
    act(() => editor.focus());
    caretIn(editor, "丙段子丑寅卯。", 7);
    expect(pressEnter(editor)).toBe(true);
    expect(calls.map(([command]) => command)).toEqual(["insertHTML"]);
    // ~~`paragraphBreakHTML(20, "wide", …)`~~：11-19 起传的是占位多高（20px 缺省：行盒 43 + 段后 14 = 57）。
    expect(paragraphBreakHTML(57, null, true)).toContain('data-paragraph-indent=""');
    expect(paragraphBreakHTML(57, null, false)).not.toContain("data-paragraph-indent");
    expect(onTextChange.mock.calls.at(-1)?.[0]).toBe(`${FF158.before.innerText}\n`);
    const indent = editor.querySelector<HTMLElement>("[data-paragraph-indent]")!;
    expect(indent.style.width).toBe("0em");
    // 不可编辑：真 Firefox 158 里可编辑的那种，接着打的字会打进它里面。
    expect(indent.getAttribute("contenteditable")).toBe("false");
    // 光标在紧跟着那个占位的文本节点开头（整章末尾没有，补一个空的）：真 Firefox 158 里光标停在占位后面那个空当的话，接着打的字打进占位里面。
    const selection = window.getSelection()!;
    expect(selection.anchorNode).toBeInstanceOf(Text);
    expect(selection.anchorOffset).toBe(0);
    expect(selection.anchorNode?.previousSibling).toBe(indent);
    expect(selection.anchorNode?.textContent).toBe("");
  });

  it("在整章最末尾回车之后马上退格（认 each-line）：那个 0 宽的占位先拿掉，浏览器再删那个换行——不然 Firefox 先删的是看不见的占位，这一下退格像是没按", () => {
    asBrowser(FF158.ua);
    stubExecCommand();
    const { editor } = renderEditor(FF158.before.innerText);
    act(() => editor.focus());
    caretIn(editor, "丙段子丑寅卯。", 7);
    pressEnter(editor);
    expect(editor.querySelectorAll("[data-paragraph-indent]")).toHaveLength(1);
    fireEvent.keyDown(editor, { key: "Backspace" });
    expect(editor.querySelectorAll("[data-paragraph-indent]")).toHaveLength(0);
  });

  it("组字中的回车是上屏，不是分段：不拦、不插", () => {
    asBrowser(FF158.ua);
    const calls = stubExecCommand();
    const { editor } = renderEditor(FF158.before.innerText);
    act(() => editor.focus());
    caretIn(editor, "乙段六七", 3);
    expect(pressEnter(editor, "insertParagraph", true)).toBe(false);
    fireEvent.compositionStart(editor);
    expect(pressEnter(editor)).toBe(false);
    expect(calls).toEqual([]);
    expect(editor.textContent).toBe(FF158.before.innerText);
  });

  it("别的浏览器（Chromium）一个字不碰：回车不拦，照旧由浏览器自己分段", () => {
    asBrowser("AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36");
    expect(enterSplitsIntoBlocks()).toBe(false);
    const calls = stubExecCommand();
    const { editor } = renderEditor(FF158.before.innerText);
    act(() => editor.focus());
    caretIn(editor, "乙段六七", 3);
    expect(pressEnter(editor)).toBe(false);
    expect(pressEnter(editor, "insertLineBreak")).toBe(false);
    expect(calls).toEqual([]);
  });
});
