import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { work } from "../fixture";
import { UNNAMED_CHAPTER, normalizeChapterTitle } from "../model";
import { chapterPickerRows } from "../pickers";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 没起名的章在屏幕上是什么样。
 *
 * **空章名是 2026-09-10 那条裁决之后才第一次够得着的状态。** 在那之前号是作者自己
 * 写在章名前面的，「第三章 青绫纸」整条就是 `chapter.title`；号归系统管之后，章名
 * 只剩「青绫纸」那一半，而抬头本来就只写「第一章」的那些章，剥完号之后什么都不剩。
 *
 * 这不是边角情况，是**导入一本书的第一眼**：真从网上下下来的一本网文，抬头清一色
 * 是光号，整本全是空名。作者当天从三个办法（显示「第1章 未命名」／拿正文第一句当
 * 名字／把「第一章」原样留作章名）里挑了第一个，并点了这一屏：
 *
 * ```
 * 卷章树：
 *   第1章 未命名
 *   第2章 未命名
 *   第3章 青绫纸
 * ```
 *
 * 所以这个文件问的是同一件事的两面：**空名不许在屏幕上留白**，**号不许再搭着章名
 * 的便车**。两面都要逐处钉——它们各自有各自的画法，「改一处漏三处」在这一族里已经
 * 发生过一次。
 */

/**
 * §零 那本书。抬头是光号，只有第三章带了名字。
 *
 * 三行抬头就是 `backend/txt_import.py` 的 `split_manuscript` 认出来的那三个——那一
 * 头隔离跑过一次，出来的是 `[0] title=''`、`[1] title=''`、`[2] title='青绫纸'`。
 * 这里**不重写一遍那个切分器**，只走两端共用的那一条规矩：号从抬头里剥掉
 * （`normalizeChapterTitle`，后端那一份是 `_strip_chapter_number`）。
 */
const HEADINGS = ["第一章", "第二章", "第三章 青绫纸"] as const;

/**
 * 把那三个抬头落进样例书的前三章。
 *
 * 只换前三章的名字、别的一律照旧：整本换掉会连带把计划节点、对应正文、协作脉络指
 * 向的章一起搬空，那时候屏幕上空白的原因就不止一个了，这几条断言也就分不清自己在
 * 说什么。
 */
function importedWork(): Work {
  const titles = HEADINGS.map(normalizeChapterTitle);
  // 前提先核：这一族测试整个立在「剥完号之后前两章什么都不剩」上面。剥的规矩哪天
  // 松了（比如改成剥不干净就原样留着），下面每一条都还会绿，但它们守的东西已经没
  // 了——所以那件事在这里先红。
  expect(titles).toEqual(["", "", "青绫纸"]);
  return {
    ...work,
    chapters: work.chapters.map((chapter, index) =>
      index < titles.length ? { ...chapter, title: titles[index] } : chapter,
    ),
  };
}

function openWrite(source: Work) {
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
}

/** 创作页，外加一个读得到 `Session` 的探针（要用它挑中一个节拍）。 */
function openWriteWithSession(source: Work): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={source} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const heldRects = Range.prototype.getClientRects;
const heldRangeBox = Range.prototype.getBoundingClientRect;

/**
 * jsdom 没有排版：`Range.getClientRects()` 是空的，`measureBeatVisuals`
 * （`PlainTextManuscript.tsx`）拿不到一个 `height > 0 && width > 2` 的矩形就
 * `continue`，一块浮标都不渲染——**装了修与没装修，从外面看一模一样**。
 *
 * 只补这一样：浮标要的就是「这一段范围在屏幕上占了一块地方」，别的（滚动容器、
 * 编辑器的位置）全零也算数，摆到哪儿这一条不问。
 */
