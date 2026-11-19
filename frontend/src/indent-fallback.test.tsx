import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAppearance, setAppearance } from "./appearance";
import { manuscriptLook, paragraphIndentOffsets, PlainTextManuscript, type ManuscriptBeatBand } from "./PlainTextManuscript";
import { PreviewManuscript } from "./variants/PreviewManuscript";

/**
 * 首行缩进的兜底（作者 10-20 定的标准：caniuse 全球完整支持 ≥ 95%，不到就特性检测 + 兜底，`.trellis/spec/frontend/browser-support.md`）。
 * `text-indent: … each-line` 全球约 88%（Chrome 146、Firefox 121 起），不认的浏览器把整条声明丢掉：那时每段开头一个不含字的占位
 * （`PlainTextManuscript` 的 `paragraphIndentStyle`）。jsdom 的 `CSS.supports` 什么都回真，「不认」靠把它对 `each-line` 改成回假。
 *
 * jsdom 不排版：这里问的是结构（占位插在哪、多宽、取出来的字一个不多）和那几处 Firefox 要补的手（光标挪到占位后面、退格 / Delete 先拿掉
 * 占位、落到一行中间的当场拿掉）。屏幕上真缩没缩、光标画在哪，在 `e2e/browser-fallbacks.spec.ts` 里量。
 */

const NO_BEATS: readonly ManuscriptBeatBand[] = [];
/** 单个换行分段两处、隔着空行分段一处，末尾一个换行（后面没字，不补）。 */
const TEXT = "第一段写得长一些。\n第二段。\n\n第三段。\n第四段。\n";

function withoutEachLine() {
  const ask = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
  return vi.spyOn(CSS, "supports").mockImplementation(((...args: string[]) =>
    args.join(" ").includes("each-line") ? false : ask(...args)) as typeof CSS.supports);
}

afterEach(() => {
  vi.restoreAllMocks();
});

function renderEditor(text = TEXT) {
  const onSelectionChange = vi.fn();
  render(
    <PlainTextManuscript
      chapterKey="c1"
      chapterTitle="第一章"
      text={text}
      resetSelectionToken={0}
      beatBands={NO_BEATS}
      onTextChange={() => undefined}
      onSelectionChange={onSelectionChange}
    />,
  );
  return { editor: screen.getByRole("textbox", { name: "章节正文" }), onSelectionChange };
}

const indents = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-paragraph-indent]")];

/** 文本节点里找含 `needle` 的那一个。 */
function textNodeWith(root: HTMLElement, needle: string): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.textContent ?? "").includes(needle)) return node as Text;
  }
  throw new Error(`没有含「${needle}」的文本节点`);
}

/** 从头到 (node, offset) 那一截有几个字：AI 定位、光标偏移都按它算（`Range#toString()`）。 */
function offsetOf(root: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

function caretAt(node: Node, offset: number) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.addRange(range);
}

describe("首行缩进 · 认 each-line 的浏览器（原路）", () => {
  it("照旧写 Nem each-line，一个占位都不插", () => {
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    expect(CSS.supports("text-indent", "1em each-line")).toBe(true);
    expect(editor.style.textIndent).toBe("2em each-line");
    expect(indents(editor)).toHaveLength(0);
    expect(manuscriptLook(getAppearance()).indent).toBeNull();
  });
});

