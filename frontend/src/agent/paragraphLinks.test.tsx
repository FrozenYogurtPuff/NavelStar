import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { Markdown } from "./markdown";
import { findParagraphRefs, ParagraphLinkContext, type ParagraphLinks } from "./paragraphLinks";

/**
 * 回复里的「第N章第a—b段」画成跳到正文的链接（作者 10-21 转来的使用意见第 7 条，单子 order-fe-reply-paragraph-links）。走的是回复真用的那一份
 * `Markdown`，外面挂一层手搭的 `ParagraphLinkContext`（书里有第 1–8 章）。真点过去、滚、闪在 `e2e/reply-paragraph-links.spec.ts`。
 */

const BOOK = new Map<number, string>(Array.from({ length: 8 }, (_, at) => [at + 1, `c${at + 1}`]));

function draw(text: string, links: ParagraphLinks | null = { chapterIdOf: (n) => BOOK.get(n) ?? null, open: vi.fn() }) {
  const node: ReactNode = <Markdown text={text} />;
  render(links === null ? <div>{node}</div> : <ParagraphLinkContext.Provider value={links}><div>{node}</div></ParagraphLinkContext.Provider>);
  return links;
}

const linkTexts = () => [...document.querySelectorAll<HTMLElement>("[data-paragraph-link]")].map((one) => one.textContent);
const linkTargets = () =>
  [...document.querySelectorAll<HTMLElement>("[data-paragraph-link]")].map((one) => `${one.dataset.chapterId}:${one.dataset.paragraphs}`);

describe("认的写法", () => {
  it("「第N章第a段」「第N章第a—b段」：画成链接，字一个不少", () => {
    draw("先看第2章第31段，再看第4章第7—9段。");
    expect(linkTexts()).toEqual(["第2章第31段", "第4章第7—9段"]);
    expect(linkTargets()).toEqual(["c2:31-31", "c4:7-9"]);
    expect(document.body.textContent).toBe("先看第2章第31段，再看第4章第7—9段。");
  });

  it("数字两边带空格、连接号是 en dash（后端自己就这样写：「第 2–3 段」）", () => {
    draw("问题在第 4 章第 77–94 段。");
    expect(linkTexts()).toEqual(["第 4 章第 77–94 段"]);
    expect(linkTargets()).toEqual(["c4:77-94"]);
  });

  it.each(["-", "~", "～", "到", "至"])("连接号「%s」", (dash) => {
    draw(`见第3章第5${dash}8段`);
    expect(linkTargets()).toEqual(["c3:5-8"]);
  });

  it("「第3段到第5段」两头都带「第」「段」也认", () => {
    draw("第3章第3段到第5段写得太赶。");
    expect(linkTexts()).toEqual(["第3章第3段到第5段"]);
    expect(linkTargets()).toEqual(["c3:3-5"]);
  });

  it("「第N章」后面跟逗号、顿号再「第a段」也认", () => {
    draw("第2章，第3段；第5章、第1—2段；第6章, 第4段");
    expect(linkTargets()).toEqual(["c2:3-3", "c5:1-2", "c6:4-4"]);
  });

  it("同一段里好几处、夹在粗体里也认；引用块里照样认", () => {
    draw("**第1章第2段**和第3章第4段\n\n> 改第5章第6段那一句");
    expect(linkTargets()).toEqual(["c1:2-2", "c3:4-4", "c5:6-6"]);
  });
});

describe("不认的", () => {
  it("「第3章」单独出现、「第三段」、中文数字、全角数字：原样字", () => {
    draw("第3章整体不错；第三段太长；第四十四章第七十七段；第４章第５段。");
    expect(linkTexts()).toEqual([]);
    expect(document.body.textContent).toBe("第3章整体不错；第三段太长；第四十四章第七十七段；第４章第５段。");
  });

  it("行内代码、代码块里的不认：那是原样的字", () => {
    draw("比如 `第2章第3段` 这样写\n\n```\n第4章第5段\n```");
    expect(linkTexts()).toEqual([]);
    expect(document.body.textContent).toContain("第2章第3段");
    expect(document.body.textContent).toContain("第4章第5段");
  });

  it("章号不在书里：不画成链接，原样字；段号超出照样画（章是对的，点了只跳章）", () => {
    draw("第99章第3段，第2章第999段");
    expect(linkTexts()).toEqual(["第2章第999段"]);
    expect(document.body.textContent).toBe("第99章第3段，第2章第999段");
  });

  it("没挂那一层（单测、别处借用 `Markdown`）：一个链接都没有，字一个不动", () => {
    draw("第2章第3段", null);
    expect(linkTexts()).toEqual([]);
    expect(document.body.textContent).toBe("第2章第3段");
  });
});

describe("点一下", () => {
  it("交出去那一章、起段止段；按下去不抢焦点（底栏框里正在打的字不动）", () => {
    const links = draw("看第4章第7—9段")!;
    const box = document.createElement("textarea");
    document.body.append(box);
    box.focus();
    const link = screen.getByRole("button", { name: "第4章第7—9段" });
    expect(link).toHaveAttribute("title", "跳到正文：第4章第7—9段");
    // `mousedown` 的默认（把焦点挪到按钮上）被拦下：fireEvent 回 false 就是默认被拦了。
    expect(fireEvent.mouseDown(link)).toBe(false);
    fireEvent.click(link);
    expect(links.open).toHaveBeenCalledWith({ chapterId: "c4", from: 7, to: 9 });
    expect(document.activeElement).toBe(box);
  });
});

describe("findParagraphRefs", () => {
  it("止段没写就是起段；位置是整个那一截", () => {
    expect(findParagraphRefs("看第12章第3段")).toEqual([{ index: 1, length: 7, chapter: 12, from: 3, to: 3 }]);
  });
});
