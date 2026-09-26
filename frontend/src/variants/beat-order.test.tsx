import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work as sample } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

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
