import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainTextManuscript } from "./PlainTextManuscript";
import { isBlankLine, pastedText } from "./textChange";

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

  it("有换行、可全是空白：什么都不插；头尾的换行跟着空行一起去掉（同导入）", () => {
    expect(pastedText("\n\n")).toBe("");
    expect(pastedText(" \n\t\n　")).toBe("");
    expect(pastedText("甲段。\n乙段。\n")).toBe("甲段。\n乙段。");
    expect(pastedText("\n甲段。")).toBe("甲段。");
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

  it("粘在一段中间：插的是「甲\\n乙」（空行没了），只插一笔", () => {
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    const box = editor();
    act(() => box.focus());
    fireEvent.paste(box, { clipboardData: { getData: () => "甲\r\n\r\n乙\n" } });
    expect(exec.mock.calls).toEqual([["insertText", false, "甲\n乙"]]);
  });

  it("粘的全是空白（有换行）：一笔都不插", () => {
    const exec = vi.fn(() => true);
    document.execCommand = exec as unknown as typeof document.execCommand;
    const box = editor();
    fireEvent.paste(box, { clipboardData: { getData: () => " \n\n　\n" } });
    expect(exec).not.toHaveBeenCalled();
  });
});
