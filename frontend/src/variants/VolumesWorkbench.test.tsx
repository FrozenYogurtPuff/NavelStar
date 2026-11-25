import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { PlainTextManuscript } from "../PlainTextManuscript";
import { SessionProvider, useSession } from "../session";
import { DocumentEditorMode } from "./DocumentEditorMode";
import { VariantA } from "./VariantA";
import { withoutBase } from "../test-fixtures/withoutBase";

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
            ? (withoutBase(JSON.parse(init.body)) as unknown)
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

  it("点击第2章后中间换成第2章的真实文档编辑面，TopBar、卷与章快速道、统一侧边栏与协作格都留着", () => {
    openOutlinePane();
    fireEvent.click(expandButton(2));

    const document = screen.getByRole("region", {
      name: "第2章章纲文档",
    });
    const editor = documentEditor(2);

    // ~~顶栏（`banner`）还在~~：作者 11-14 批的左侧导航拆了顶栏，换页那一条是最左边的图标栏，照样还在。
    expect(screen.getByRole("navigation", { name: "页面" })).toBeInTheDocument();
    // 章纲与参考资料正文都必须落到同一个共享文档态骨架，不能各复制一份 header/退出控制。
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
    expect(screen.queryByTestId("volumes-list-scroll")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "展开第1章全屏编辑" }),
    ).toBeNull();
    // 作者 2026-09-23：「全屏时协作栏和两边的侧边栏都应该留着」。
    const rail = screen.getByRole("complementary", { name: "卷与章" });
    expect(
      within(rail).getByRole("button", { name: "第2章 名册" }),
    ).toHaveAttribute("aria-current", "true");
    expect(
      within(rail).getByRole("button", { name: "第1章 入司" }),
    ).not.toHaveAttribute("aria-current");
    const sidebar = screen.getByRole("complementary", { name: "统一侧边栏" });
    expect(sidebar.querySelector('[data-collab-slot="pane"]')).not.toBeNull();
    // 全书字数只在总览的抬头上画。
    expect(screen.queryByText(/^\d+ 字$/)).toBeNull();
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

  it("单编模式里在快速道点另一章：先落下这一章的章纲，再换成那一章接着编", async () => {
    vi.useFakeTimers();
    try {
      openOutlinePane();
      fireEvent.click(expandButton(2));
      vi.mocked(globalThis.fetch).mockClear();

      writeOutline(documentEditor(2), "换章之前必须落盘的章纲。");
      expect(sentWrites()).toEqual([]);
      // `fireEvent.click` 不挪焦点：编辑器不失焦，失焦那一次排空替不了切章这一次。
      fireEvent.click(
        within(screen.getByRole("complementary", { name: "卷与章" })).getByRole(
          "button",
          { name: "第3章 青绫纸" },
        ),
      );
      await settleWithoutAdvancingTimers();

      expectOnlyChapterTwoOutlineWrite("换章之前必须落盘的章纲。");
      expect(screen.queryByRole("region", { name: "第2章章纲文档" })).toBeNull();
      expect(
        screen.getByRole("region", { name: "第3章章纲文档" }),
      ).toBeInTheDocument();
      expect(documentEditor(3)).toHaveFocus();
      const rail = screen.getByRole("complementary", { name: "卷与章" });
      expect(
        within(rail).getByRole("button", { name: "第3章 青绫纸" }),
      ).toHaveAttribute("aria-current", "true");
      expect(
        within(rail).getByRole("button", { name: "第2章 名册" }),
      ).not.toHaveAttribute("aria-current");
      expect(
        session().planWork.chapters.find((chapter) => chapter.id === "c3")
          ?.outline,
      ).not.toBe("换章之前必须落盘的章纲。");
    } finally {
      vi.useRealTimers();
    }
  });

  it("换过章再缩小：折着的那一卷展开，焦点回到最后编的那一章，列表把它滚到中间", async () => {
    openOutlinePane();
    const volumeTwo = screen.getByRole("button", { name: /卷二 · 未名/, expanded: true });
    fireEvent.click(volumeTwo);
    expect(screen.queryByRole("button", { name: "展开第7章全屏编辑" })).toBeNull();
    const pane = screen.getByTestId("volumes-list-scroll");
    pane.scrollTop = 137;
    fireEvent.click(expandButton(2));

    fireEvent.click(
      within(screen.getByRole("complementary", { name: "卷与章" })).getByRole(
        "button",
        { name: "第7章 旧档重启" },
      ),
    );
    expect(screen.getByRole("region", { name: "第7章章纲文档" })).toBeInTheDocument();

    // jsdom 没有排版：给那一格和那颗按钮各一个位置，才量得出「滚到哪」。
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === "volumes-list-scroll") {
          return DOMRect.fromRect({ x: 0, y: 100, width: 600, height: 600 });
        }
        if (this.getAttribute("aria-label") === "展开第7章全屏编辑") {
          return DOMRect.fromRect({ x: 0, y: 1000, width: 28, height: 28 });
        }
        return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
      });
    try {
      fireEvent.click(screen.getByRole("button", { name: "退出第7章全屏编辑" }));
    } finally {
      rect.mockRestore();
    }

    expect(expandButton(7)).toHaveFocus();
    // 137（点开前的位置）+ 1000 - 100（按钮在这一格里的位置）- (600 - 28) / 2（居中）
    expect(screen.getByTestId("volumes-list-scroll").scrollTop).toBe(751);
  });

  it("卷纲也有单编模式：输入只写那一卷的卷纲，快速道能在卷纲与章纲之间换", async () => {
    vi.useFakeTimers();
    try {
      openOutlinePane();
      fireEvent.click(
        screen.getByRole("button", { name: "展开卷一 · 青绫卷纲全屏编辑" }),
      );
      const region = screen.getByRole("region", { name: "卷一 · 青绫卷纲文档" });
      expect(region).toHaveTextContent("卷纲");
      const editor = screen.getByRole("textbox", { name: "卷一 · 青绫卷纲" });
      expect(editor).toHaveFocus();
      const rail = screen.getByRole("complementary", { name: "卷与章" });
      // 上面一排卷胶囊和下面那棵树里的卷名同名；「正开着」标在树里那一行上。
      expect(
        within(rail)
          .getAllByRole("button", { name: "卷一 · 青绫" })
          .filter((button) => button.getAttribute("aria-current") === "true"),
      ).toHaveLength(1);
      vi.mocked(globalThis.fetch).mockClear();

      writeOutline(editor, "这一卷收在认纸那一夜。");
      expect(
        session().planWork.volumes.find((volume) => volume.id === "v1")?.outline,
      ).toBe("这一卷收在认纸那一夜。");
      fireEvent.click(within(rail).getByRole("button", { name: "第1章 入司" }));
      await settleWithoutAdvancingTimers();

      // 协作格挂着，它自己会发请求；这里只数纲目那两条写接口。
      expect(
        sentWrites().filter(({ url }) => /^\/api\/(volumes|chapters)\//.test(url)),
      ).toEqual([
        {
          method: "PUT",
          url: "/api/volumes/v1/outline",
          body: { text: "这一卷收在认纸那一夜。" },
        },
      ]);
      expect(screen.getByRole("region", { name: "第1章章纲文档" })).toBeInTheDocument();

      // 点的是胶囊那一颗：胶囊在单编模式里一样是「换到那一卷」。
      fireEvent.click(within(rail).getAllByRole("button", { name: "卷二 · 未名" })[0]);
      expect(screen.getByRole("region", { name: "卷二 · 未名卷纲文档" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "退出卷二 · 未名卷纲全屏编辑" }));
      expect(
        screen.getByRole("button", { name: "展开卷二 · 未名卷纲全屏编辑" }),
      ).toHaveFocus();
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
    // 删的是第 2 章「名册」：它在哪儿都不该再有。当前章（第 1 章）底下有一拍也叫「名册」（fixture 的 b2），大纲里列当前章节拍
    // 那一列（`[data-outline-beats]`）照样画它，那不是这一章。
    expect(
      screen.queryAllByText("名册", { exact: true }).filter((node) => node.closest("[data-outline-beats]") === null),
    ).toEqual([]);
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

/**
 * EXP-BATCH4 单 20 · B6：卷纲页上章号和章树一把尺（`chapterHeading`，按卷的次序数）。~~`work.chapters.findIndex + 1`~~：新卷里第一章落在数组开头
 * （`insertChapterAt`「一章都还没有的卷就落在数组开头」），调卷序不挪 `chapters`——两种都是会话里改的，到刷新前章卡抬头写第 9 章、按钮和全屏编辑写第 1 章。
 * 三处一起问：章卡抬头（章树同一个 `chapterLabel`）、展开按钮、全屏编辑（抬头、编辑框、区域、退出钮）。
 */
describe("卷纲页的章号同章树（EXP-BATCH4 单 20 · B6）", () => {
  function expectSameNumber(chapterId: string, number: number, title: string) {
    const heading = document.querySelector<HTMLElement>(`[data-chapter-heading="${chapterId}"]`);
    if (heading === null) throw new Error(`卷纲页上没有 ${chapterId} 那张章卡`);
    expect(within(heading).getByText(`第${number}章 ${title}`)).toBeTruthy();
    const expand = within(heading).getByRole("button", { name: `展开第${number}章全屏编辑` });
    expect(expand.getAttribute("title")).toBe(`展开第${number}章全屏编辑`);
    fireEvent.click(expand);
    expect(screen.getByText(`第 ${number} 章 · 章纲`)).toBeTruthy();
    expect(screen.getByRole("region", { name: `第${number}章章纲文档` })).toBeTruthy();
    expect(documentEditor(number)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `退出第${number}章全屏编辑` }));
  }

  it("新增一卷、在里面加一章：卡头、展开按钮、全屏编辑都是第 9 章（~~按钮、全屏编辑说第 1 章~~）", async () => {
    openOutlinePane();
    let created = "";
    await act(async () => {
      session().addVolume({ id: "v3", position: 2, title: "卷三 · 新卷", outline: "" });
    });
    await act(async () => {
      created = session().createChapter("新卷第一章", "v3");
    });
    // 落在数组开头（`insertChapterAt`），叙事次序上是第 9 章：两把尺在这一章上分得开。
    expect(session().bookWork.chapters[0].id).toBe(created);
    expectSameNumber(created, 9, "新卷第一章");
    // 原来的第 1 章没被挤成两个「第 1 章」。
    expect(screen.getAllByRole("button", { name: "展开第1章全屏编辑" })).toHaveLength(1);
    expectSameNumber("c1", 1, "入司");
  });

  it("调卷序（卷二挪到卷一前面）：卷二第一章成了第 1 章，卷一第一章成了第 3 章（~~还是第 7 章、第 1 章~~）", async () => {
    openOutlinePane();
    await act(async () => {
      session().reorderVolumes(["v2", "v1"]);
    });
    const c7 = work.chapters.find((one) => one.id === "c7");
    if (c7 === undefined) throw new Error("样例书里没有 c7");
    expectSameNumber("c7", 1, c7.title);
    expectSameNumber("c1", 3, "入司");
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

describe("DocumentEditorMode · 编辑区可以整块换掉", () => {
  it("给了 body 就不画编辑器，抬头与收起照旧", () => {
    const onClose = vi.fn();
    render(
      <DocumentEditorMode
        regionLabel="第2章章纲文档"
        eyebrow="第 2 章 · 章纲"
        title="名册"
        countLabel="章纲 0 字"
        closeLabel="退出第2章全屏编辑"
        onClose={onClose}
        chapterKey="chapter-outline:c2"
        chapterTitle="第2章 名册"
        text="不该被画出来的章纲"
        editorLabel="第2章章纲"
        placeholder=""
        onTextChange={() => undefined}
        onBlur={() => undefined}
        body={<div data-testid="replacement">预览</div>}
      />,
    );

    const region = screen.getByRole("region", { name: "第2章章纲文档" });
    expect(within(region).getByTestId("replacement")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "第2章章纲" })).toBeNull();
    expect(region).not.toHaveTextContent("不该被画出来的章纲");
    fireEvent.click(screen.getByRole("button", { name: "退出第2章全屏编辑" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
