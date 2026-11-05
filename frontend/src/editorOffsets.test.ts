import { afterEach, describe, expect, it } from "vitest";
import { editorOffsetOf, editorPointAt, editorText, editorTextLength } from "./editorOffsets";

/**
 * 存下去的那串字和偏移是同一份数出来的（单子 order-fe-editor-r 第一条）：几种浏览器回车 / 粘贴造出来的空行形状，存的字照屏幕的样子数（空一行就是
 * `\n\n`），DOM 里每一点换成的偏移、偏移换回的点都和那串字对得上。
 *
 * jsdom 不排版、没有 `innerText`：编辑区上补一个 `innerText`，`editorOffsets` 就照真浏览器那一套数块（jsdom 的 `getComputedStyle` 认 `div` 是块）。
 * 屏幕上真空几行要在真 Chromium 里量，在 `e2e/editor-blank-lines.spec.ts`、`e2e/editor-offsets.spec.ts`。
 */
function editorOf(html: string): HTMLElement {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  Object.defineProperty(root, "innerText", { configurable: true, get: () => root.textContent ?? "" });
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

afterEach(() => {
  document.body.textContent = "";
});

/** 编辑区里每个文本节点开头那一点的偏移：等于那串字里这个文本节点的字头一次出现的位置。 */
function textStarts(root: HTMLElement): { data: string; at: number | null }[] {
  const out: { data: string; at: number | null }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    out.push({ data: (node as Text).data, at: editorOffsetOf(root, node, 0) });
  }
  return out;
}

describe("editorText：照屏幕的样子数，空一行存 \\n\\n", () => {
  it("回车两次（Chromium 造出 <div><br></div>）再打一段：空一行", () => {
    const root = editorOf("末尾。<div><br></div><div>新的一段</div>");
    expect(editorText(root)).toBe("末尾。\n\n新的一段");
    expect(editorTextLength(root)).toBe(editorText(root).length);
    expect(textStarts(root)).toEqual([
      { data: "末尾。", at: 0 },
      { data: "新的一段", at: 5 },
    ]);
  });

  it("回车三次：空两行；粘贴「甲\\n\\n乙」那种：甲、空一行、乙", () => {
    expect(editorText(editorOf("末尾。<div><br></div><div><br></div><div>新的一段</div>"))).toBe("末尾。\n\n\n新的一段");
    expect(editorText(editorOf("<div>甲</div><div><br></div><div>乙</div>"))).toBe("甲\n\n乙");
  });

  it("段中一次回车、块里收尾的 <br>（屏幕上不多一行）、只有 <br> 没有块：同屏幕", () => {
    expect(editorText(editorOf("甲段<div>乙段</div>"))).toBe("甲段\n乙段");
    expect(editorText(editorOf("<div>甲<br></div><div>乙</div>"))).toBe("甲\n乙");
    expect(editorText(editorOf("<div>甲<br><br></div><div>乙</div>"))).toBe("甲\n\n乙");
    expect(editorText(editorOf("甲<br><br>乙"))).toBe("甲\n\n乙");
  });

  it("重铺过的平的样子（文本里的 \\n、段距占位）一个字不变", () => {
    const root = editorOf('甲段。<span data-paragraph-gap="" style="display:inline-block"></span>\n乙段。\n\n丙段。');
    expect(editorText(root)).toBe("甲段。\n乙段。\n\n丙段。");
  });

  it("偏移换回 DOM 里的点：空行那一格落在空行里那个 <br> 前面，下一格落在下一段字头", () => {
    const root = editorOf("末尾。<div><br></div><div>新的一段</div>");
    const blank = root.querySelectorAll("div")[0];
    expect(editorPointAt(root, 4)).toEqual({ node: blank, offset: 0 });
    const next = root.querySelectorAll("div")[1].firstChild!;
    expect(editorPointAt(root, 5)).toEqual({ node: next, offset: 0 });
    expect(editorOffsetOf(root, blank, 0)).toBe(4);
  });
});
