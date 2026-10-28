import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { setAppearance } from "../appearance";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * live 预览里的 diff 跟着「字」走（作者 2026-09-28：「diff 应该跟随显示设置的调整改变呈现」），走真组合：先把「字」调成字号 24、首行
 * 缩进 2、段距窄、宽度宽，看一眼平时的正文，再进 live 看一条正文改动——diff 那一块的字号、缩进、段距、宽度（外加字体、行高、墨色、
 * 底色和段落占位）逐项和平时正文一样。
 *
 * 这本书的第 3 章换成**单个 `\n` 分段**（作者那本书就是这样）：空行分段处不插占位，只有单个 `\n` 才看得出段距跟没跟。节拍清空——
 * 字变了范围就对不上，这一条不问节拍。
 */

const single: Work = {
  ...work,
  chapters: work.chapters.map((chapter) =>
    chapter.id === "c3" ? { ...chapter, text: chapter.text.replace(/\n\n/g, "\n"), beats: [] } : chapter,
  ),
};
const chapterText = single.chapters.find((chapter) => chapter.id === "c3")?.text ?? "";

const ITEM: ChangeItemView = {
  id: "a",
  versionRootId: "a",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", anchor: "浆色也对不上" },
  payload: { text: "浆色怎么也仿不出来" },
  rationale: "",
  base: { exists: true, chapter_id: "c3", text: chapterText },
  variantGroup: "g-a",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending",
};

function stub() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals([ITEM.id]));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/items")) return json([ITEM]);
      if (url.includes("/change-sets")) {
        return json([{ id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" }]);
      }
      if (url.includes("/change-items/")) return json(ITEM);
      void init;
      return json({ revision: 1 });
    }),
  );
}

/** 一块正文的排版：字那一层的行内样式、段落占位、列那一层的最大宽度、往上第一个带底色的那一层。 */
function layers(text: HTMLElement) {
  const column = text.parentElement as HTMLElement;
  let surface: HTMLElement | null = column;
  while (surface !== null && surface.style.background === "") surface = surface.parentElement;
  return {
    fontFamily: text.style.fontFamily,
    fontSize: text.style.fontSize,
    lineHeight: text.style.lineHeight,
    color: text.style.color,
    textIndent: text.style.textIndent,
    paragraphGap: text.style.getPropertyValue("--paragraph-gap"),
    gaps: [...text.querySelectorAll<HTMLElement>("[data-paragraph-gap]")].map((one) => one.style.cssText),
    maxWidth: column.style.maxWidth,
    background: surface?.style.background ?? "(没有)",
  };
}

describe("live 预览里的 diff 跟着「字」走（真组合）", () => {
  it("字号 24、首行缩进 2、段距窄、宽度宽：进 live 看一条正文改动，diff 那一块和平时正文逐项一样", async () => {
    setAppearance({ fontSize: 24, indent: 2, paragraphSpacing: "narrow", measure: "wide" });
    stub();
    render(
      <SessionProvider work={single} initialSurface="write">
        <VariantA />
      </SessionProvider>,
    );
    const structure = screen.getAllByRole("complementary")[0];
    const row = within(structure).getByText("青绫纸").closest("button");
    if (row === null) throw new Error("章名不在一颗按钮里");
    fireEvent.click(row);
    enterLiveThread();

    // 平时的正文：先看一眼。
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const plain = layers(editor);
    expect(plain.fontSize).toBe("24px");
    expect(plain.textIndent).toBe("2em each-line");
    expect(plain.paragraphGap).toBe("4px");
    expect(plain.maxWidth).toBe("900px");
    // 单个 `\n` 分段处都有占位（不然下面比的是两份空表）。
    expect(plain.gaps.length).toBeGreaterThan(0);

    // 进 live，看那一条正文改动。
    const panel = screen.getByRole("region", { name: "提议列表" });
    await waitFor(() => expect(screen.getByText("待处理 1 条")).toBeInTheDocument());
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "进入 live mode" }));
    /*
      ~~逐字 diff 把删的、增的交错摆着，屏幕上是「浆色怎么也对仿不上出来」~~——这一处三处改动、夹缝各一个字，按段判是上下对照（作者
      10-06）：那一段原文在上、改后在下。等的是「改后」那一块画上了。段落占位照旧只落在真的换行上：原文、改后两块之间是一道块级的
      间距，不是换行，所以占位和平时正文一样多。
    */
    await waitFor(() =>
      expect(within(screen.getByLabelText("正文预览")).getByRole("group", { name: "改后" }).textContent).toContain(
        "浆色怎么也仿不出来",
      ),
    );
    const preview = screen.getByLabelText("正文预览");

    expect(layers(preview)).toEqual(plain);
  });
});
