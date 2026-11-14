import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CardRef } from "../cardRef";
import { cardsBook } from "../cardTemplates.testkit";
import { numberedText } from "../contextList";
import { work } from "../fixture";
import {
  activateTab,
  addTab,
  bindFloatLayoutBook,
  closeTab,
  createWindow,
  getFloatLayout,
  minimizeWindow,
  openCardInTab,
  updateFloatLayout,
} from "../floatLayout";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 浮窗里开着的卡进协作上下文（F5）——**屏幕上那一层**：右侧「上下文」卡里那几行长什么样、能做什么、不能做什么，以及一句话发出去
 * 时请求体里带没带上它们。
 *
 * 从真的 session 和真的 `VariantA` 进来，浮窗的布局写进真的模块级 store（同浮窗那一层读的那一份）——`useContextList` 忘了接这个
 * 来源、或者接成了别的东西，这里红。纯函数那一层（来源怎么挑、一样东西一行、送的是全文）在 `floatContext.test.ts`。
 */

type Sent = { body: string };

/** 协作那一格开口就要 GET；`/agent/chat` 记下请求体、回一轮什么都不发生的事件流。 */
function stubBackend(): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.includes("/agent/threads/")) {
        return new Response(JSON.stringify({ rounds: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/agent/chat")) {
        sent.push({ body: String(init?.body ?? "") });
        const events = [
          { type: "RUN_STARTED", threadId: headers["x-agent-thread-id"], runId: "r1" },
          { type: "RUN_FINISHED", threadId: headers["x-agent-thread-id"], runId: "r1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response(JSON.stringify({ revision: 1 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

let nextId = 0;
const ids = () => `w${String((nextId += 1)).padStart(4, "0")}`;

/** 往浮窗那一格里放一个窗口：依次开这几页，当前页是第 `active` 页（默认最后一页）。返回窗口 id。 */
function putWindow(tabs: readonly CardRef[], options: { active?: number; minimized?: boolean } = {}): string {
  let windowId = "";
  act(() =>
    updateFloatLayout((layout) => {
      const made = createWindow(layout, { width: 1600, height: 1000 }, ids);
      windowId = made.windowId;
      let next = made.layout;
      const win = () => next.windows.find((one) => one.id === windowId)!;
      tabs.forEach((card, index) => {
        if (index > 0) next = addTab(next, windowId, ids);
        next = openCardInTab(next, windowId, win().tabs[index].id, card, `${card.kind}:${card.id}`);
      });
      next = activateTab(next, windowId, win().tabs[options.active ?? tabs.length - 1].id);
      return options.minimized === true ? minimizeWindow(next, windowId) : next;
    }),
  );
  return windowId;
}

function tabsOf(windowId: string) {
  return getFloatLayout().windows.find((one) => one.id === windowId)!.tabs;
}

/** 创作页、光标在第 3 章、进到正在说的那一条；浮窗那一格绑在这本书上（同浮窗那一层画的时候做的那一下）。 */
function openWrite(book: Work = work): { sent: Sent[]; session: () => Session } {
  const sent = stubBackend();
  bindFloatLayoutBook(book.packageName);
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  fireEvent.click(within(structure).getByText("青绫纸").closest("button")!);
  enterLiveThread();
  return {
    sent,
    session: () => {
      if (captured === null) throw new Error("session missing");
      return captured;
    },
  };
}

const card = () => screen.getByRole("region", { name: "上下文" });
/** 「共 N 项」那一枚（输入框上面那一排标签里）：~~卡抬头「上下文 · N 项」那一行~~——作者 11-14 · B 起卡默认收成那一排标签。 */
const toggle = () => screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });

function openCard() {
  if (screen.queryByRole("region", { name: "上下文" }) === null) fireEvent.click(toggle());
}

/** 过 3 万字那一句提醒：~~在「上下文」卡抬头下面~~——作者 11-14 · B 起在输入框上面那一排标签上面，卡收着也看得见。 */
const longWarning = () => document.querySelector<HTMLElement>("[data-context-long]");

function count(): number {
  const match = /共 (\d+) 项/.exec(toggle().textContent ?? "");
  if (match === null) throw new Error(`「共 N 项」那一枚写的是：${toggle().textContent}`);
  return Number(match[1]);
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`[data-context-entry="${id}"]`);

function row(id: string): HTMLElement {
  const found = document.querySelectorAll<HTMLElement>(`[data-context-entry="${id}"]`);
  if (found.length !== 1) throw new Error(`「${id}」在清单上有 ${found.length} 行`);
  return found[0];
}

const floatChip = (id: string) => row(id).querySelector<HTMLElement>("[data-context-float]");
const checkbox = (id: string) => within(row(id)).getByRole("checkbox") as HTMLInputElement;
/** 那一行落在面板的哪一段（段名）。 */
const sectionOfRow = (id: string) => row(id).closest("section")?.getAttribute("aria-label") ?? null;
/** 发出去的字里，一个小标题底下到下一个小标题之前的那一段。 */
function blockAfter(sent: string, heading: string): string {
  const from = sent.indexOf(heading);
  if (from < 0) throw new Error(`发出去的字里没有「${heading}」`);
  const next = sent.indexOf("\n【", from + heading.length);
  return next < 0 ? sent.slice(from) : sent.slice(from, next);
}

async function ask(text: string): Promise<string> {
  const before = sentCount;
  fireEvent.change(await screen.findByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(sentRef.length).toBeGreaterThan(before));
  sentCount = sentRef.length;
  return JSON.parse(sentRef.at(-1)!.body).forwardedProps.contextText as string;
}

let sentRef: Sent[] = [];
let sentCount = 0;

function start(book: Work = work) {
  const opened = openWrite(book);
  sentRef = opened.sent;
  sentCount = 0;
  return opened;
}

describe("右侧「上下文」里浮窗那几行", () => {
  it("浮窗开着一张笔记（N2）：一行 `note:<id>`、打「浮窗」小签、**在「笔记」那一段**（不在「参考资料」）、没有 ×；打第一行，那一行的标题跟着变；发出去的字里它在【笔记】那一段，是整段正文", async () => {
    const { session } = start();
    let id = "";
    act(() => {
      id = session().insertNote();
    });
    act(() => session().updateNote(id, "第二卷开头\n青绫纸要早一点露面。"));
    putWindow([{ kind: "note", id }]);
    openCard();

    expect(floatChip(`note:${id}`)).not.toBeNull();
    // ~~「参考资料」那一段~~：09-30 笔记单开一段（作者）。
    expect(sectionOfRow(`note:${id}`)).toBe("笔记");
    expect(within(row(`note:${id}`)).queryByRole("button", { name: /^移除/ })).toBeNull();
    // ~~「笔记 · 第二卷开头」~~：有了自己那一段，标题不再缀「笔记 · 」。
    expect(within(row(`note:${id}`)).getByText("第二卷开头")).toBeInTheDocument();
    act(() => session().updateNote(id, "改过的第一行\n青绫纸要早一点露面。"));
    expect(within(row(`note:${id}`)).getByText("改过的第一行")).toBeInTheDocument();
    expect(row(`note:${id}`).textContent).not.toContain("第二卷开头");

    const sent = await ask("看看这张笔记。");
    expect(blockAfter(sent, "【笔记】")).toContain("改过的第一行\n青绫纸要早一点露面。");
    expect(sent.includes("【参考资料】") ? blockAfter(sent, "【参考资料】") : "").not.toContain("改过的第一行");
  });

  it("每个窗口当前那一页各一行、打「浮窗」小签（读屏「来自浮窗」）；最小化的窗口也算；没在显示的那一页不算", () => {
    start();
    // 窗口一：开着，资料「唐代巡夜职掌摘录」在后面那一页（没在显示），当前页是关系「隶属」（自动那一半排不进来的那一张）。
    putWindow([{ kind: "material", id: "m1" }, { kind: "relation", id: "rel2" }]);
    // 窗口二：最小化着，故事线「北衙旧案」。
    putWindow([{ kind: "line", id: "l2" }], { minimized: true });
    openCard();

    expect(floatChip("card:rel2")).not.toBeNull();
    expect(within(floatChip("card:rel2")!).getByText("来自浮窗")).toBeInTheDocument();
    expect(floatChip("line:l2")).not.toBeNull();
    // 资料 m1 是自动那一半本来就带着的一行，它在浮窗里只是没在显示的那一页：那一行不打「浮窗」。
    expect(floatChip("material:m1")).toBeNull();
  });

  it("浮窗那一行**没有 ×、没有 📌**；手动加过又开在浮窗里的：一行，📌、× 和「浮窗」都有，× 拿掉的是手动那一笔，浮窗开着它就还在", () => {
    const { session } = start();
    putWindow([{ kind: "relation", id: "rel2" }]);
    putWindow([{ kind: "planNode", id: "n4" }]);
    act(() => session().addContextEntry({ id: "plan:n4", section: "plan" }));
    openCard();

    expect(within(row("card:rel2")).queryByRole("button", { name: /^移除/ })).toBeNull();
    expect(within(row("card:rel2")).queryByLabelText("手动添加")).toBeNull();

    expect(floatChip("plan:n4")).not.toBeNull();
    expect(within(row("plan:n4")).getByLabelText("手动添加")).toBeInTheDocument();
    fireEvent.click(within(row("plan:n4")).getByRole("button", { name: /^移除/ }));
    expect(session().contextAdditions).toEqual([]);
    expect(floatChip("plan:n4")).not.toBeNull();
    expect(within(row("plan:n4")).queryByLabelText("手动添加")).toBeNull();
  });

  it("浮窗那几行不算「已手动改动」；取消勾选一行：它还在、不勾了，抬头的数少一，这时才是「已手动改动 1 处」；下一句不带它", async () => {
    start();
    putWindow([{ kind: "line", id: "l2" }]);
    openCard();
    expect(screen.getByText("基于当前选区自动计算")).toBeInTheDocument();
    expect(checkbox("line:l2").checked).toBe(true);

    const first = await ask("先看一眼。");
    expect(first).toContain("l2 · 故事线 · 北衙旧案");
    const before = count();
    fireEvent.click(checkbox("line:l2"));
    expect(checkbox("line:l2").checked).toBe(false);
    expect(floatChip("line:l2")).not.toBeNull();
    expect(count()).toBe(before - 1);
    expect(screen.getByText("已手动改动 1 处")).toBeInTheDocument();

    const second = await ask("再看一眼。");
    expect(second).not.toContain("故事线 · 北衙旧案");
  });

  it("「重置」不动浮窗那几行：手动加的没了、勾选退回默认，浮窗那一行还在、又勾上", () => {
    const { session } = start();
    putWindow([{ kind: "timeNode", id: "t4" }]);
    act(() => session().addContextEntry({ id: "material:m1", section: "material" }));
    openCard();
    fireEvent.click(checkbox("time:t4"));
    expect(screen.getByText("已手动改动 2 处")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重置上下文清单" }));
    expect(session().contextAdditions).toEqual([]);
    expect(floatChip("time:t4")).not.toBeNull();
    expect(checkbox("time:t4").checked).toBe(true);
    expect(screen.getByText("基于当前选区自动计算")).toBeInTheDocument();
  });

  it("关掉那个标签页、或在那一页换一张卡，那一行就没了（不留一行空的）", () => {
    start();
    const windowId = putWindow([{ kind: "line", id: "l2" }, { kind: "relation", id: "rel2" }]);
    openCard();
    expect(rowOf("card:rel2")).not.toBeNull();

    act(() => updateFloatLayout((layout) => closeTab(layout, windowId, tabsOf(windowId)[1].id)));
    expect(rowOf("card:rel2")).toBeNull();
    // 关掉之后当前页落到前一页（故事线）：它进来了。
    expect(floatChip("line:l2")).not.toBeNull();

    act(() =>
      updateFloatLayout((layout) => openCardInTab(layout, windowId, tabsOf(windowId)[0].id, { kind: "timeNode", id: "t4" }, "南市火后")),
    );
    expect(rowOf("line:l2")).toBeNull();
    expect(floatChip("time:t4")).not.toBeNull();
  });

  it("浮窗开着的章：送的是**草稿**里的整章（存下的那一份已经过时了）", async () => {
    const { session } = start();
    putWindow([{ kind: "chapter", id: "c1" }]);
    openCard();
    const saved = work.chapters.find((chapter) => chapter.id === "c1")!.text;
    const draft = `${saved}\n草稿里刚补上的一段，存下的正文里还没有。`;
    act(() => {
      session().setDraftText("c1", draft);
    });
    expect(floatChip("text:c1")).not.toBeNull();
    const sent = await ask("第一章还行吗？");
    // 送出去的整章每段行首带段号（单子 order-be-paragraph-markers）。
    expect(sent).toContain(numberedText(draft, 1));
  });
});

/*
  一本长书：第 1 章一段就三万多字。自动那一半里它是「超出字数预算」（没勾）；浮窗开着它就勾上、送整章，抬头提醒「有点长」。
*/
const LONG = "巡".repeat(31_000);
const longBook: Work = {
  ...work,
  chapters: work.chapters.map((chapter) => (chapter.id === "c1" ? { ...chapter, text: LONG, beats: [] } : chapter)),
};

describe("预算外那一章、长了提醒一句", () => {
  it("预算外那一章：自动那一行没勾；浮窗一开它就勾上、送整章；勾着的过了 3 万字，抬头下面提醒一句，拿掉就不说了", async () => {
    start(longBook);
    openCard();
    expect(checkbox("text:c1").checked).toBe(false);
    expect(longWarning()).toBeNull();

    const windowId = putWindow([{ kind: "chapter", id: "c1" }]);
    expect(rowOf("text:c1")).not.toBeNull();
    expect(document.querySelectorAll('[data-context-entry="text:c1"]')).toHaveLength(1);
    expect(checkbox("text:c1").checked).toBe(true);
    expect(floatChip("text:c1")).not.toBeNull();
    const warning = longWarning();
    expect(warning?.textContent).toMatch(/^上下文约 3\.\d 万字，有点长/);
    // 收起来也看得见（不用先摊开）。
    fireEvent.click(toggle());
    expect(longWarning()).not.toBeNull();

    const sent = await ask("第一章太长了吗？");
    expect(sent).toContain(LONG);

    act(() => updateFloatLayout((layout) => closeTab(layout, windowId, tabsOf(windowId)[0].id)));
    expect(longWarning()).toBeNull();
  });
});

/*
  09-30（作者）：「如果现在有什么内容浮窗能够显示但是上下文中不支持（比如笔记），那么尽快添加相关类型在上下文中的支持」——浮窗开得了的每一类
  （写作守则除外：启用的本来全在「写作守则」那一段），右侧「上下文」里都要能从「＋ 添加」挑进来，落在它该在的那一段；笔记单开一段。
  书用 `cardsBook`（有两张笔记、有文件夹那一层时间轴）。
*/

/** 右侧「上下文」里点一颗「＋ 添加…」，在点开的框里挑那一行。 */
function addByHand(button: string, dialog: string, pick: string) {
  fireEvent.click(within(card()).getByRole("button", { name: button }));
  const picker = screen.getByRole("dialog", { name: dialog });
  fireEvent.click(within(picker).getByRole("button", { name: `选择 ${pick}` }));
  // 设定 / 关系卡还要挑取哪几刻（默认那几刻，确定）。
  const moments = screen.queryByRole("dialog", { name: /取哪几刻的版本$/ });
  if (moments !== null) fireEvent.click(within(moments).getByRole("button", { name: "确定" }));
}

const pinnedIn = (id: string) => within(row(id)).queryByLabelText("手动添加") !== null;
const removable = (id: string) => within(row(id)).queryByRole("button", { name: /^移除/ }) !== null;

describe("「＋ 添加」挑得到浮窗能开的每一类（守则除外），落在对的那一段", () => {
  // [类, 按钮, 框的抬头, 挑哪一行, 条目 id（和浮窗开着它时是同一个）, 落在哪一段]
  const cases: [CardRef["kind"], string, string, string, string, string][] = [
    ["chapter", "＋ 添加正文", "添加哪一章正文", "第6章 对质", "text:c6", "关联正文"],
    ["chapterOutline", "＋ 添加大纲", "添加卷纲与章纲", "第2章 名册", "plan:outline:chapter:c2", "计划"],
    ["volume", "＋ 添加大纲", "添加卷纲与章纲", "卷二 · 未名", "plan:outline:volume:v2", "计划"],
    ["beat", "＋ 添加节拍", "添加节拍", "未拆的信", "beat:c3:b5", "关联正文"],
    ["line", "＋ 添加故事线", "添加故事线", "北衙旧案", "line:l2", "计划"],
    ["planNode", "＋ 添加计划节点", "添加计划节点", "主线 · 2.1 南市放火", "plan:n4", "计划"],
    ["timeNode", "＋ 添加时间点", "添加时间点或时间段", "青绫抵司", "time:t3", "计划"],
    ["concept", "＋ 添加设定", "添加设定与关系", "程录事", "card:k5", "关联设定与关系"],
    ["relation", "＋ 添加设定", "添加设定与关系", "沈砚 →隶属→ 巡夜司", "card:rel2", "关联设定与关系"],
    ["material", "＋ 添加参考资料", "添加参考资料", "青绫与笺纸笔记", "material:m2", "关联参考资料"],
    ["note", "＋ 添加笔记", "添加笔记", "巡夜用鼓还是用铃？", "note:nt1", "笔记"],
  ];

  it.each(cases)("%s：「%s」→「%s」里挑「%s」→ 一行 `%s`，在「%s」那一段，📌、× 都有", (_kind, button, dialog, pick, id, section) => {
    start(cardsBook);
    openCard();
    addByHand(button, dialog, pick);
    expect(sectionOfRow(id)).toBe(section);
    expect(pinnedIn(id)).toBe(true);
    expect(removable(id)).toBe(true);
  });

  it("时间轴的文件夹（一段时间）也挑得到：一行「时间段 · 青绫案发」，在「计划」那一段", () => {
    start(cardsBook);
    openCard();
    addByHand("＋ 添加时间点", "添加时间点或时间段", "青绫案发");
    expect(sectionOfRow("time:sf3")).toBe("计划");
    expect(row("time:sf3").getAttribute("aria-label")).toBe("时间段 · 青绫案发");
  });

  it("手动挑的节拍和浮窗开着的同一拍是**同一个条目 id**：并成一行，📌、×、「浮窗」都有；拿掉手动那一笔，浮窗开着它就还在", () => {
    const { session } = start(cardsBook);
    openCard();
    addByHand("＋ 添加节拍", "添加节拍", "未拆的信");
    putWindow([{ kind: "beat", id: "b5" }]);
    expect(document.querySelectorAll('[data-context-entry^="beat:"]')).toHaveLength(1);
    expect(pinnedIn("beat:c3:b5")).toBe(true);
    expect(floatChip("beat:c3:b5")).not.toBeNull();
    expect(session().contextAdditions).toEqual([{ id: "beat:c3:b5", section: "text" }]);
    fireEvent.click(within(row("beat:c3:b5")).getByRole("button", { name: /^移除/ }));
    expect(pinnedIn("beat:c3:b5")).toBe(false);
    expect(floatChip("beat:c3:b5")).not.toBeNull();
  });

  it("笔记有了文件夹：「＋ 添加笔记」那个框自己就是树——文件夹那一行只是分组（没有「选择 人物」、点它折 / 展、不加进来），里面的笔记挑得到", () => {
    const withFolders: Work = {
      ...cardsBook,
      noteFolders: [{ id: "fa", title: "人物", parentId: null }],
      notes: [
        { id: "np1", body: "沈砚\n巡夜司的夜官", createdAt: "2026-09-01T08:00:00Z", updatedAt: "2026-09-29T08:00:00Z", folderId: "fa" },
        ...cardsBook.notes,
      ],
    };
    const { session } = start(withFolders);
    openCard();
    fireEvent.click(within(card()).getByRole("button", { name: "＋ 添加笔记" }));
    const picker = screen.getByRole("dialog", { name: "添加笔记" });
    const folderRow = picker.querySelector<HTMLElement>('[data-row-id="folder:note:fa"]')!;
    expect(folderRow).toHaveAttribute("data-row-folder");
    expect(folderRow.textContent).toBe("人物");
    expect(within(picker).queryByRole("button", { name: /^选择 人物/ })).toBeNull();
    // 文件夹在前、里面的笔记挂在它底下，最外层的笔记在后。
    const order = [...picker.querySelectorAll<HTMLElement>("[data-row-id]")].map((one) => one.dataset.rowId);
    expect(order).toEqual(["folder:note:fa", "note:np1", "note:nt1", "note:nt2"]);
    fireEvent.click(folderRow);
    expect(within(picker).queryByRole("button", { name: "选择 沈砚" })).toBeNull();
    expect(session().contextAdditions).toEqual([]);
    fireEvent.click(folderRow);
    fireEvent.click(within(picker).getByRole("button", { name: "选择 沈砚" }));
    expect(sectionOfRow("note:np1")).toBe("笔记");
    expect(session().contextAdditions).toEqual([{ id: "note:np1", section: "note" }]);
  });

  it("加过的再点开那个框：那一行还在、挑不动了（说「已添加」那一句，同别的几个框）", () => {
    start(cardsBook);
    openCard();
    addByHand("＋ 添加笔记", "添加笔记", "巡夜用鼓还是用铃？");
    fireEvent.click(within(card()).getByRole("button", { name: "＋ 添加笔记" }));
    const picker = screen.getByRole("dialog", { name: "添加笔记" });
    const again = within(picker).getByRole("button", { name: /^选择 巡夜用鼓还是用铃？/ });
    expect(again).toBeDisabled();
    expect(within(picker).getByRole("button", { name: "选择 新笔记" })).toBeEnabled();
  });
});

describe("笔记那一段：手动加的、浮窗开着的，一样东西一行；不自动带", () => {
  const NOTE = cardsBook.notes.find((one) => one.id === "nt1")!;

  it("书里有两张笔记、谁都没加、浮窗也没开：上下文里一张都没有（「笔记」那一段空着），发出去的字里没有【笔记】", async () => {
    start(cardsBook);
    openCard();
    expect(document.querySelectorAll('[data-context-entry^="note:"]')).toHaveLength(0);
    expect(within(within(card()).getByRole("region", { name: "笔记" })).getByText("这一区暂时没有内容")).toBeInTheDocument();
    const sent = await ask("随便问一句。");
    expect(sent).not.toContain("【笔记】");
    expect(sent).not.toContain("巡夜用鼓还是用铃");
  });

  it("手动加一张：「笔记」段一行 📌 ×，抬头的数多一；发出去的字里【笔记】底下是整段正文；同一张又开在浮窗里：还是一行、多「浮窗」小签", async () => {
    start(cardsBook);
    openCard();
    const before = count();
    addByHand("＋ 添加笔记", "添加笔记", "巡夜用鼓还是用铃？");
    expect(sectionOfRow("note:nt1")).toBe("笔记");
    expect([pinnedIn("note:nt1"), removable("note:nt1")]).toEqual([true, true]);
    expect(floatChip("note:nt1")).toBeNull();
    expect(count()).toBe(before + 1);

    const sent = await ask("看看这张笔记。");
    expect(blockAfter(sent, "【笔记】")).toContain(`nt1 · 巡夜用鼓还是用铃？\n${NOTE.body}`);

    putWindow([{ kind: "note", id: "nt1" }]);
    expect(document.querySelectorAll('[data-context-entry="note:nt1"]')).toHaveLength(1);
    expect([pinnedIn("note:nt1"), removable("note:nt1")]).toEqual([true, true]);
    expect(floatChip("note:nt1")).not.toBeNull();
    expect(count()).toBe(before + 1);
  });

  it("手动加一张**空**笔记：那一行勾不动（没有字可送），但有 ×、点了就没了——不用「重置」把别的改动一起清掉", () => {
    const { session } = start(cardsBook);
    openCard();
    addByHand("＋ 添加笔记", "添加笔记", "新笔记");
    expect(checkbox("note:nt2")).toBeDisabled();
    expect(within(row("note:nt2")).queryByRole("button", { name: /添加说明文本$/ })).toBeNull();
    fireEvent.click(within(row("note:nt2")).getByRole("button", { name: "移除 新笔记" }));
    expect(rowOf("note:nt2")).toBeNull();
    expect(session().contextAdditions).toEqual([]);
  });

  it("勾着的笔记过了 3 万字：抬头下面提醒一句（笔记也算进这一轮要发的字里）", () => {
    const long: typeof cardsBook = {
      ...cardsBook,
      notes: [{ ...NOTE, id: "nt-long", body: `长笔记\n${"巡".repeat(31_000)}` }],
    };
    const { session } = start(long);
    openCard();
    expect(longWarning()).toBeNull();
    act(() => session().addContextEntry({ id: "note:nt-long", section: "note" }));
    expect(sectionOfRow("note:nt-long")).toBe("笔记");
    expect(longWarning()?.textContent).toMatch(/^上下文约 3\.\d 万字，有点长/);
  });
});

/**
 * 第四个来源：故事计划「故事线」那一格（大纲）里选中的节点进「上下文」（作者 10-06 大纲转正式版：「选中节点 → 正在参考是它」）。
 * 只认那一格：换选，旧的那一行跟着走；离开那一格（回创作页），它也走——那时候 `nodeId` 还是它，但作者已经不在大纲上指着它了。
 *
 * 证伪（10-06 在游离树里跑过）：`useContextList` 不交这一路（`selectedNode` 恒空）→ 第一条红在 `sectionOfRow("plan:n6")`；不按页面挑
 * （任何页面都交 `nodeId`）→ 第一条最后一句红。
 */
describe("故事线里选中的那个节点进「上下文」", () => {
  /** 去故事计划 → 故事线（大纲），在大纲里点进这个节点的标题。 */
  function selectInOutline(title: string) {
    fireEvent.click(screen.getByRole("button", { name: "故事计划" }));
    const tree = screen.getByRole("tree", { name: "故事线大纲" });
    act(() => (within(tree).getByDisplayValue(title) as HTMLTextAreaElement).focus());
  }

  it("选中「当众揭穿」：清单「计划」那一段多一行它，发出去的字里有它；换选一个，旧的那一行走、新的来；回创作页，它走", async () => {
    const { session } = start();
    // 「当众揭穿」（n6）没有对应正文，光标在第 3 章时自动那一半不会带它——这一行只能是「选中」带来的。
    expect(rowOf("plan:n6")).toBeNull();

    selectInOutline("当众揭穿");
    expect(session().nodeId).toBe("n6");
    enterLiveThread();
    openCard();
    expect(sectionOfRow("plan:n6")).toBe("计划");
    expect(floatChip("plan:n6")).toBeNull();
    expect(within(row("plan:n6")).queryByRole("button", { name: /^移除/ })).toBeNull();
    expect(await ask("这一个节点接下来怎么写？")).toContain("当众揭穿");

    act(() => (within(screen.getByRole("tree", { name: "故事线大纲" })).getByDisplayValue("北衙抄档旧事") as HTMLTextAreaElement).focus());
    openCard();
    expect(rowOf("plan:n6")).toBeNull();
    expect(row("plan:n5")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "创作" }));
    expect(session().nodeId).toBe("n5");
    enterLiveThread();
    openCard();
    expect(rowOf("plan:n5")).toBeNull();
  });

  it("选中的本来就在清单上（光标那一段对应的节点）：还是一行", () => {
    start();
    openCard();
    const automatic = [...document.querySelectorAll<HTMLElement>('[data-context-entry^="plan:n"]')].map((one) => one.dataset.contextEntry!);
    expect(automatic.length).toBeGreaterThan(0);
    const id = automatic[0].slice("plan:".length);
    const title = work.nodes.find((node) => node.id === id)!.title;

    selectInOutline(title);
    enterLiveThread();
    openCard();
    expect(row(`plan:${id}`)).not.toBeNull();
  });
});
