import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";

/*
  包的是**真实现**：数出来的字照旧对，只多记一笔是从哪个文件调的。只比屏幕上的数拦不住
  「每次重建清单都把正文重数一遍」——数多少遍，结果都一样。

  **只认 `contextList.ts` 发起的那几次**：大纲页自己的字数另有一条判据
  （`VolumesWorkbench.count.test.tsx`）。
*/
const fromContextList: string[] = [];
vi.mock("./manuscript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./manuscript")>();
  return {
    ...actual,
    manuscriptCharacterCount: vi.fn(
      (text: string, from: number, to: number) => {
        if (new Error().stack?.includes("contextList.ts")) fromContextList.push(text);
        return actual.manuscriptCharacterCount(text, from, to);
      },
    ),
  };
});

const bodies = work.chapters.map((chapter) => chapter.text).filter((text) => text.length > 0);

/**
 * 清单数了几次正文：整章，或者从某一章里切出来的结尾几段。章纲、卷纲那几格的字数不算——
 * 打的正是那一份，它变了就该重数。
 */
function manuscriptCounts(): number {
  return fromContextList.filter(
    (text) => text.length > 0 && bodies.some((body) => body.includes(text)),
  ).length;
}

describe("协作格上下文清单 · 打章纲不重数正文", () => {
  it("大纲页打章纲时清单照样重建，但一章正文、一段结尾都不再数", () => {
    render(
      <SessionProvider work={work} initialSurface="plan">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    // 探针接通了：协作格挂着，第一次建清单时正文数过。
    expect(manuscriptCounts()).toBeGreaterThan(0);
    fromContextList.length = 0;

    const box = screen.getByRole("textbox", { name: "章纲 · 第2章 名册" });
    fireEvent.change(box, { target: { value: "一" } });
    fireEvent.change(box, { target: { value: "一二" } });
    fireEvent.change(box, { target: { value: "一二三" } });

    expect(manuscriptCounts()).toBe(0);
  });
});