describe("首行缩进 · 不认 each-line 的浏览器（兜底）", () => {
  it("text-indent 只写 Nem（缩整块第一行）；别的每段开头一个不含字的占位：宽 N em、高 0；三条取字路一字不差", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    expect(editor.style.textIndent).toBe("2em");
    // 第二段、第三段（空行后）、第四段开头各一个；末尾那个换行后面没字，不补。
    expect(paragraphIndentOffsets(TEXT)).toEqual([10, 16, 21]);
    const placed = indents(editor);
    expect(placed).toHaveLength(3);
    expect(placed.map((one) => (one.nextSibling?.textContent ?? "").slice(0, 3))).toEqual(["第二段", "第三段", "第四段"]);
    for (const one of placed) {
      expect(one.previousSibling?.textContent).toMatch(/\n$/);
      expect(one.style.display).toBe("inline-block");
      expect(one.style.width).toBe("2em");
      expect(one.style.height).toBe("0px");
      expect(one.getAttribute("aria-hidden")).toBe("true");
      expect(one.textContent).toBe("");
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    expect(editor.textContent).toBe(TEXT);
    expect(range.toString()).toBe(TEXT);
  });

  it("「字」里改缩进：占位只改宽、不重铺（还是那几个节点）；改成 0 字宽 0、不写 text-indent", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    const placed = indents(editor);
    act(() => setAppearance({ firstLine: "first", firstLineChars: 4 }));
    expect(indents(editor)).toEqual(placed);
    expect(placed.map((one) => one.style.width)).toEqual(["4em", "4em", "4em"]);
    expect(editor.style.textIndent).toBe("4em");
    act(() => setAppearance({ firstLine: "none" }));
    expect(indents(editor)).toEqual(placed);
    expect(placed.map((one) => one.style.width)).toEqual(["0em", "0em", "0em"]);
    expect(editor.style.textIndent).toBe("");
  });

  it("光标停在占位前面（Firefox 109 回到行首）：挪到它后面；偏移、报上去的那一处都不变", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor, onSelectionChange } = renderEditor();
    const second = textNodeWith(editor, "第二段");
    const separator = second.previousSibling!.previousSibling!;
    expect(separator.textContent).toBe("\n");
    const before = offsetOf(editor, separator, 1);
    act(() => {
      editor.focus();
      caretAt(separator, 1);
      fireEvent(document, new Event("selectionchange"));
    });
    const selection = window.getSelection()!;
    expect(selection.anchorNode).toBe(second);
    expect(selection.anchorOffset).toBe(0);
    expect(offsetOf(editor, selection.anchorNode!, selection.anchorOffset)).toBe(before);
    // 挪完那一次 `selectionchange` 照常报上去：报的偏移就是挪之前那一个（第二段开头）。
    act(() => {
      fireEvent(document, new Event("selectionchange"));
    });
    expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ from: before, to: before }));
  });

  it("段首退格：两段之间只有一个换行——占位先拿掉（浏览器再删换行，段并上来不留一截空白）；隔着空行的那一段不拿", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    act(() => {
      editor.focus();
      caretAt(textNodeWith(editor, "第二段"), 0);
    });
    fireEvent.keyDown(editor, { key: "Backspace" });
    expect(indents(editor).map((one) => (one.nextSibling?.textContent ?? "").slice(0, 3))).toEqual(["第三段", "第四段"]);

    caretAt(textNodeWith(editor, "第三段"), 0);
    fireEvent.keyDown(editor, { key: "Backspace" });
    expect(indents(editor)).toHaveLength(2);
    expect(editor.textContent).toBe(TEXT);
  });

  it("段尾 Delete：后面隔着那一个换行的占位先拿掉；隔着空行的不拿", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    const third = textNodeWith(editor, "第三段");
    act(() => {
      editor.focus();
      caretAt(third, third.length);
    });
    fireEvent.keyDown(editor, { key: "Delete" });
    expect(indents(editor).map((one) => (one.nextSibling?.textContent ?? "").slice(0, 3))).toEqual(["第二段", "第三段"]);

    const second = textNodeWith(editor, "第二段");
    caretAt(second, second.length);
    fireEvent.keyDown(editor, { key: "Delete" });
    expect(indents(editor)).toHaveLength(2);
  });

  it("组字中的退格归输入法：不碰占位", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { editor } = renderEditor();
    act(() => {
      editor.focus();
      caretAt(textNodeWith(editor, "第二段"), 0);
    });
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: "Backspace", isComposing: true });
    expect(indents(editor)).toHaveLength(3);
  });

  it("合了段（浏览器删掉了那个换行）占位落到一行中间：交字那一下当场拿掉，交上去的字一个不多", () => {
    withoutEachLine();
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const onTextChange = vi.fn();
    render(
      <PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={TEXT} resetSelectionToken={0} beatBands={NO_BEATS} onTextChange={onTextChange} />,
    );
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    // 浏览器删掉第一段和第二段之间那个换行（Delete 没走到 `clearIndentBeforeDelete` 的那几种：选中一截再删……）。
    const second = textNodeWith(editor, "第二段");
    second.previousSibling!.previousSibling!.remove();
    fireEvent.input(editor);
    expect(indents(editor).map((one) => (one.nextSibling?.textContent ?? "").slice(0, 3))).toEqual(["第三段", "第四段"]);
    // 只比交出去的正文（第一个参数）：单 36 · R14 起编辑器还交第二个参数（改在哪儿，`editEndingAt`）。~~整个调用比~~：多一个参数，`not.toHaveBeenCalledWith` 就永远比不上、碰巧绿。
    expect(onTextChange.mock.calls.at(-1)?.[0]).toBe("第一段写得长一些。第二段。\n\n第三段。\n第四段。\n");
  });

  it("diff 视图读同一份：每段开头同样一个占位，取出来的字一个不多；认 each-line 时一个都没有", () => {
    const before = "第一段写得长一些。\n第二段。\n\n第三段。";
    const after = "第一段写得短些。\n第二段。\n\n第三段。";
    act(() => setAppearance({ firstLine: "first", firstLineChars: 2 }));
    const { unmount } = render(<PreviewManuscript before={before} after={after} />);
    expect(indents(screen.getByLabelText("正文预览"))).toHaveLength(0);
    unmount();

    withoutEachLine();
    render(<PreviewManuscript before={before} after={after} />);
    const article = screen.getByLabelText("正文预览");
    expect(article.style.textIndent).toBe("2em");
    const placed = indents(article);
    expect(placed).toHaveLength(2);
    expect(placed.map((one) => one.style.width)).toEqual(["2em", "2em"]);
    expect(placed.map((one) => (one.nextSibling?.textContent ?? "").slice(0, 3))).toEqual(["第二段", "第三段"]);
    expect(article.textContent).toContain("第二段。\n\n第三段。");
  });
});
