import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillSummary } from "../api/skills";
import { useWrapUpChapter } from "../agent/useWrapUpChapter";
import { requestWrapUp, WRAP_UP_EMPTY, WRAP_UP_MENU_LABEL, WRAP_UP_ONE_CHAPTER, WRAP_UP_SKILL_ID, wrapUpAsk, wrapUpBlocked, wrapUpSentence, type WrapUpLink } from "../agent/wrapUp";
import { cardContext } from "../cardTemplates";
import { work } from "../fixture";
import { chatDraftOf } from "../agent/chatDrafts";
import type { ChatDraft } from "../agent/chatDrafts";
import type { DraftMention } from "../mentionLinks";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";
import { resetSharedSelections } from "./listSelection";

/**
 * 「让 AI 收尾这一章」那只手（单子 WRAPUP，`agent/wrapUp.ts`）：点了以后协作栏输入框里备好——选中技能「本章收尾」、@ 指明哪一章、一句现成的话——停在那里
 * 等作者点发送；框里已经有作者没发的字不冲掉；正文是空的章那一项灰着。从 `VariantA` 进来，真会话、真协作格，只把网络换成假后端（同 `forced-skills.test.tsx`）。
 */

afterEach(() => {
  cleanup();
  // 章树的勾选按页共用一份（`listSelection.tsx`）：上一条开着的「多选」不带到下一条。
  resetSharedSelections();
  vi.unstubAllGlobals();
});

const skill = (id: string, extra: Partial<SkillSummary> = {}): SkillSummary => ({
  id,
  name: id,
  description: `${id}时用`,
  source: "builtin",
  folder: id,
  enabled: true,
  mode: "on-demand",
  error: null,
  manageIn: null,
  ruleCount: null,
  ...extra,
});

type Chat = { forwardedProps: Record<string, unknown>; question: string; threadId: string; focus: unknown };

function stubBackend(skills: SkillSummary[] = [skill("内置技能总览"), skill(WRAP_UP_SKILL_ID)]) {
  const chats: Chat[] = [];
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const path = new URL(url, "http://localhost").pathname;
      if (path === "/api/skills") return json({ root: "/data/skills", rootExists: true, skills });
      if (path === "/api/agent/chat") {
        const body = JSON.parse(String(init?.body)) as { forwardedProps: Record<string, unknown>; messages: { role: string; content: string }[] };
        const question = [...body.messages].reverse().find((one) => one.role === "user")?.content ?? "";
        const headers = init?.headers as Record<string, string>;
        const threadId = headers["x-agent-thread-id"];
        chats.push({ forwardedProps: body.forwardedProps, question, threadId, focus: JSON.parse(headers["x-agent-focus"] ?? "null") });
        const events = [
          { type: "RUN_STARTED", threadId, runId: "run-1" },
          { type: "TEXT_MESSAGE_START", messageId: "a-1", role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: "a-1", delta: "这一章没有要补的。" },
          { type: "TEXT_MESSAGE_END", messageId: "a-1" },
          { type: "RUN_FINISHED", threadId, runId: "run-1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (path.startsWith("/api/agent/threads/")) return json({ detail: "no" }, 404);
      if (path === "/api/agent/threads") return json([]);
      if (path === "/api/change-sets" || path === "/api/change-items") return json([]);
      if (method !== "GET") return json({ revision: 1 });
      return json({});
    }),
  );
  return { chats };
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "对这一章说点什么" });
const skillChip = () => document.querySelector<HTMLElement>('[data-context-chip="skills"]');
/** c2「名册」：有正文、不是光标所在那一章（光标那一章本来就在清单里，看不出这一下加没加）。 */
const LABEL = "第2章 名册";
const SENTENCE = wrapUpSentence(LABEL);

describe("备好的那一句（纯函数）", () => {
  const link: WrapUpLink = { kind: "chapter", targetId: "c2", label: LABEL, entry: cardContext(work, { kind: "chapter", id: "c2" })!, added: true };
  const empty: ChatDraft = { text: "", mentions: [] };

  it("框空着：就是这一句，链接在开头、正好是「@」+ 章名", () => {
    const next = wrapUpAsk(empty, link);
    expect(next.text).toBe(`@${LABEL} 写完了，帮我收尾这一章。`);
    expect(next.mentions).toHaveLength(1);
    const [mention] = next.mentions;
    expect(next.text.slice(mention.start, mention.end)).toBe(`@${LABEL}`);
    expect([mention.kind, mention.targetId, mention.added]).toEqual(["chapter", "c2", true]);
  });

  it("框里有作者没发的字：原样留在前面（连同链接），这一句另起一行接在后面", () => {
    const held: DraftMention = { ...link, kind: "concept", targetId: "k4", label: "北衙", key: "m-held", start: 2, end: 5 };
    const next = wrapUpAsk({ text: "先看@北衙 这条线  ", mentions: [held] }, link);
    expect(next.text).toBe(`先看@北衙 这条线\n${SENTENCE}`);
    expect(next.mentions[0]).toBe(held);
    const added = next.mentions[1];
    expect(next.text.slice(added.start, added.end)).toBe(`@${LABEL}`);
  });

  it("连点两下：末尾已经是这一句，原样不动", () => {
    const once = wrapUpAsk(empty, link);
    expect(wrapUpAsk(once, link)).toBe(once);
  });

  it("正文空着（只有空白也算）灰着、说为什么；有字能点", () => {
    expect(wrapUpBlocked("")).toBe(WRAP_UP_EMPTY);
    expect(wrapUpBlocked(" \n　")).toBe(WRAP_UP_EMPTY);
    expect(wrapUpBlocked("名册")).toBeNull();
    expect(WRAP_UP_EMPTY).toBe("这一章还没有正文");
  });
});

