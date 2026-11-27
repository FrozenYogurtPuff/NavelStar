import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CARD_KINDS, refKey, type CardKind, type CardRef } from "../cardTemplates";
import { cardsBook } from "../cardTemplates.testkit";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { EMBEDDED_FONT_SCALE, PlainTextManuscript } from "../PlainTextManuscript";
import { SessionProvider, useSession, type Session } from "../session";
import type { ChangeItemView } from "../api/writes";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 浮窗卡上改正文（F3′，设计 `docs/float-cards-design.md` §5、§6、§12）。每一条都写成「让 X 坏掉，这里必须红」：
 *
 * - 浮窗写进一份本地副本而不是 session → 「浮窗里改、同时挂着的主界面那一处显示新值」红（每类能改的各一条，主界面那个组件和浮窗卡
 *   挂在同一棵树里）；
 * - 不该能改的格子长出了可编辑控件 → 「只有那一格」红；
 * - 主界面那一章在浮窗里也能写、两个浮窗同一章都能写 → 红；
 * - 浮窗里选字改了 `session.selection`、浮窗里 ⌘Z 撤到主界面那一章 → 红；
 * - 拆掉 live / 冻结那道闸 → 红；
 * - 主界面那份 `PlainTextManuscript`（不给 `embedded`）样子变了一个字节 → 红。
 *
 * 真浏览器里「点得进去、打得进字」（外壳的 `keepFocus`）、两边同时打字、主界面光标不丢，在 `e2e/float-cards-edit.spec.ts`。
 */

let captured: Session | null = null;
function Probe() {
  captured = useSession();
  return null;
}
const session = () => {
  if (captured === null) throw new Error("session 还没挂上");
  return captured;
};

