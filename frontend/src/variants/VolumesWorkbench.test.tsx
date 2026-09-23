import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { PlainTextManuscript } from "../PlainTextManuscript";
import { SessionProvider, useSession } from "../session";
import { VariantA } from "./VariantA";

let observedSession: ReturnType<typeof useSession> | null = null;

function SessionProbe() {
  observedSession = useSession();
  return null;
}

function session(): ReturnType<typeof useSession> {
  if (observedSession === null) throw new Error("SessionProbe 还没有挂载");
  return observedSession;
}

function openOutlinePane() {
  observedSession = null;
  render(
    <SessionProvider work={work} initialSurface="plan">
      <SessionProbe />
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "大纲" }));
}

function expandButton(chapterNumber: number) {
  return screen.getByRole("button", {
    name: `展开第${chapterNumber}章全屏编辑`,
  });
}

function documentEditor(chapterNumber: number) {
  return screen.getByRole("textbox", { name: `第${chapterNumber}章章纲` });
}

function writeOutline(editor: HTMLElement, text: string) {
  editor.textContent = text;
  fireEvent.input(editor);
}

function sentWrites() {
  return vi.mocked(globalThis.fetch).mock.calls.flatMap(([input, init]) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET") return [];
    return [
      {
        method,
        url: String(input instanceof Request ? input.url : input),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as unknown)
            : null,
      },
    ];
  });
}

async function settleWithoutAdvancingTimers() {
  for (let round = 0; round < 8; round += 1) {
    await act(async () => undefined);
  }
}

function expectOnlyChapterTwoOutlineWrite(text: string) {
  const chapterWrites = sentWrites().filter(({ url }) =>
    url.startsWith("/api/chapters/c2/"),
  );
  expect(chapterWrites).toEqual([
    {
      method: "PUT",
      url: "/api/chapters/c2/outline",
      body: { text },
    },
  ]);
  expect(
    chapterWrites.some(({ url }) => url === "/api/chapters/c2/text"),
  ).toBe(false);
}