describe("点了以后协作栏里备好", () => {
  it("选中技能、@ 这一章、进清单、一句话、光标在框里末尾；一笔对话请求都不发；作者点发送才带着技能和链接发出去", async () => {
    const { chats } = stubBackend();
    open();
    expect(skillChip()).toBeNull();
    act(() => requestWrapUp("c2"));
    // 标签那一排里技能那一枚写「技能 1」（名字在摊开的卡里、发出去的请求里，下面按请求核）。
    await waitFor(() => expect(skillChip()?.textContent).toMatch(/^技能\s*1$/));
    expect(box().value).toBe(SENTENCE);
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(SENTENCE.length);
    // 这一章进了上下文清单：输入框上面那一排多一枚它（手动加的那一种，同框里 @ 一章）。
    expect(document.querySelector("[data-context-chips]")?.textContent).toContain("名册");
    expect(chats).toEqual([]);

    fireEvent.change(box(), { target: { value: `${SENTENCE}顺便看看伍长。` } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(1));
    expect(chats[0].question).toBe(`${SENTENCE}顺便看看伍长。`);
    expect(chats[0].forwardedProps["forcedSkillIds"]).toEqual([WRAP_UP_SKILL_ID]);
    expect(chats[0].forwardedProps["mentions"]).toEqual([{ kind: "chapter", targetId: "c2", label: LABEL, start: 0, end: LABEL.length + 1 }]);
  });

  it("框里已经有作者没发的字：不冲掉，这一句接在后面", async () => {
    stubBackend();
    open();
    fireEvent.change(box(), { target: { value: "我先记一句" } });
    act(() => requestWrapUp("c2"));
    await waitFor(() => expect(box().value).toBe(`我先记一句\n${SENTENCE}`));
  });

  it("技能关着：话照旧备好，技能不选（不让这一轮被后端挡下）", async () => {
    stubBackend([skill(WRAP_UP_SKILL_ID, { enabled: false })]);
    open();
    act(() => requestWrapUp("c2"));
    await waitFor(() => expect(box().value).toBe(SENTENCE));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(skillChip()).toBeNull();
  });

  it("正文是空的章：什么都不备", async () => {
    stubBackend();
    open();
    act(() => requestWrapUp("c4"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(box().value).toBe("");
    expect(skillChip()).toBeNull();
  });
});

describe("菜单那一项用的那只手", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider work={work} initialSurface="write">
      {children}
    </SessionProvider>
  );

  it("正文是空的章灰着、说为什么；有正文的能点", () => {
    stubBackend();
    const { result } = renderHook(() => useWrapUpChapter(), { wrapper });
    expect(result.current.blocked("c4")).toBe(WRAP_UP_EMPTY);
    expect(result.current.blocked("c2")).toBeNull();
  });
});

describe("章树右键那一项（CHAPTERSTATE 的章菜单，`chapterMenu.ts`）", () => {
  const structure = () => screen.getAllByRole("complementary")[0];
  const chapterRow = (id: string) => {
    const row = structure().querySelector<HTMLElement>(`[data-tree-row="${id}"] [data-chapter-row]`);
    if (row === null) throw new Error(`章 ${id} 那一行不在树上`);
    return row;
  };
  const wrapItem = () => within(screen.getByRole("menu")).getByRole("menuitem", { name: WRAP_UP_MENU_LABEL });

  it("右键有正文的一章：那一项能点，点了菜单收起、输入框备好", async () => {
    stubBackend();
    open();
    fireEvent.contextMenu(chapterRow("c2"));
    expect(wrapItem()).toBeEnabled();
    fireEvent.click(wrapItem());
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(box().value).toBe(SENTENCE));
  });

  it("正文是空的章：灰着，悬停「这一章还没有正文」", () => {
    stubBackend();
    open();
    fireEvent.contextMenu(chapterRow("c4"));
    expect(wrapItem()).toBeDisabled();
    expect(wrapItem()).toHaveAttribute("title", WRAP_UP_EMPTY);
  });

  it("多选着几章、右键勾着的那一章：灰着，悬停「一次只能收尾一章」", () => {
    stubBackend();
    open();
    fireEvent.click(within(structure()).getByRole("button", { name: "多选" }));
    for (const label of ["第2章 名册", "第3章 青绫纸"]) {
      fireEvent.click(within(structure()).getByRole("checkbox", { name: `选中「${label}」` }));
    }
    fireEvent.contextMenu(chapterRow("c3"));
    expect(screen.getByRole("menu", { name: "已选 2 章的菜单" })).toBeInTheDocument();
    expect(wrapItem()).toBeDisabled();
    expect(wrapItem()).toHaveAttribute("title", WRAP_UP_ONE_CHAPTER);
    expect(WRAP_UP_ONE_CHAPTER).toBe("一次只能收尾一章");
  });
});