function installRangeGeometry() {
  const box = {
    top: 0,
    left: 0,
    right: 300,
    bottom: 20,
    width: 300,
    height: 20,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
  Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => box;
}

afterEach(() => {
  Range.prototype.getClientRects = heldRects;
  Range.prototype.getBoundingClientRect = heldRangeBox;
});

function openOutlinePane(source: Work) {
  render(
    <SessionProvider work={source} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(
    within(screen.getAllByRole("banner")[0]).getByRole("button", {
      name: "大纲",
    }),
  );
}

/** 创作页左栏那棵卷与章树。 */
const structure = () => screen.getAllByRole("complementary")[0];

/** 故事计划 · 大纲那一格左边那条快速道。 */
const rail = () => screen.getByRole("complementary", { name: "卷与章" });

describe("导入一本抬头全是光号的书", () => {
  /**
   * **这一条钉的是「不是空白」，不是「等于某个词」。**
   *
   * 一行高、一个字都没有的行在屏幕上读不出任何东西：作者分不清那是「这一章还没起
   * 名」还是「这里坏了」。所以先问整棵树上有没有哪一行是空的，再问那两行到底写着
   * 什么。
   */
  it("卷章树上那两章写着「未命名」，一行空白都没有", () => {
    openWrite(importedWork());

    // 号那一格由树自己画（`chapterHeading(...).number`），名字那一格只补空名的
    // 一半——两格加起来才是作者点头的那一屏。
    const rows = within(structure())
      .getAllByRole("button")
      .filter((button) => button.textContent?.includes(UNNAMED_CHAPTER));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("1");
    expect(rows[1].textContent).toContain("2");
    // 第三章带着名字，一个字都不许改成兜底词。
    expect(within(structure()).getByText("青绫纸")).toBeInTheDocument();
  });

  /**
   * 大纲那一格上号和名同一行，走的是 `chapterLabel` 那条路——变异：把接上去的
   * `chapterLabel` 换回 `chapter.title`，这一条就红成三行空按钮。
   */
  it("大纲那一格的快速道上是「第1章 未命名 / 第2章 未命名 / 第3章 青绫纸」", () => {
    openOutlinePane(importedWork());

    expect(
      within(rail()).getByRole("button", { name: "第1章 未命名" }),
    ).toBeInTheDocument();
    expect(
      within(rail()).getByRole("button", { name: "第2章 未命名" }),
    ).toBeInTheDocument();
    expect(
      within(rail()).getByRole("button", { name: "第3章 青绫纸" }),
    ).toBeInTheDocument();
  });

  /**
   * 章卡片的抬头。同一行右边只有字数，没有号——所以号拼在这一格里，和上面那条快速
   * 道是两处各接各的（`VolumesWorkbench` 的 `:290` 与 `:375`）。
   */
  it("章卡片的抬头上也带着号", () => {
    openOutlinePane(importedWork());

    const box = screen.getByRole("textbox", { name: "章纲 · 第1章 未命名" });
    const card = box.parentElement as HTMLElement;
    expect(within(card).getByText("第1章 未命名")).toBeInTheDocument();
  });

  /**
   * 挑位置那棵树一行只画一个 `label`，`TreePicker` 那边没有另开一格放号。空名的章
   * 在这里从前是**一行连字都没有**的可选项。
   */
  it("挑位置那棵树上，空名的章也是一行读得出来的字", () => {
    const rows = chapterPickerRows(importedWork()).filter(
      (row) => row.selectable && row.hint === "整章",
    );

    expect(rows.slice(0, 3).map((row) => row.label)).toEqual([
      "第1章 未命名",
      "第2章 未命名",
      "第3章 青绫纸",
    ]);
  });

  /**
   * 正文抬头把号和名画成两行，所以这里**只补名字那一半**（`UNNAMED_CHAPTER`），
   * 号那一行由 `chapterNumber` 自己画。一块 31px 高的空白看不出是「还没起名」还是
   * 「这里坏了」。
   */
  it("正文抬头上，名字那一行写着「未命名」，号那一行还在", () => {
    openWrite(importedWork());

    const heading = screen.getByRole("heading", { name: UNNAMED_CHAPTER });
    expect(heading).toBeInTheDocument();
    expect(screen.getByText("第1章")).toBeInTheDocument();
  });

  /**
   * 挑中一个节拍时，正文上浮起来的那一条（`PlainTextManuscript` 的 `chapterTitle`）。
   *
   * 它印的是「章 · 节拍 · N 段 · M 字」，**章那一格里没有另画的号**——和上面那条正文
   * 抬头不是一回事：抬头有两行的位置，这里只有一行。所以这一处走甲，整句由
   * `chapterLabel` 拼。
   *
   * 变异：`VariantAWrite` 的 `chapterTitle={chapterLabel}` 换回 `chapter.title`
   * → 这一格空成一个字都没有，这一条红。
   */
  it("挑中节拍时浮起来的那一条上，章那一格是「第1章 未命名」", () => {
    installRangeGeometry();
    const session = openWriteWithSession(importedWork());
    act(() => session().setBeatId("b1"));

    // 屏上写着这一句的不止一处（协作那栏的「本条脉络钉在：」也是同一句，那是第 12
    // 处）。认浮标那一条：同一行里还有节拍名和段/字数。
    const badge = screen
      .getAllByText(`第1章 ${UNNAMED_CHAPTER}`)
      .map((cell) => cell.parentElement as HTMLElement)
      .find((row) => /段 · \d+ 字/.test(row.textContent ?? ""));
    expect(badge).toBeDefined();
    expect(within(badge as HTMLElement).getByText("夜试")).toBeInTheDocument();
  });
});

describe("空章名与读屏", () => {
  /**
   * **`aria-label` 是一句孤零零念出来的话**，旁边没有号那一格可借。裸 `chapter.title`
   * 会让读屏器念成「章纲 · 」然后没了——一句话在冒号后面断掉，比念错还难查。
   *
   * 断的是「不以『章纲 · 』结尾」而不是「等于某个串」：这一条守的是**那句话不许断
   * 在半路**，兜底词换成别的字它照样该绿。
   */
  it("章名为空时，章纲框的读屏文本不以「章纲 · 」结尾", () => {
    openOutlinePane(importedWork());

    const labels = Array.from(
      document.querySelectorAll("textarea[aria-label^='章纲 · ']"),
    ).map((box) => box.getAttribute("aria-label") ?? "");
    // 正向对照：这一格真的画出来了。取不到框的话下面那句 `every` 是空真。
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.every((label) => !label.endsWith("章纲 · "))).toBe(true);
    expect(labels).toContain("章纲 · 第1章 未命名");
  });
});
