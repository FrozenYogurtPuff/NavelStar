import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work as sample } from "../fixture";
import { narrativeIndex } from "../model";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";
import { railButton } from "./railTestKit";

/**
 * 章下节拍按正文里的次序摆（作者 2026-09-27：「章节下的节拍显示顺序调整，永远按照正文中的顺序显示，最早的文本区域显示第一个节拍，
 * 最晚的显示最后一个」）。只改摆的次序，存下的 `position` 不动。
 *
 * 夹具：样例书第 3 章三拍（雨停 [0,37)、未拆的信、南市火光，正文里就是这个次序），**position 倒过来**；再加一拍没范围的
 * 「还没写的一拍」，position 排第一。
 */
function reordered(): Work {
  return {
    ...sample,
    chapters: sample.chapters.map((chapter) => {
      if (chapter.id !== "c3") return chapter;
      const [b4, b5, b6] = chapter.beats;
      return {
        ...chapter,
        beats: [
          { ...b6, position: 1 },
          { ...b4, id: "b9", title: "还没写的一拍", range: null, position: 0 },
          { ...b5, position: 2 },
          { ...b4, position: 3 },
        ],
      };
    }),
  };
}

describe("左侧「卷与章」树 · 章下节拍的次序", () => {
  it("按正文里的起点排（最早的在前）；没定范围的排最后；存下的 position 一个没动", () => {
    const book = reordered();
    render(
      <SessionProvider work={book} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText("青绫纸").closest("button");
    if (row === null) throw new Error("章名不在一颗按钮里");
    fireEvent.click(row);

    const ids = [...structure.querySelectorAll<HTMLElement>("[data-beat-row]")].map((one) => one.dataset.beatRow);
    expect(ids).toEqual(["b4", "b5", "b6", "b9"]);
    // 只是摆的次序：夹具里那几拍的 position 原样。
    expect(book.chapters.find((one) => one.id === "c3")?.beats.map((one) => [one.id, one.position])).toEqual([
      ["b6", 1],
      ["b9", 0],
      ["b5", 2],
      ["b4", 3],
    ]);
  });
});

/** 左侧「卷与章」树里第 3 章下那几拍，照 DOM 的先后。 */
function treeBeatTitles(structure: HTMLElement): string[] {
  return [...structure.querySelectorAll<HTMLElement>("[data-beat-row]")].map((one) => {
    const beat = reordered()
      .chapters.find((chapter) => chapter.id === "c3")
      ?.beats.find((item) => item.id === one.dataset.beatRow);
    if (beat === undefined) throw new Error(`树里多出一拍：${one.dataset.beatRow}`);
    return beat.title;
  });
}

describe("节拍的先后一律按正文（调度员 09-27）", () => {
  it("挑正文位置的那棵选择树，章下节拍的次序 = 左侧「卷与章」树的次序", () => {
    render(
      <SessionProvider work={reordered()} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText("青绫纸").closest("button");
    if (row === null) throw new Error("章名不在一颗按钮里");
    fireEvent.click(row);
    const tree = treeBeatTitles(structure);
    expect(tree).toEqual(["雨停", "未拆的信", "南市火光", "还没写的一拍"]);

    // 计划页上给节点挂一处正文，打开「选择对应正文位置」那棵树。
    fireEvent.click(railButton("故事线"));
    fireEvent.click(screen.getByRole("button", { name: "＋ 添加" }));
    fireEvent.click(screen.getByRole("button", { name: "选择对应正文位置" }));
    const dialog = screen.getByRole("dialog");
    // 弹窗里有节拍的章一打开就是摊开的（「展开」那颗是开关，再点就收起来了）。
    const picked = within(dialog)
      .getAllByRole("button")
      .map((one) => one.getAttribute("aria-label") ?? "")
      .map((label) => label.replace(/^选择 /, ""))
      .filter((label) => tree.includes(label));
    expect(picked).toEqual(tree);
  });

  it("叙事上的先后跟着正文走：position 在前、正文在后的那一拍比较起来也在后；没定范围的在这一章所有有范围的之后", () => {
    const book = reordered();
    const at = (beatId: string) => narrativeIndex(book, { chapterId: "c3", beatId });
    // 南市火光 position 1、雨停 position 3——按 position 南市火光在前；正文里雨停在最前。
    expect(at("b4")).toBeLessThan(at("b6"));
    // 还没写的一拍 position 0，照样排在三拍有范围的后面、下一章前面。
    expect(at("b9")).toBeGreaterThan(at("b6"));
    expect(at("b9")).toBeLessThan(narrativeIndex(book, { chapterId: "c4", beatId: null }));
    expect(["b4", "b5", "b6", "b9"].map(at)).toEqual([...["b4", "b5", "b6", "b9"].map(at)].sort((a, b) => a - b));
  });
});
