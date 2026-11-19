import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainTextManuscript } from "./PlainTextManuscript";
import { isBlankLine, lineAround, pastedText } from "./textChange";

/**
 * 粘贴进正文时去掉段间空行（作者 11-19 选「两处都去掉」，单子 order-1119-layout-text B 第 7 条）：同导入一个口径（后端 `txt_import._body`）——整行空白的
 * （空格、制表符、全角空格、不换行空格、看不见的字符）一律去掉，每段一行。`textChange.ts` 的 `pastedText`；编辑区 ⌘V 走 `execCommand("insertText")`
 * （浏览器撤销栈里一笔，撤销一次撤回整次粘贴——真浏览器里在 `e2e/textset.spec.ts` 按 ⌘Z 核）。
 */
describe("pastedText：粘进来的空行去掉、每段一行", () => {
  it("段间空一行、空两行、带空白的空行：都去掉", () => {
    expect(pastedText("甲段。\n\n乙段。")).toBe("甲段。\n乙段。");
    expect(pastedText("甲段。\n\n\n乙段。\r\n\r\n丙段。")).toBe("甲段。\n乙段。\n丙段。");
    // 空格、制表符、全角空格、不换行空格、零宽空格、BOM 组成的行都算空行。
    expect(pastedText("甲段。\n \t　 ​﻿\n乙段。")).toBe("甲段。\n乙段。");
  });

  it("有字的行去掉行首行尾的空格、制表符、全角空格、看不见的字符（同导入）；段中的照留", () => {
    expect(pastedText("　　甲段 中间。 \n\t乙段。​")).toBe("甲段 中间。\n乙段。");
  });

  it("只粘一行（没有换行）：原样——一段话里的一截，前后的空格可能就是要的；粘几个空格也照插", () => {
    expect(pastedText(" word ")).toBe(" word ");
    expect(pastedText("   ")).toBe("   ");
    expect(pastedText("　")).toBe("　");
  });

  it("有换行、可全是空白：什么都不插；不给光标前后那半行（当两头都是行头行尾）时头尾的换行跟着空行一起去掉（同导入）", () => {
    expect(pastedText("\n\n")).toBe("");
    expect(pastedText(" \n\t\n　")).toBe("");
    expect(pastedText(" \n\t\n　", { before: "前半", after: "后半" })).toBe("");
    expect(pastedText("甲段。\n乙段。\n")).toBe("甲段。\n乙段。");
    expect(pastedText("\n甲段。")).toBe("甲段。");
  });

  it("头一截、末一截看粘完以后那一行：合起来不空就照留（段末粘「\\n贴一」另起一段、一段中间粘「甲\\n乙\\n」后半段另起一段），合起来是空行才去掉", () => {
    // 段末（光标前是这一段、光标后没有字）：开头那个换行是另起一段，留；末尾那个换行会空出一行，去掉。
    expect(pastedText("\n贴一。\n\n贴二。\n", { before: "第二段A。", after: "" })).toBe("\n贴一。\n贴二。");
    // 一段中间：第一行接在前半段后面，末尾那个换行让后半段另起一段，留。
    expect(pastedText("甲段。\n\n\n乙段。\r\n\r\n丙段。\n", { before: "雨停。", after: "沈砚站在廊下。" })).toBe("甲段。\n乙段。\n丙段。\n");
    // 段首（光标前没有字）：开头那几个换行会空出几行，去掉；末尾那个换行让原来那一段另起，留。
    expect(pastedText("\n\n甲\n", { before: "", after: "原来那一段。" })).toBe("甲\n");
    // 前后半行只有空白也算行头行尾。
    expect(pastedText("\n甲\n", { before: "　", after: " " })).toBe("甲");
  });

  it("行首行尾的空白只削真的行头行尾：头一截前面接着光标前的字、末一截后面接着光标后的字时，那一侧不削", () => {
    expect(pastedText(" world\nnext ", { before: "hello", after: "tail" })).toBe(" world\nnext ");
    expect(pastedText(" world \n next ", { before: "", after: "" })).toBe("world\nnext");
  });

  it("lineAround：选区所在那一行，选区前那半行、选区后那半行", () => {
    const text = "第一段。\n第二段A。\n第三段B。";
    expect(lineAround(text, text.indexOf("A"), text.indexOf("A"))).toEqual({ before: "第二段", after: "A。" });
    expect(lineAround(text, text.indexOf("第二段"), text.indexOf("第二段"))).toEqual({ before: "", after: "第二段A。" });
    expect(lineAround(text, text.indexOf("\n第三段"), text.indexOf("\n第三段"))).toEqual({ before: "第二段A。", after: "" });
    expect(lineAround(text, 0, 0)).toEqual({ before: "", after: "第一段。" });
    expect(lineAround(text, text.length, text.length)).toEqual({ before: "第三段B。", after: "" });
    // 选中一截：前半行到选区头、后半行从选区尾起。
    expect(lineAround(text, text.indexOf("段A"), text.indexOf("第三") + 1)).toEqual({ before: "第二", after: "三段B。" });
  });

  it("认空白行和后端同一份字符：Python `isspace()` 认的 U+001C–001F、U+0085 也算", () => {
    expect(isBlankLine("\u001c\u001f\u0085 　")).toBe(true);
    expect(isBlankLine("·")).toBe(false);
  });
});

describe("编辑区 ⌘V：插进去的是去过空行的那一串", () => {
  const held = document.execCommand;
  afterEach(() => {
    document.execCommand = held;
  });

  function editor() {
    render(
      <PlainTextManuscript chapterKey="c1" chapterTitle="第一章" text={"前半段后半段"} resetSelectionToken={0} beatBands={[]} onTextChange={() => undefined} />,
    );
    return screen.getByRole("textbox", { name: "章节正文" });
  }

  /** 光标放在正文第 `offset` 个字前面（jsdom 里照文本节点数）。 */
  function caretAt(box: HTMLElement, offset: number) {
    act(() => box.focus());
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const length = (node as Text).data.length;
      if (left <= length) {
        window.getSelection()!.collapse(node, left);
        return;
      }
      left -= length;
    }
    throw new Error("超出正文");
  }

  it("粘在一段中间：插的是「甲\\n乙\\n」（空行没了，末尾那个换行让后半段另起一段），只插一笔", () => {
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    const box = editor();
    caretAt(box, "前半段".length);
    fireEvent.paste(box, { clipboardData: { getData: () => "甲\r\n\r\n乙\n" } });
    expect(exec.mock.calls).toEqual([["insertText", false, "甲\n乙\n"]]);
  });

  it("粘在段末：开头那个换行另起一段照留、末尾那个换行会空出一行去掉，插的是「\\n甲\\n乙」", () => {
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    const box = editor();
    caretAt(box, "前半段后半段".length);
    fireEvent.paste(box, { clipboardData: { getData: () => "\n甲\n\n乙\n" } });
    expect(exec.mock.calls).toEqual([["insertText", false, "\n甲\n乙"]]);
  });

  it("粘的全是空白（有换行）：一笔都不插", () => {
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    const box = editor();
    fireEvent.paste(box, { clipboardData: { getData: () => " \n\n　\n" } });
    expect(exec).not.toHaveBeenCalled();
  });
});
