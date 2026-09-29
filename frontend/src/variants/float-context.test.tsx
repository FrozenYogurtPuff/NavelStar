import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CardRef } from "../cardRef";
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
const toggle = () => within(card()).getByRole("button", { name: /^上下文/ });

function openCard() {
  if (toggle().getAttribute("aria-expanded") === "false") fireEvent.click(toggle());
}

function count(): number {
  const match = /^上下文 · (\d+) 项/.exec(toggle().textContent ?? "");
  if (match === null) throw new Error(`抬头不是「上下文 · N 项」：${toggle().textContent}`);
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
  it("浮窗开着一张笔记（N2）：一行 `note:<id>`、打「浮窗」小签；打第一行，那一行的标题跟着变；发出去的字里它在【参考资料】那一段，是整段正文", async () => {
    const { session } = start();
    let id = "";
    act(() => {
      id = session().insertNote();
    });
    act(() => session().updateNote(id, "第二卷开头\n青绫纸要早一点露面。"));
    putWindow([{ kind: "note", id }]);
    openCard();

    expect(floatChip(`note:${id}`)).not.toBeNull();
    expect(row(`note:${id}`).textContent).toContain("笔记 · 第二卷开头");
    act(() => session().updateNote(id, "改过的第一行\n青绫纸要早一点露面。"));
    expect(row(`note:${id}`).textContent).toContain("笔记 · 改过的第一行");
    expect(row(`note:${id}`).textContent).not.toContain("第二卷开头");

    const sent = await ask("看看这张笔记。");
    const from = sent.indexOf("【参考资料】");
    expect(from).toBeGreaterThanOrEqual(0);
    const next = sent.indexOf("【", from + 1);
    const materials = next < 0 ? sent.slice(from) : sent.slice(from, next);
    expect(materials).toContain("改过的第一行\n青绫纸要早一点露面。");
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
    expect(sent).toContain(draft);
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
    expect(card().querySelector("[data-context-long]")).toBeNull();

    const windowId = putWindow([{ kind: "chapter", id: "c1" }]);
    expect(rowOf("text:c1")).not.toBeNull();
    expect(document.querySelectorAll('[data-context-entry="text:c1"]')).toHaveLength(1);
    expect(checkbox("text:c1").checked).toBe(true);
    expect(floatChip("text:c1")).not.toBeNull();
    const warning = card().querySelector<HTMLElement>("[data-context-long]");
    expect(warning?.textContent).toMatch(/^上下文约 3\.\d 万字，有点长/);
    // 收起来也看得见（不用先摊开）。
    fireEvent.click(toggle());
    expect(card().querySelector("[data-context-long]")).not.toBeNull();

    const sent = await ask("第一章太长了吗？");
    expect(sent).toContain(LONG);

    act(() => updateFloatLayout((layout) => closeTab(layout, windowId, tabsOf(windowId)[0].id)));
    expect(card().querySelector("[data-context-long]")).toBeNull();
  });
});
