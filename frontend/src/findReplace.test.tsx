import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FindReplaceBar } from "./FindReplaceBar";
import {
  applyTextEdits,
  findMatchesInChapter,
  replaceEveryMatch,
} from "./findReplace";
import { emptyWork, work } from "./fixture";
import { COMPOSING } from "./ime.testkit";
import { shiftBeatRangesAcrossEdits } from "./manuscript";
import { selectManuscriptRange } from "./test-setup";
import { SessionProvider } from "./session";
import type { BeatTextRange, Work } from "./types";
import { VariantA } from "./variants/VariantA";

/**
 * 章内查找替换。
 *
 * 三节问三件不同的事：
 *
 *  1. **算术**——扫描与拼接本身对不对，不牵扯界面；
 *  2. **这一条**——作者按下去之后它发了什么、发了几次，用假的 props 直接问；
 *  3. **接到正文上**——查的是不是当前这一章，以及替换之后**节拍标记还在不在原处**。
 *
 * 第三节那一条是这一单最贵的一条。「全部替换」是散点改动，而正文那条常规通路
 * （`remapBeatRangesAfterTextChange`）把一次改动当成一段连续区间，中间的偏移一律
 * 塌到区间边界、再被 `alignBeatRangesToParagraphs` 按整段吸附张开。所以它不能只
 * 断言「调用了某个函数」：它造一章三段、两头各一处命中、中间一条节拍范围，然后问
 * 那条范围替换完还圈不圈得住原来那一段字。
 */

const P1 = "老鸦落在檐角，他没有抬头。";
const P2 = "雨停了，风也停了，巷子里静得能听见水滴。";
const P3 = "老鸦又叫了一声，他才推门进去。";
const THREE = [P1, P2, P3].join("\n\n");

type Call = {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 一个只管记账的假服务。
 *
 * 这一节要问的是「发出去的那一条范围圈住的是哪一段字」，答案整个在**请求体**里，
 * 服务端怎么答都不影响它——所以这里不抄后端的校验（`manuscript.test.tsx` 那一节
 * 问的是顺序与回滚，那里才需要）。塌掉的范围照样落在正文长度以内，真校验也拦不住
 * 它：能拦住它的只有下面那句 `slice`。
 */
function stub(): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      });
      revision += 1;
      return json(200, { revision });
    }),
  );
  return calls;
}

/** 把第三章换成上面那三段，并让它只剩一条节拍，范围正好是中间那一段。 */
function workWithThreeParagraphs(): Work {
  const start = THREE.indexOf(P2);
  return {
    ...work,
    chapters: work.chapters.map((chapter) =>
      chapter.id === "c3"
        ? {
            ...chapter,
            text: THREE,
            beats: [
              {
                ...chapter.beats[0],
                range: { start, end: start + P2.length },
                tailFollowing: false,
              },
            ],
          }
        : chapter,
    ),
  };
}

function openWriteSurface(source: Work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名「青绫纸」不在一颗按钮里");
  fireEvent.click(row);
}

const editorBox = () => screen.getByRole("textbox", { name: "章节正文" });
/**
 * 这一条打开之后那个输入框。
 *
 * 按 role 取，不用 `getByLabelText`。~~理由本来是：正文按钮条那颗入口图标化之后带上
 * 了 `aria-label="查找"`，屏幕上从此有两样东西叫「查找」，`getByLabelText` 分不开。~~
 * 那次撞名当天就从源头改掉了——那颗按钮改叫「章内查找」，`getByLabelText` 现在分得开。
 * 仍然按 role 取，是因为**这一句问的本来就是「有没有一个能打字的框」**，而不是「有没有
 * 一个叫查找的东西」；`getByLabelText` 答得上后者，答不上前者。
 */