describe("先切到那一章（WRAPUP 修 1）", () => {
  const structure = () => screen.getAllByRole("complementary")[0];
  const chapterButton = (id: string) => {
    const button = structure().querySelector<HTMLButtonElement>(`[data-tree-row="${id}"] [data-chapter-row] > button`);
    if (button === null) throw new Error(`章 ${id} 那一行不在树上`);
    return button;
  };
  const chapterRow = (id: string) => chapterButton(id).parentElement as HTMLElement;
  const wrapItem = () => within(screen.getByRole("menu")).getByRole("menuitem", { name: WRAP_UP_MENU_LABEL });
  /** 当前章：只有它那一行的按钮带 `aria-expanded`（收 / 开节拍）。 */
  const current = () => [...structure().querySelectorAll<HTMLElement>("[data-tree-row]")].find((row) => row.querySelector("[data-chapter-row] > button[aria-expanded]") !== null)?.dataset.treeRow;
  async function send() {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("停在第 1 章、右键第 2 章：正文切到第 2 章，发出去的焦点、清单里的「本章」都是第 2 章", async () => {
    const { chats } = stubBackend();
    open();
    fireEvent.click(chapterButton("c1"));
    expect(current()).toBe("c1");
    fireEvent.contextMenu(chapterRow("c2"));
    fireEvent.click(wrapItem());
    expect(current()).toBe("c2");
    await waitFor(() => expect(box().value).toBe(SENTENCE));
    expect(document.querySelector("[data-context-chips]")?.textContent).toContain("名册");
    await send();
    await waitFor(() => expect(chats).toHaveLength(1));
    expect(chats[0].focus).toEqual({ kind: "chapter", id: "c2" });
    // 「本章」那一段是第 2 章（送出去的清单正文）。
    expect(String(chats[0].forwardedProps["contextText"])).toContain("名册上第三十七行被墨点过。");
  });

  it("右键正开着的那一章：不切（不收起它的节拍），照样备好", async () => {
    stubBackend();
    open();
    fireEvent.click(chapterButton("c2"));
    const expanded = chapterButton("c2").getAttribute("aria-expanded");
    fireEvent.contextMenu(chapterRow("c2"));
    fireEvent.click(wrapItem());
    expect(current()).toBe("c2");
    expect(chapterButton("c2").getAttribute("aria-expanded")).toBe(expanded);
    await waitFor(() => expect(box().value).toBe(SENTENCE));
  });

  it("开着一条别的章的对话、框里有没发的字：这一句不进那一条，另开一条新对话备好；那一条框里的字原样还在", async () => {
    const { chats } = stubBackend();
    open();
    fireEvent.click(chapterButton("c1"));
    fireEvent.change(box(), { target: { value: "先看看第一章" } });
    await send();
    await waitFor(() => expect(chats).toHaveLength(1));
    await screen.findByText("这一章没有要补的。");
    const first = chats[0].threadId;
    fireEvent.change(box(), { target: { value: "我先记一句" } });

    fireEvent.contextMenu(chapterRow("c2"));
    fireEvent.click(wrapItem());
    await waitFor(() => expect(box().value).toBe(SENTENCE));
    expect(chatDraftOf(work.packageName, first)).toBe("我先记一句");
    await send();
    await waitFor(() => expect(chats).toHaveLength(2));
    expect(chats[1].threadId).not.toBe(first);
    expect(chats[1].focus).toEqual({ kind: "chapter", id: "c2" });
  });

  it("开着的是同一章的对话：就在那一条里接着备", async () => {
    const { chats } = stubBackend();
    open();
    fireEvent.click(chapterButton("c2"));
    fireEvent.change(box(), { target: { value: "先看看这一章" } });
    await send();
    await screen.findByText("这一章没有要补的。");
    fireEvent.contextMenu(chapterRow("c2"));
    fireEvent.click(wrapItem());
    await waitFor(() => expect(box().value).toBe(SENTENCE));
    await send();
    await waitFor(() => expect(chats).toHaveLength(2));
    expect(chats[1].threadId).toBe(chats[0].threadId);
  });
});