describe("VolumesSurface · 章纲文档态", () => {
  it("普通态每章标题行是命名 group，展开按钮为 28×28 且只画两支对角向外箭头", () => {
    openOutlinePane();

    const first = expandButton(1);
    const second = expandButton(2);
    const firstHeading = first.closest('[data-chapter-heading="c1"]');

    expect(firstHeading).not.toBeNull();
    expect(firstHeading?.className).toContain("group/chapter");
    expect(first).toHaveAttribute("type", "button");
    expect(first).toHaveAttribute("title", "展开第1章全屏编辑");
    expect(second).toHaveAccessibleName("展开第2章全屏编辑");
    expect(first.className).toContain("h-7");
    expect(first.className).toContain("w-7");
    expect(first.className).toContain("opacity-0");
    expect(first.className).toContain("group-hover/chapter:opacity-100");
    expect(first.className).toContain("group-focus-within/chapter:opacity-100");
    expect(first.className).toContain("focus-visible:opacity-100");

    const icon = first.querySelector('[data-testid="fullscreen-expand-icon"]');
    expect(icon).toBeInTheDocument();
    expect(
      Array.from(icon?.querySelectorAll("path") ?? [], (path) =>
        path.getAttribute("d"),
      ),
    ).toEqual([
      "M9.5 2.5h4v4M13.5 2.5 9 7",
      "M6.5 13.5h-4v-4M2.5 13.5 7 9",
    ]);
    expect(first).not.toHaveTextContent("展开");
  });

  it("点击第2章后只渲染第2章的真实文档编辑面，TopBar 保留而清单与侧栏离开 DOM", () => {
    openOutlinePane();
    fireEvent.click(expandButton(2));

    const document = screen.getByRole("region", {
      name: "第2章章纲文档",
    });
    const editor = documentEditor(2);

    expect(screen.getByRole("banner")).toBeInTheDocument();
    // 章纲与资料正文都必须落到同一个共享文档态骨架，不能各复制一份 header/退出控制。
    expect(document).toHaveAttribute("data-document-editor-mode", "");
    expect(document).toHaveTextContent("第 2 章 · 章纲");
    expect(document).toHaveTextContent("名册");
    expect(document.className).not.toContain("fixed");
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(editor).toHaveFocus();
    const shrink = screen.getByRole("button", {
      name: "退出第2章全屏编辑",
    });
    expect(shrink).toBeVisible();
    expect(shrink).toHaveAttribute("title", "退出第2章全屏编辑");
    expect(shrink.className).toContain("h-7");
    expect(shrink.className).toContain("w-7");
    const shrinkIcon = shrink.querySelector(
      '[data-testid="fullscreen-shrink-icon"]',
    );
    expect(
      Array.from(shrinkIcon?.querySelectorAll("path") ?? [], (path) =>
        path.getAttribute("d"),
      ),
    ).toEqual([
      "M13.5 2.5 9 7M9 3v4h4",
      "M2.5 13.5 7 9M3 9h4v4",
    ]);

    expect(
      screen.queryByRole("textbox", { name: "章纲 · 第2章 名册" }),
    ).toBeNull();
    expect(screen.queryByRole("textbox", { name: "章纲 · 第1章 入司" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "卷与章" })).toBeNull();
    expect(
      screen.queryByRole("complementary", { name: "统一侧边栏" }),
    ).toBeNull();
    expect(screen.queryByText("卷一 · 青绫", { exact: true })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "展开第1章全屏编辑" }),
    ).toBeNull();
  });

  it("真实 contenteditable 输入只改 planWork 的章纲，不碰正文草稿或正文写接口", async () => {
    vi.useFakeTimers();
    try {
      openOutlinePane();
      const bodyBefore = session().planWork.chapters.find(
        (chapter) => chapter.id === "c2",
      )?.text;
      const draftBefore = session().drafts.c2;
      fireEvent.click(expandButton(2));
      vi.mocked(globalThis.fetch).mockClear();

      const editor = documentEditor(2);
      writeOutline(editor, "名册里少掉的那一页，要在雨停前找到。");

      expect(
        session().planWork.chapters.find((chapter) => chapter.id === "c2")
          ?.outline,
      ).toBe("名册里少掉的那一页，要在雨停前找到。");
      expect(session().planWork.chapters.find((chapter) => chapter.id === "c2")?.text).toBe(
        bodyBefore,
      );
      expect(session().drafts.c2).toBe(draftBefore);
      expect(sentWrites()).toEqual([]);

      fireEvent.blur(editor);
      await settleWithoutAdvancingTimers();
      expectOnlyChapterTwoOutlineWrite(
        "名册里少掉的那一页，要在雨停前找到。",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("点收起立即 flush，并恢复列表滚动、展开按钮焦点与 compact textarea 内容", async () => {
    vi.useFakeTimers();
    try {
      openOutlinePane();
      const pane = screen.getByTestId("volumes-list-scroll");
      pane.scrollTop = 137;
      const second = expandButton(2);
      second.focus();
      fireEvent.click(second);
      vi.mocked(globalThis.fetch).mockClear();

      writeOutline(documentEditor(2), "收起前要落进包里的章纲。");
      expect(sentWrites()).toEqual([]);
      fireEvent.click(
        screen.getByRole("button", { name: "退出第2章全屏编辑" }),
      );
      await settleWithoutAdvancingTimers();

      expectOnlyChapterTwoOutlineWrite("收起前要落进包里的章纲。");
      expect(screen.queryByRole("region", { name: "第2章章纲文档" })).toBeNull();
      expect(screen.getByTestId("volumes-list-scroll")).toHaveProperty(
        "scrollTop",
        137,
      );
      expect(expandButton(2)).toHaveFocus();
      expect(
        screen.getByRole("textbox", { name: "章纲 · 第2章 名册" }),
      ).toHaveValue("收起前要落进包里的章纲。");
      expect(
        screen.getByRole("complementary", { name: "统一侧边栏" }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("Escape 立即 flush，并退出文档态后恢复展开按钮焦点", async () => {
    vi.useFakeTimers();
    try {
      openOutlinePane();
      fireEvent.click(expandButton(2));
      vi.mocked(globalThis.fetch).mockClear();

      writeOutline(documentEditor(2), "Escape 也必须提交这一笔。");
      expect(sentWrites()).toEqual([]);
      fireEvent.keyDown(document, { key: "Escape" });
      await settleWithoutAdvancingTimers();

      expectOnlyChapterTwoOutlineWrite("Escape 也必须提交这一笔。");
      expect(screen.queryByRole("region", { name: "第2章章纲文档" })).toBeNull();
      expect(expandButton(2)).toHaveFocus();
      expect(
        screen.getByRole("textbox", { name: "章纲 · 第2章 名册" }),
      ).toHaveValue("Escape 也必须提交这一笔。");
    } finally {
      vi.useRealTimers();
    }
  });

  it("目标章在文档态消失时安全退出，并在 DELETE 前 flush 待写章纲", async () => {
    openOutlinePane();
    fireEvent.click(expandButton(2));

    const clearedTextRefs = work.nodes.flatMap((node) =>
      node.textRefs
        .filter(
          (ref) =>
            ref.from.chapterId === "c2" || ref.to.chapterId === "c2",
        )
        .map((ref) => ref.id),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        const body =
          method === "GET" && url === "/api/chapters/c2/delete-impact"
            ? { textRefs: clearedTextRefs.length, planNodes: 0, beats: 1, threads: 0 }
            : method === "DELETE" && url === "/api/chapters/c2"
              ? {
                  revision: 3,
                  deleted: ["c2"],
                  cleared: { textRefs: clearedTextRefs, beats: ["b3"] },
                }
              : { revision: 2 };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    writeOutline(documentEditor(2), "删除前仍要先保存的章纲。");
    await act(async () => {
      expect(await session().deleteChapter("c2", () => true)).toBe(true);
    });
    await settleWithoutAdvancingTimers();

    expect(screen.queryByRole("region", { name: "第2章章纲文档" })).toBeNull();
    expect(screen.queryByText("名册", { exact: true })).toBeNull();
    expect(screen.getByTestId("volumes-list-scroll")).toBeInTheDocument();
    expect(
      screen.getByRole("complementary", { name: "统一侧边栏" }),
    ).toBeInTheDocument();

    const chapterRequests = vi
      .mocked(globalThis.fetch)
      .mock.calls.map(([input, init]) => ({
        method: (init?.method ?? "GET").toUpperCase(),
        url: String(input instanceof Request ? input.url : input),
      }))
      .filter(({ url }) => url.startsWith("/api/chapters/c2"));
    expect(chapterRequests).toEqual(
      expect.arrayContaining([
        { method: "PUT", url: "/api/chapters/c2/outline" },
        { method: "GET", url: "/api/chapters/c2/delete-impact" },
        { method: "DELETE", url: "/api/chapters/c2" },
      ]),
    );
    expect(
      chapterRequests.findIndex(({ method }) => method === "PUT"),
    ).toBeLessThan(
      chapterRequests.findIndex(({ method }) => method === "DELETE"),
    );
  });
});

describe("PlainTextManuscript · 通用化 props 的默认值", () => {
  it("未传覆盖项时仍叫章节正文，并保留原来的占位文案", () => {
    render(
      <PlainTextManuscript
        chapterKey="c1"
        chapterTitle="第一章"
        text=""
        resetSelectionToken={0}
        onTextChange={() => undefined}
      />,
    );

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    expect(editor).toHaveAttribute("aria-placeholder", "在这里开始写这一章……");
    expect(editor).toHaveAttribute("data-placeholder", "在这里开始写这一章……");
  });
});