/** 创作页（主界面正文开着第 1 章），浮窗那一层是创作页自己挂的那一份。 */
function mountWrite() {
  captured = null;
  return render(
    <SessionProvider work={cardsBook} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

/**
 * 故事计划页起手。~~浮窗那一层另挂一份（创作页那一份跟着创作页卸掉）~~——追加 3 起浮窗跨页，三页外面那一层自己就有，主界面换到别的页
 * 浮窗照样在。
 */
function mountElsewhere() {
  captured = null;
  return render(
    <SessionProvider work={cardsBook} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const cardOf = (frame: HTMLElement) => frame.querySelector<HTMLElement>("[data-float-body] [data-card]")!;

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  return frames().at(-1)!;
}

function openFromIndex(frame: HTMLElement, ref: CardRef) {
  if (frame.querySelector("[data-float-sidebar]") === null) {
    fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  }
  const sidebar = () => frame.querySelector<HTMLElement>("[data-float-sidebar]")!;
  const row = () => sidebar().querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`);
  if (row() === null) fireEvent.click(sidebar().querySelector<HTMLElement>(`[data-row-id="group:${ref.kind}"]`)!);
  // 节拍挂在章底下：那一章也折着就再摊开一层。
  if (row() === null && ref.kind === "beat") {
    const holder = cardsBook.chapters.find((one) => one.beats.some((beat) => beat.id === ref.id))!;
    fireEvent.click(sidebar().querySelector<HTMLElement>(`[data-row-id="chapter:${holder.id}"] [aria-expanded]`)!);
  }
  if (row() === null) throw new Error(`目录里没有 ${refKey(ref)}`);
  fireEvent.click(row()!);
}

function openCard(ref: CardRef): HTMLElement {
  const frame = newWindow();
  openFromIndex(frame, ref);
  expect(cardOf(frame).dataset.card).toBe(refKey(ref));
  return frame;
}

/** 浮窗里那块章正文（嵌入的 `PlainTextManuscript`）。 */
const floatManuscript = (frame: HTMLElement) =>
  cardOf(frame).querySelector<HTMLElement>('[data-field="text"] [role="textbox"]')!;
/** 主界面那块章正文。 */
const mainManuscript = () => screen.getByRole("textbox", { name: "章节正文" });

/** 往一块 contentEditable 里「打字」：换掉它的字、发一次 input（同 `VolumesWorkbench.test.tsx` 的 `writeOutline`）。 */
function typeInto(editor: HTMLElement, text: string) {
  act(() => {
    editor.textContent = text;
    fireEvent.input(editor);
  });
}

const EDITABLE = 'textarea, input, select, [contenteditable="true"], [contenteditable=""]';

/* ———————————————————————————— 写进 session，主界面同一拍就是新字 ———————————————————————————— */

describe("浮窗里改正文：写的是 session，同时挂着的主界面那一处就是新字（每类能改的各一条）", () => {
  it("章正文：浮窗里写第 3 章 → 主界面换到第 3 章，正文就是浮窗里写的那一份（浮窗随即变只读镜像）", () => {
    mountWrite();
    expect(session().chapterId).toBe("c1");
    const frame = openCard({ kind: "chapter", id: "c3" });
    const editor = floatManuscript(frame);
    expect(editor.getAttribute("contenteditable")).toBe("true");
    expect(editor).toHaveAccessibleName("浮窗正文 · 第3章 青绫纸");
    const typed = "浮窗里写下的第三章。\n第二段。";
    typeInto(editor, typed);
    expect(session().drafts["c3"]).toBe(typed);

    act(() => session().setChapterId("c3"));
    expect(mainManuscript().textContent).toBe(typed);
    expect(floatManuscript(frame).getAttribute("contenteditable")).toBe("false");
    expect(cardOf(frame).querySelector("[data-card-lock]")?.getAttribute("data-card-lock")).toBe("main");
  });

  /** 主界面换到那张卡的完整页面（`revealCard`），浮窗里改那一格，主界面那一格读回来。 */
  const cases: { name: string; ref: CardRef; field: string; main: () => HTMLTextAreaElement }[] = [
    {
      name: "章纲（大纲页那一格）",
      ref: { kind: "chapterOutline", id: "c2" },
      field: "outline",
      main: () => screen.getByRole("textbox", { name: "章纲 · 第2章 名册" }),
    },
    {
      name: "卷纲（大纲页那一格）",
      ref: { kind: "volume", id: "v1" },
      field: "outline",
      main: () => screen.getByRole("textbox", { name: "卷纲 · 卷一 · 青绫" }),
    },
    {
      name: "计划节点摘要（故事计划页的节点详情）",
      ref: { kind: "planNode", id: "n8" },
      field: "body",
      // ~~「节点正文」~~：2026-10-06 故事线换成竖向大纲，详情栏那一框改叫「摘要」（作者定的词）。
      main: () => screen.getByRole("textbox", { name: "摘要" }),
    },
    {
      name: "时间点说明（时间轴详情）",
      ref: { kind: "timeNode", id: "t3" },
      field: "description",
      main: () => screen.getByRole("textbox", { name: "描述" }),
    },
    {
      name: "参考资料正文（世界观页资料那一栏）",
      ref: { kind: "material", id: "m1" },
      field: "body",
      main: () => screen.getByRole("textbox", { name: "参考资料正文" }),
    },
    {
      name: "写作守则正文（设置里的守则那一栏）",
      ref: { kind: "writingRule", id: "r1" },
      field: "text",
      main: () => screen.getByRole("textbox", { name: "第 1 条写作守则" }),
    },
  ];

  for (const one of cases) {
    it(one.name, () => {
      mountElsewhere();
      act(() => session().revealCard(one.ref));
      const frame = openCard(one.ref);
      const box = cardOf(frame).querySelector<HTMLTextAreaElement>(`[data-field="${one.field}"] textarea`)!;
      expect(box).not.toBeNull();
      expect(box.readOnly).toBe(false);
      expect(one.main().value).not.toBe("浮窗里改的一句。");
      fireEvent.change(box, { target: { value: "浮窗里改的一句。" } });
      // 主界面那一格：同一拍就是新字（读的是 session，不是浮窗里的一份副本）。
      expect(one.main().value).toBe("浮窗里改的一句。");
      // 浮窗这一格也是从 session 读回来的：主界面那边再改，这里跟着变。
      fireEvent.change(one.main(), { target: { value: "主界面又改了。" } });
      expect(box.value).toBe("主界面又改了。");
    });
  }
});

/* ———————————————————————————— 只有那一格能改 ———————————————————————————— */

const EDITABLE_FIELD: Partial<Record<CardKind, string>> = {
  chapter: "text",
  chapterOutline: "outline",
  volume: "outline",
  planNode: "body",
  timeNode: "description",
  material: "body",
  writingRule: "text",
  note: "body",
};

const SAMPLE: Record<CardKind, CardRef> = {
  chapter: { kind: "chapter", id: "c3" },
  chapterOutline: { kind: "chapterOutline", id: "c3" },
  volume: { kind: "volume", id: "v1" },
  beat: { kind: "beat", id: "b5" },
  line: { kind: "line", id: "l1" },
  planNode: { kind: "planNode", id: "n8" },
  timeNode: { kind: "timeNode", id: "t3" },
  concept: { kind: "concept", id: "k1" },
  relation: { kind: "relation", id: "rel1" },
  material: { kind: "material", id: "m1" },
  writingRule: { kind: "writingRule", id: "r1" },
  note: { kind: "note", id: "nt1" },
};

describe("只有最核心的那一格正文能改（设计 §12）：标题、类型、颜色、时间、描述……一个可编辑控件都没有", () => {
  for (const kind of CARD_KINDS) {
    const field = EDITABLE_FIELD[kind];
    it(`${kind}：${field === undefined ? "整张卡没有一处能改" : `只有「${field}」那一格`}`, () => {
      mountWrite();
      const frame = openCard(SAMPLE[kind]);
      const card = cardOf(frame);
      const controls = [...card.querySelectorAll<HTMLElement>(EDITABLE)];
      // 卡上没有「去完整页面」那几句说明（作者 10-10：删掉），三种说法一句都不剩。
      expect(card.querySelector("[data-card-readonly-note]")).toBeNull();
      expect(card.textContent).not.toMatch(/点右上角|去完整页面|能在这里直接改|浮窗里只看/);
      // 右上角那颗写「跳转 ↗」；笔记主界面没有它的页面，没有这颗。
      const reveal = within(frame).queryByRole("button", { name: "在主界面打开" });
      if (kind === "note") expect(reveal).toBeNull();
      else expect(reveal?.textContent).toBe("跳转↗");
      if (field === undefined) {
        expect(controls).toEqual([]);
        return;
      }
      expect(controls).toHaveLength(1);
      expect(controls[0].closest("[data-field]")?.getAttribute("data-field")).toBe(field);
      expect(card.querySelector("[data-card-lock]")).toBeNull();
    });
  }
});

/* ———————————————————————————— 一章同一时刻只有一个地方能写 ———————————————————————————— */

describe("一章同一时刻只有一个地方能写（设计 §5）", () => {
  it("浮窗开的是主界面正在写的那一章：只读镜像，顶上一行说明；主界面每敲一个字它跟着变，主界面的光标不被它清掉", () => {
    mountWrite();
    const frame = openCard({ kind: "chapter", id: "c1" });
    const mirror = floatManuscript(frame);
    expect(mirror.getAttribute("contenteditable")).toBe("false");
    expect(cardOf(frame).querySelector("[data-card-lock]")!.textContent).toBe("这一章正在正文里写，这里只看。");

    const main = mainManuscript();
    typeInto(main, "主界面第一句。");
    expect(floatManuscript(frame).textContent).toBe("主界面第一句。");

    // 光标停在主界面正文里，再敲一个字：镜像跟着重铺，但不许把主界面那一处选区清掉。
    const text = main.firstChild!;
    act(() => {
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      const range = document.createRange();
      range.setStart(text, 3);
      range.collapse(true);
      selection.addRange(range);
    });
    act(() => {
      (text as Text).appendData("又一句");
      fireEvent.input(main);
    });
    expect(floatManuscript(frame).textContent).toBe("主界面第一句。又一句");
    const selection = window.getSelection()!;
    expect(selection.rangeCount).toBe(1);
    expect(main.contains(selection.anchorNode)).toBe(true);
  });

  it("两个浮窗开同一章（不是主界面那章）：后打开的那个写、先开的那个变镜像；按一下镜像的正文，换过来", () => {
    mountWrite();
    const first = openCard({ kind: "chapter", id: "c3" });
    expect(floatManuscript(first).getAttribute("contenteditable")).toBe("true");
    const second = openCard({ kind: "chapter", id: "c3" });
    expect(floatManuscript(second).getAttribute("contenteditable")).toBe("true");
    expect(floatManuscript(first).getAttribute("contenteditable")).toBe("false");
    expect(cardOf(first).querySelector("[data-card-lock]")?.getAttribute("data-card-lock")).toBe("otherFloat");

    fireEvent.pointerDown(cardOf(first).querySelector("[data-card-manuscript]")!);
    expect(floatManuscript(first).getAttribute("contenteditable")).toBe("true");
    expect(floatManuscript(second).getAttribute("contenteditable")).toBe("false");

    // 镜像跟着写的那一个变。
    typeInto(floatManuscript(first), "第一个浮窗写的。");
    expect(floatManuscript(second).textContent).toBe("第一个浮窗写的。");
    // 写的那一个关掉：剩下那一个接着写。
    fireEvent.click(within(first).getByRole("button", { name: "关闭窗口" }));
    expect(floatManuscript(second).getAttribute("contenteditable")).toBe("true");
  });

  it("主界面换到浮窗正在写的那一章：浮窗当场变镜像；主界面再换走，浮窗又能写", () => {
    mountWrite();
    const frame = openCard({ kind: "chapter", id: "c3" });
    act(() => session().setChapterId("c3"));
    expect(floatManuscript(frame).getAttribute("contenteditable")).toBe("false");
    act(() => session().setChapterId("c2"));
    expect(floatManuscript(frame).getAttribute("contenteditable")).toBe("true");
  });
});

/* ———————————————————————————— 选区、撤销只认各自那一块 ———————————————————————————— */

describe("浮窗正文不碰主界面那一份选区和撤销", () => {
  it("在浮窗正文里选字、打字：session.selection 不变，底栏不出引用条", () => {
    mountWrite();
    const frame = openCard({ kind: "chapter", id: "c3" });
    const before = session().selection;
    const editor = floatManuscript(frame);
    const text = editor.firstChild!;
    act(() => {
      fireEvent.mouseDown(editor, { button: 0 });
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 6);
      selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      fireEvent.mouseUp(editor, { button: 0 });
      fireEvent.keyUp(editor, { key: "ArrowRight" });
    });
    expect(window.getSelection()!.toString()).toBe(text.textContent!.slice(0, 6));
    expect(session().selection).toEqual(before);
    typeInto(editor, "浮窗里打的字。");
    expect(session().selection).toEqual(before);
    expect(document.querySelector("[data-quote-text]")).toBeNull();
  });

  it("⌘Z / ⇧⌘Z：浮窗里按只撤浮窗那一章，主界面里按只撤主界面那一章；浮窗那一下拦掉浏览器自带的撤销", () => {
    mountWrite();
    const main = mainManuscript();
    const mainOriginal = main.textContent!;
    typeInto(main, `${mainOriginal}主界面加的一句。`);
    const frame = openCard({ kind: "chapter", id: "c3" });
    const editor = floatManuscript(frame);
    const floatOriginal = editor.textContent!;
    typeInto(editor, `${floatOriginal}浮窗加的一句。`);
    expect(session().drafts["c3"]).toBe(`${floatOriginal}浮窗加的一句。`);

    // 浮窗里按 ⌘Z：撤的是第 3 章；第 1 章（主界面那一章）一个字不动。
    const handled = !fireEvent.keyDown(editor, { key: "z", metaKey: true });
    expect(handled).toBe(true);
    expect(session().drafts["c3"]).toBe(floatOriginal);
    expect(session().drafts["c1"]).toBe(`${mainOriginal}主界面加的一句。`);
    fireEvent.keyDown(editor, { key: "z", metaKey: true, shiftKey: true });
    expect(session().drafts["c3"]).toBe(`${floatOriginal}浮窗加的一句。`);

    // 主界面里按 ⌘Z：撤的是第 1 章；第 3 章不动。
    fireEvent.keyDown(main, { key: "z", metaKey: true });
    expect(session().drafts["c1"]).toBe(mainOriginal);
    expect(session().drafts["c3"]).toBe(`${floatOriginal}浮窗加的一句。`);
  });
});

/* ———————————————————————————— live / 冻结：一律只读 ———————————————————————————— */

function renameItem(): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.rename",
    target: { chapterId: "c1" },
    payload: { chapterId: "c1", title: "夜巡" },
    rationale: "因为",
    base: { title: "入司" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

describe("锁：live 正画着 diff、这一章冻着——能改的那一格也改不动，顶上一行说为什么", () => {
  it("live 正画着 diff：所有浮窗卡的正文一律只读（章正文、节点正文），改了也写不进去", () => {
    mountWrite();
    const chapter = openCard({ kind: "chapter", id: "c3" });
    const node = openCard({ kind: "planNode", id: "n8" });
    const bodyBefore = session().planWork.nodes.find((one) => one.id === "n8")!.body;

    const item = renameItem();
    const target = liveTargetOf(item, workTextOf(session().planWork, session().drafts));
    if (isUnlocatable(target)) throw new Error("夹具坏了：定位不住");
    act(() => {
      session().noteProposalArrived(item.id);
      session().noteProposalLocated(item.id, target, null, 0, 1);
    });
    expect(session().liveLocked).toBe(true);

    for (const frame of [chapter, node]) {
      expect(cardOf(frame).querySelector("[data-card-lock]")!.textContent).toBe("正在审阅提议，浮窗里先只能看。");
    }
    expect(floatManuscript(chapter).getAttribute("contenteditable")).toBe("false");
    const box = cardOf(node).querySelector<HTMLTextAreaElement>('[data-field="body"] textarea')!;
    expect(box.readOnly).toBe(true);
    fireEvent.change(box, { target: { value: "live 时硬塞的字" } });
    expect(session().planWork.nodes.find((one) => one.id === "n8")!.body).toBe(bodyBefore);
  });

  it("这一章冻着（拆在路上）：这一章的章卡、章纲卡只读，说一句「正在拆这一章…」；别的卡照样能改", async () => {
    const base = globalThis.fetch;
    // 拆那一趟一直不回来：从发出到落地这段时间这一章冻结。
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input instanceof Request ? input.url : input).includes("/chapters/c3/split")
          ? new Promise<Response>(() => undefined)
          : base(input, init),
      ),
    );
    mountWrite();
    const chapter = openCard({ kind: "chapter", id: "c3" });
    const outline = openCard({ kind: "chapterOutline", id: "c3" });
    const node = openCard({ kind: "planNode", id: "n8" });
    const c3Text = session().planWork.chapters.find((one) => one.id === "c3")!.text;
    act(() => {
      void session().splitChapterHere("c3", 4, "拆出来的", c3Text);
    });
    await waitFor(() => expect(session().frozenChapters["c3"]).toBe("正在拆这一章…"));

    expect(cardOf(chapter).querySelector("[data-card-lock]")!.textContent).toBe("正在拆这一章…好了之前这一章先不能改。");
    expect(floatManuscript(chapter).getAttribute("contenteditable")).toBe("false");
    expect(cardOf(outline).querySelector("[data-card-lock]")?.getAttribute("data-card-lock")).toBe("frozen");
    expect(cardOf(outline).querySelector<HTMLTextAreaElement>('[data-field="outline"] textarea')!.readOnly).toBe(true);
    expect(cardOf(node).querySelector("[data-card-lock]")).toBeNull();
    expect(cardOf(node).querySelector<HTMLTextAreaElement>('[data-field="body"] textarea')!.readOnly).toBe(false);
    vi.unstubAllGlobals();
  });
});

/* ———————————————————————————— 主界面那一份一个字节不变 ———————————————————————————— */

describe("PlainTextManuscript：不给 embedded 就是主界面那一份，样子一个字节不变", () => {
  const bands = [{ id: "b1", title: "开头", range: { start: 0, end: 3 }, colorIndex: 0, color: "#b45309", active: false }];

  it("滚动层、正文那一列、编辑区的类名和字号照旧；节拍标签照旧是能点的按钮", () => {
    render(
      <PlainTextManuscript
        chapterKey="c1"
        chapterTitle="第1章 入司"
        text={"甲乙丙\n丁戊"}
        resetSelectionToken={0}
        beatBands={bands}
        onTextChange={() => undefined}
      />,
    );
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const column = editor.parentElement!;
    const scroll = column.parentElement!.parentElement!;
    expect(scroll.className).toBe("relative min-h-0 flex-1 overflow-y-auto");
    // 底边 ~~`pb-52`（为浮着的输入框留的那一段）~~ `pb-16`：作者 11-14（单子 order-collab-layout-abcf · A）输入框挪进协作栏，不再压正文。
    expect(column.className).toBe("mx-auto px-14 pb-16 pt-7");
    expect(editor.className).toBe(
      "relative z-[2] min-h-[620px] whitespace-pre-wrap break-words px-1 py-5 tracking-[0.01em] outline-none caret-(color:--c-9a5a00) empty:before:pointer-events-none empty:before:text-(color:--c-b8afa6) empty:before:content-[attr(data-placeholder)] [&>div:not([data-tight])]:mt-[var(--paragraph-gap)]",
    );
    expect(editor.style.fontSize).toBe("20px");
    expect(document.querySelector("[data-float-beat-label]")).toBeNull();
  });

  it("embedded：窄边距、不自己滚、字号按作者那一档缩；节拍标签只是字，不是按钮", () => {
    render(
      <PlainTextManuscript
        embedded
        chapterKey="c1"
        chapterTitle="第1章 入司"
        text={"甲乙丙\n丁戊"}
        resetSelectionToken={0}
        beatBands={bands}
        onTextChange={() => undefined}
      />,
    );
    const editor = screen.getByRole("textbox", { name: "章节正文" });
    const column = editor.parentElement!;
    const scroll = column.parentElement!.parentElement!;
    expect(scroll.className).toBe("relative");
    expect(column.className).not.toContain("px-14");
    expect(editor.className).not.toContain("min-h-[620px]");
    expect(editor.style.fontSize).toBe(`${Math.round(20 * EMBEDDED_FONT_SCALE)}px`);
    expect(screen.queryByRole("button", { name: /调整节拍/ })).toBeNull();
  });
});