const findField = () => screen.getByRole("textbox", { name: "查找" });
const replaceField = () => screen.getByLabelText("替换为");
const button = (name: string) => screen.getByRole("button", { name });
/**
 * 入口那颗。**它在正文上头那条编辑按钮条上，不在左栏**——作者 2026-09-09 实测把
 * 左栏那颗「章内查找」裁掉了（原话：「因此可以删去左上角的章内查找搜索框。」），
 * 查找搬去了离字更近的地方。功能没变，所以这一节其余每一条一个字都没动。
 *
 * 认的是这颗按钮的**无障碍名**，~~「查找」~~「章内查找」——它图标化之后同一天又
 * 改了一次名：屏幕另一头的「搜索全书」也是查找，两处同名读屏器分不开，所以这颗跟
 * 它的 `title` 对齐，多带「章内」两个字。屏幕上写着的中文一个字都没动（它本来就
 * 只有一个记号）。
 */
const findEntry = () => screen.getByRole("button", { name: "章内查找" });
const typeInto = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

/** 这一节的公用 props：三样回调都是假的，问的就是它们被怎么调的。 */
function bar(text: string) {
  const onTextChange = vi.fn();
  const onReveal = vi.fn();
  const onClose = vi.fn();
  render(
    <FindReplaceBar
      text={text}
      onTextChange={onTextChange}
      onReveal={onReveal}
      onClose={onClose}
    />,
  );
  return { onTextChange, onReveal, onClose };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("章内查找 · 算术", () => {
  it("一次前向扫描，命中互不重叠", () => {
    expect(findMatchesInChapter("老鸦老鸦老", "老鸦", false)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(findMatchesInChapter("aaaa", "aa", false)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    // 没有大小写之分的词走 `indexOf` 那条路，叠字同样不重叠。
    expect(findMatchesInChapter("哈哈哈哈哈", "哈哈", false)).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
    expect(findMatchesInChapter(THREE, "", false)).toEqual([]);
  });

  it("默认不区分大小写，开了就认大小写", () => {
    expect(findMatchesInChapter("Rain rain RAIN", "rain", false)).toHaveLength(
      3,
    );
    expect(findMatchesInChapter("Rain rain RAIN", "rain", true)).toEqual([
      { start: 5, end: 9 },
    ]);
  });

  it("前面有小写后变长的字和非 BMP 字，中文和混合词仍按原文偏移替换", () => {
    const text = "İ🌙青绫A青绫a";
    const matches = findMatchesInChapter(text, "青绫", false);
    expect(matches).toEqual([{ start: 3, end: 5 }, { start: 6, end: 8 }]);
    expect(replaceEveryMatch(text, matches, "月").text).toBe("İ🌙月A月a");
    expect(findMatchesInChapter(text, "青绫a", false)).toEqual([{ start: 3, end: 6 }, { start: 6, end: 9 }]);
    expect(findMatchesInChapter(text, "青绫a", true)).toEqual([{ start: 6, end: 9 }]);
  });

  it("纯子串，不认正则", () => {
    // 作者要找的是他写下的那些字。`.` 就是句点，不是「任意一个字」。
    expect(findMatchesInChapter("a.c abc", ".", false)).toEqual([
      { start: 1, end: 2 },
    ]);
  });

  it("「全部替换」在原文上一次扫完，不在自己的输出里再命中", () => {
    const text = "老鸦落在檐角。\n\n老鸦又叫了一声。";
    const done = replaceEveryMatch(text, findMatchesInChapter(text, "老鸦", false), "老鸦儿");
    expect(done.text).toBe("老鸦儿落在檐角。\n\n老鸦儿又叫了一声。");
    expect(done.edits).toHaveLength(2);
  });

  it("applyTextEdits 按给定的次序一次拼出结果", () => {
    expect(
      applyTextEdits("一二三四五", [
        { start: 1, end: 2, text: "贰" },
        { start: 3, end: 4, text: "肆" },
      ]),
    ).toBe("一贰三肆五");
  });

  it("散点替换之后，节拍范围按累计位移挪，圈住的还是同一段字", () => {
    const done = replaceEveryMatch(THREE, findMatchesInChapter(THREE, "他", false), "那个人");
    const start = THREE.indexOf(P2);
    const moved = shiftBeatRangesAcrossEdits(
      done.text,
      done.edits,
      [{ id: "b1", start, end: start + P2.length }],
      { b1: { start, end: start + P2.length } },
    );
    const range = moved.b1;
    expect(range).not.toBeNull();
    expect(done.text.slice(range!.start, range!.end)).toBe(P2);
  });
});

describe("章内查找 · 这一条", () => {
  /**
   * 判据 3。命中数是屏幕上唯一一处告诉作者「全部替换会动多少字」的地方——写死的、
   * 或者只算过一次的，都是在骗人。两句各问一半：第一句问它是不是真数出来的，第二句
   * 问换了词之后它跟不跟着变。
   */
  it("「共 M 处」是这一章的真实命中数，换了词就重算", () => {
    bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
    typeInto(findField(), "雨停");
    expect(screen.getByText("第 1 / 共 1 处")).toBeTruthy();
  });

  it("↑↓ 是循环，走到头绕回去", () => {
    const { onReveal } = bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    fireEvent.click(button("下一处"));
    expect(screen.getByText("第 2 / 共 3 处")).toBeTruthy();
    fireEvent.click(button("下一处"));
    expect(screen.getByText("第 3 / 共 3 处")).toBeTruthy();
    fireEvent.click(button("下一处"));
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
    fireEvent.click(button("上一处"));
    expect(screen.getByText("第 3 / 共 3 处")).toBeTruthy();
    // 每走一步都要把那一处交出去，正文那边才有东西可选中。
    expect(onReveal).toHaveBeenLastCalledWith({ start: 13, end: 14 });
  });

  it("Enter 与 Shift+Enter 走的是同一对方向", () => {
    bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(screen.getByText("第 2 / 共 3 处")).toBeTruthy();
    fireEvent.keyDown(findField(), { key: "Enter", shiftKey: true });
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
  });

  /** 查找框里打中文：选字那一下回车是在选词（`ime.ts`），不往下走一处；不带选字标记的回车照常走。 */
  it.each(COMPOSING)("输入法选字时回车（%s）不往下走，不带选字标记的回车走一处", (_name, composing) => {
    bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    fireEvent.keyDown(findField(), { key: "Enter", ...composing });
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();

    fireEvent.keyDown(findField(), { key: "Enter" });
    expect(screen.getByText("第 2 / 共 3 处")).toBeTruthy();
  });

  /**
   * 判据 4。测试**停在第 2 处上**再按「替换」：永远替第一处的写法在只有一处命中的
   * 章上和正确的写法一模一样，只有停在别处时才分得开。
   */
  it("「替换」替的是当前停着的那一处，不是第一处", () => {
    const { onTextChange } = bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    typeInto(replaceField(), "雪");
    fireEvent.click(button("下一处"));
    expect(screen.getByText("第 2 / 共 3 处")).toBeTruthy();
    fireEvent.click(button("替换"));
    expect(onTextChange).toHaveBeenCalledTimes(1);
    expect(onTextChange.mock.calls[0][0]).toBe(
      "雨落下来。\n\n雪停了。\n\n雨又落下来。",
    );
    expect(onTextChange.mock.calls[0][1]).toEqual([
      { start: 7, end: 8, text: "雪" },
    ]);
  });

  /**
   * EXP-BATCH4 单 20 · B5：换上去的字里还找得到要找的字时，替完停到换上去的字后面那一处（exp `h/p4/pure-probes.ts` 那两个例子）。~~停在原地那个序号上~~：
   * 张三 → 张三丰点三次成「张三丰丰丰说完，张三走了。」；不区分大小写时 iphone → iPhone 永远停在第一处。正文照 `onTextChange` 接回来（同作者那一页）。
   */
  function liveBar(initial: string) {
    const said: string[] = [];
    function Host() {
      const [text, setText] = useState(initial);
      return (
        <FindReplaceBar
          text={text}
          onTextChange={(next) => {
            said.push(next);
            setText(next);
          }}
          onReveal={() => {}}
          onClose={() => {}}
        />
      );
    }
    render(<Host />);
    return said;
  }

  it("张三 → 张三丰逐个替换两次：「张三丰说完，张三丰走了。」（~~「张三丰丰说完，张三走了。」~~），第一次替完停在第 2 处", () => {
    const said = liveBar("张三说完，张三走了。");
    typeInto(findField(), "张三");
    typeInto(replaceField(), "张三丰");
    fireEvent.click(button("替换"));
    expect(said.at(-1)).toBe("张三丰说完，张三走了。");
    expect(screen.getByText("第 2 / 共 2 处")).toBeTruthy();
    fireEvent.click(button("替换"));
    expect(said).toEqual(["张三丰说完，张三走了。", "张三丰说完，张三丰走了。"]);
  });

  it("不区分大小写 iphone → iPhone：替完走到下一处；最后一处替完照旧停在最后一处（同从前那样收尾）", () => {
    const said = liveBar("iphone 和 iphone。");
    typeInto(findField(), "iphone");
    typeInto(replaceField(), "iPhone");
    fireEvent.click(button("替换"));
    expect(said.at(-1)).toBe("iPhone 和 iphone。");
    expect(screen.getByText("第 2 / 共 2 处")).toBeTruthy();
    fireEvent.click(button("替换"));
    expect(said.at(-1)).toBe("iPhone 和 iPhone。");
    expect(screen.getByText("第 2 / 共 2 处")).toBeTruthy();
  });

  /**
   * 判据 2。**红在调用次数上**：按命中数发 N 次就是 N 次自动保存加 N 次节拍重映射，
   * 中间任何一步被作者的下一次输入截断，他就得到一份替了一半的稿子。
   */
  it("「全部替换」只发一次正文", () => {
    const { onTextChange } = bar("雨落下来。\n\n雨停了。\n\n雨又落下来。");
    typeInto(findField(), "雨");
    typeInto(replaceField(), "雪");
    fireEvent.click(button("全部替换"));
    expect(onTextChange).toHaveBeenCalledTimes(1);
    expect(onTextChange.mock.calls[0][0]).toBe(
      "雪落下来。\n\n雪停了。\n\n雪又落下来。",
    );
  });

  /**
   * 判据 5。「老鸦」换「老鸦儿」：换出来的字里还带着要找的字。找一处替一处再从头扫
   * 的写法会在自己的输出里再命中——**断言落在结果字符串上**，不是落在跑不完上。
   */
  it("「全部替换」不在自己换出来的字里再替一次", () => {
    const { onTextChange } = bar("老鸦落在檐角。\n\n老鸦又叫了一声。");
    typeInto(findField(), "老鸦");
    typeInto(replaceField(), "老鸦儿");
    fireEvent.click(button("全部替换"));
    expect(onTextChange).toHaveBeenCalledTimes(1);
    expect(onTextChange.mock.calls[0][0]).toBe(
      "老鸦儿落在檐角。\n\n老鸦儿又叫了一声。",
    );
  });

  /**
   * 判据 6。关掉是关掉。作者按 Esc 的时候以为自己在收起一条工具栏，不是在交一稿。
   */
  it("按 Esc 关掉，正文一个字都不写", () => {
    const { onTextChange, onClose } = bar("雨落下来。\n\n雨停了。");
    typeInto(findField(), "雨");
    typeInto(replaceField(), "雪");
    fireEvent.keyDown(findField(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onTextChange).not.toHaveBeenCalled();
  });

  it("区分大小写默认关着，拨上去命中数当场跟着变", () => {
    bar("Rain rain RAIN");
    typeInto(findField(), "rain");
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("区分大小写"));
    expect(screen.getByText("第 1 / 共 1 处")).toBeTruthy();
  });
});

describe("章内查找 · 接到正文上", () => {
  /**
   * 判据 7。「沈砚」在第三章正文里三处，在整本书的正文里四处（第一章还有一处）。
   * 把查找范围换成整本书，这一句当场红。
   */
  it("查的是当前这一章，不是整本书", () => {
    stub();
    openWriteSurface(work);
    fireEvent.click(findEntry());
    typeInto(findField(), "沈砚");
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
  });

  /**
   * 一章都没有的时候，正文那一列整个换成一句话，按钮条跟着不画——查找、复制、粘贴、
   * ✦ 这几颗要作用的那份正文根本不存在。这条问的还是原来那个问题（「点了没反应的
   * 按钮比没有按钮贵」），只是那颗按钮换了地方，所以问的对象也跟着换。
   */
  it("没有打开任何一章时，正文上头那条按钮条整个不画", () => {
    stub();
    render(
      <SessionProvider work={emptyWork} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    expect(screen.getByText("这个作品还没有任何卷章")).toBeTruthy();
    expect(screen.queryByRole("toolbar", { name: "正文编辑" })).toBeNull();
    expect(screen.queryByRole("button", { name: "章内查找" })).toBeNull();
    // 全书那一颗照旧在：它不需要一章打开着。
    expect(screen.getByRole("button", { name: /搜索全书/ })).toBeTruthy();
  });

  it("编辑器上按 ⌘F 打开这一条，并压掉浏览器自带的查找", () => {
    stub();
    openWriteSurface(work);
    expect(screen.queryByRole("textbox", { name: "查找" })).toBeNull();
    const notPrevented = fireEvent.keyDown(editorBox(), {
      key: "f",
      metaKey: true,
    });
    expect(notPrevented).toBe(false);
    expect(findField()).toBeTruthy();
  });

  /**
   * 通读清单 11（CONTROL 12-22 手试）：查找条开着、光标回到正文，再按 ⌘F——~~光标留在正文、接着打的字写进正文~~。现在光标回查找框、
   * 框里的字全选（接着打的字换掉它），这一条不关、替换为那一格的字照留。Ctrl+F（Windows）同一条路。
   */
  it.each([
    ["⌘F", { metaKey: true }],
    ["Ctrl+F", { ctrlKey: true }],
  ])("查找条开着时在正文上再按 %s：光标回查找框、全选框里的字，替换为照留、这一条不关", (_name, modifier) => {
    stub();
    openWriteSurface(work);
    fireEvent.keyDown(editorBox(), { key: "f", ...modifier });
    typeInto(findField(), "沈砚");
    typeInto(replaceField(), "沈砚儿");
    editorBox().focus();
    expect(document.activeElement).toBe(editorBox());
    const notPrevented = fireEvent.keyDown(editorBox(), { key: "f", ...modifier });
    expect(notPrevented).toBe(false);
    const needle = findField() as HTMLInputElement;
    expect(document.activeElement).toBe(needle);
    expect([needle.selectionStart, needle.selectionEnd]).toEqual([0, "沈砚".length]);
    expect((replaceField() as HTMLInputElement).value).toBe("沈砚儿");
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();
  });

  it("正文里选着一段字时按 ⌘F：那段字填进查找框；开着时再选一段再按，换成新选的那段", () => {
    stub();
    openWriteSurface(work);
    const first = editorBox().textContent ?? "";
    const at = first.indexOf("沈砚");
    expect(at).toBeGreaterThanOrEqual(0);
    const pick = (from: number, to: number) => {
      editorBox().focus();
      const range = selectManuscriptRange(editorBox(), from, to);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      fireEvent.mouseUp(editorBox());
    };
    pick(at, at + 2);
    fireEvent.keyDown(editorBox(), { key: "f", metaKey: true });
    const needle = findField() as HTMLInputElement;
    expect(needle.value).toBe("沈砚");
    expect(document.activeElement).toBe(needle);
    expect([needle.selectionStart, needle.selectionEnd]).toEqual([0, 2]);
    expect(screen.getByText("第 1 / 共 3 处")).toBeTruthy();

    const other = first.indexOf("青绫");
    expect(other).toBeGreaterThanOrEqual(0);
    pick(other, other + 2);
    fireEvent.keyDown(editorBox(), { key: "f", metaKey: true });
    expect(needle.value).toBe("青绫");
    expect(document.activeElement).toBe(needle);
    expect([needle.selectionStart, needle.selectionEnd]).toEqual([0, 2]);
  });

  it("输入法组字中按 ⌘F 不抢：光标留在正文，查找框里的字不动", () => {
    stub();
    openWriteSurface(work);
    fireEvent.keyDown(editorBox(), { key: "f", metaKey: true });
    typeInto(findField(), "沈砚");
    editorBox().focus();
    fireEvent.keyDown(editorBox(), { key: "f", metaKey: true, isComposing: true });
    expect(document.activeElement).toBe(editorBox());
    expect((findField() as HTMLInputElement).value).toBe("沈砚");
  });

  it("在正文上按 Esc 关掉这一条，包里一个字都没写", async () => {
    const calls = stub();
    openWriteSurface(work);
    fireEvent.keyDown(editorBox(), { key: "f", metaKey: true });
    typeInto(findField(), "沈砚");
    typeInto(replaceField(), "沈砚儿");
    fireEvent.keyDown(editorBox(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "查找" })).toBeNull();
    await waitFor(() =>
      expect(
        calls.filter(
          (call) => call.method !== "GET" && !call.url.startsWith("/api/agent/"),
        ),
      ).toHaveLength(0),
    );
  });

  /**
   * 判据 1。**这一单最重要的一条。**
   *
   * 一章三段，第一段和第三段各有一处「他」，中间那一段一处都没有，而那条节拍范围
   * 圈的正是中间那一段。「全部替换」的改动区间横跨第一段到第三段——常规通路把它
   * 当成一次连续改动，中间的偏移塌到区间两端，再被按整段吸附张开，那条只圈着第二
   * 段的范围会变成圈住整章。作者按一次「全部替换」，节拍标记静默作废。
   *
   * 所以这里不问「调用了哪个函数」，问的是**落库的那条范围圈住的是哪一段字**。
   */
  it("「全部替换」之后，节拍范围圈住的还是原来那一段", async () => {
    const calls = stub();
    openWriteSurface(workWithThreeParagraphs());
    fireEvent.click(findEntry());
    typeInto(findField(), "他");
    typeInto(replaceField(), "那个人");
    expect(screen.getByText("第 1 / 共 2 处")).toBeTruthy();
    fireEvent.click(button("全部替换"));

    const expected = [
      P1.replace("他", "那个人"),
      P2,
      P3.replace("他", "那个人"),
    ].join("\n\n");

    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.endsWith("/api/chapters/c3/text")),
      ).toHaveLength(1),
    );
    const stored = calls.find((call) =>
      call.url.endsWith("/api/chapters/c3/text"),
    );
    expect(stored?.body?.text).toBe(expected);

    // 范围和正文同一笔（BEATUNDO，合同 `contracts/text-with-ranges.json`）：~~另发一笔 beat-ranges~~。
    expect(
      calls.filter((call) => call.url.endsWith("/api/chapters/c3/beat-ranges")),
    ).toHaveLength(0);
    const ranges = (stored?.body?.beatRanges ?? []) as {
      beatId: string;
      range: BeatTextRange | null;
    }[];
    expect(ranges).toHaveLength(1);
    const range = ranges[0].range;
    expect(range).not.toBeNull();
    expect(expected.slice(range!.start, range!.end)).toBe(P2);
  });
});
