import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { manuscriptCharacterCount } from "../manuscript";
import { SessionProvider } from "../session";
import { VariantA } from "./VariantA";

/*
  包的是**真实现**：数出来的字照旧对，只多记一笔谁调了它、从哪一个文件调的。只比屏幕上的
  数拦不住「每次渲染重数一遍」——数得再多遍，结果也一样。

  **只认 `VolumesWorkbench.tsx` 发起的那几次**：协作格的上下文清单（`contextList.ts`）
  跟着 planWork 重算时也数当前章的正文，那是另一处、不在这一单里。
*/
const fromVolumes: string[] = [];
vi.mock("../manuscript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../manuscript")>();
  return {
    ...actual,
    manuscriptCharacterCount: vi.fn(
      (text: string, from: number, to: number) => {
        if (new Error().stack?.includes("VolumesWorkbench.tsx")) fromVolumes.push(text);
        return actual.manuscriptCharacterCount(text, from, to);
      },
    ),
  };
});

const bodies = new Set(work.chapters.map((chapter) => chapter.text));

/** 这一格数了几次某一章的正文（章纲那几处数的不算）。 */
function chapterBodyCounts(): number {
  return fromVolumes.filter((text) => bodies.has(text)).length;
}

/*
  ~~数出来的全书字数照旧在抬头上~~：那一条抬头作者 10-06 去掉了（全书字数随它没了）。每张章卡右边那个数还读同一份缓存，判据改问它。
*/
describe("大纲页 · 章的字数不随每个按键重数", () => {
  it("打章纲时一章正文都不重数；章卡上那个字数照旧对", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    // 探针接通了：第一次画这一格时每章都数过。
    expect(chapterBodyCounts()).toBeGreaterThan(0);
    const third = work.chapters.find((chapter) => chapter.id === "c3")!;
    const count = String(manuscriptCharacterCount(third.text, 0, third.text.length));
    const card = () => document.querySelector<HTMLElement>('[data-outline-row="c3"]')!;
    expect(within(card()).getByText(count)).toBeInTheDocument();
    fromVolumes.length = 0;

    const box = screen.getByRole("textbox", { name: "章纲 · 第2章 名册" });
    fireEvent.change(box, { target: { value: "一" } });
    fireEvent.change(box, { target: { value: "一二" } });
    fireEvent.change(box, { target: { value: "一二三" } });

    expect(chapterBodyCounts()).toBe(0);
    expect(within(card()).getByText(count)).toBeInTheDocument();
  });
});
