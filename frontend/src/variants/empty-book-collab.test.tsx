import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { emptyWork, work as sample } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, openProposalPopup } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 空书也能协作（作者 2026-10-01：「刚创建的书为什么不显示协作框，要求允许显示协作框进行协作哈，包括没有章节的时候，右侧也应该
 * 有协作侧边栏。没有上下文嵌入的条目你就留空」）。
 *
 * 从前协作的焦点只有「章」一种，书里一章都没有时焦点是 `null`：铸不出新对话的 id，发问、「＋ 新对话」一概挡住；创作页没章那一支
 * 连右栏都不画（底栏跟着不画）。所以新建的书三个页面都协作不了。现在没有章就钉在整本书上（`{"kind":"work"}`），有了章照旧钉在章上。
 *
 * 这一份问的是**接线**：从 `VariantA` 进来，真会话、真协作格，只把网络换成一个记状态的假后端。
 *
 * - 三个页面各一条：侧栏在、能输入能发（请求带的焦点是整本书）、「＋ 新对话」开得出来；
 * - 创作页没章那一支右栏在（变异「没章时照旧不画右栏」红在这里）；
 * - 发出去的字里没有任何「这一章」的段落，守则 / 设定 / 资料照常带；屏幕上勾着的每一行一字不差在发出去的字里；
 * - 一条对话跨焦点：空书里说两轮 → 建第一章 → 同一条接着说 → 再建一章接着说，五轮各带各的焦点；抬头只在第一轮和换了焦点
 *   的那一轮印钉在哪（CONTROL 2026-10-01 返修），本次发的和重开读回来的同一个规矩；
 * - 采纳 AI 提的「新添一章」之后，创作页换成有章的样子，协作那一格不重挂、正在说的那一条接着说。
 */

/** 协作格挂载 / 卸载几次（同 `collab-dock.test.tsx`）：「协作那一格不断」问的是同一个实例，不是屏幕上字还在不在。 */
const lifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock("../agent/CollabThread", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/CollabThread")>();
  const { createElement, useEffect } = await import("react");
  function CountedCollabThread(props: Parameters<typeof actual.CollabThread>[0]) {
    useEffect(() => {
      lifecycle.mounts += 1;
      return () => {
        lifecycle.unmounts += 1;
      };
    }, []);
    return createElement(actual.CollabThread, props);
  }
  return { ...actual, CollabThread: CountedCollabThread };
});

beforeEach(() => {
  lifecycle.mounts = 0;
  lifecycle.unmounts = 0;
});

const WHOLE_BOOK_HEADER = '{"kind":"work"}';
const WORK_THREAD = /^work~[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * 一本刚建的书，但不是一张白纸：作者先在世界观页建了一张设定卡、一份参考资料，在设置里写了一条守则——这些不依赖章，
 * 空书上照样该带。卡不挂任何时刻（空书上没有时间轴），所以「此刻」（初始）它在。
 */
function emptyBook(): Work {
  const concept = sample.concepts.find((card) => card.existsFrom === null && card.existsUntil === null);
  if (concept === undefined) throw new Error("fixture broken: 样例书里没有一张不挂时刻的设定卡");
  return {
    ...emptyWork,
    concepts: [{ ...concept, snapshots: {} }],
    relations: [],
    materials: [{ ...sample.materials[0], position: 0 }],
    writingRules: [
      {
        id: "rule-1",
        text: "第三人称，不用倒叙",
        enabled: true,
        createdAt: "2026-10-01T00:00:00Z",
        updatedAt: "2026-10-01T00:00:00Z",
        sourceChangeItemId: null,
        scope: [],
      },
    ],
  };
}

type Chat = { threadId: string; focus: string; body: { forwardedProps: { contextText: string } } };

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (headers === undefined) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((one) => one.toLowerCase() === name);
  return key === undefined ? undefined : record[key];
}

/** AI 在空书上提的那一条「新添一章」：形状照后端 `propose_chapter_add` 真回的那一份（`base` 是空的，落在「未分卷」开头）。 */
const NEW_CHAPTER_ID = "01M3TNMY2N3FBYJEHS6M3J7G3G";
function chapterAddItem(): ChangeItemView {
  return {
    id: "item-chapter",
    versionRootId: "item-chapter",
    versionNumber: 1,
    setId: "set-1",
    position: 0,
    kind: "chapter.add",
    target: { afterId: null, volumeId: null },
    payload: {
      afterId: null,
      chapterId: NEW_CHAPTER_ID,
      outline: "写他第一次巡夜",
      text: "他推开门，海风把桌上的纸吹得翻了个身。",
      title: "夜巡",
      volumeId: null,
    },
    rationale: "书里还没有章，先建第一章。",
    base: {},
    variantGroup: "g-chapter",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/**
 * 记状态的假后端。每一句当场答完、整轮存下（带着那一轮的焦点，同 `collab.save_round`）；`proposeChapterOnFirst` 时第一句的回答里
 * 带一次 `propose_chapter`，那一条进清单。写入一律成功。
 */
function stubBackend(options: { proposeChapterOnFirst?: boolean; live?: boolean } = {}) {
  const chats: Chat[] = [];
  const writes: { method: string; url: string; body: unknown }[] = [];
  const saved: Record<string, Record<string, unknown>[]> = {};
  const sets: ChangeSetView[] = [];
  const items: ChangeItemView[] = [];
  let remoteBook: Work | undefined;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const path = new URL(url, "http://localhost").pathname;
      if (method === "GET" && path === "/api/work" && remoteBook !== undefined) return json(remoteBook);
      if (path === "/api/agent/chat") {
        // 探模型那一下（`probeModel`）不带请求体：照真后端回 400，那一侧当「配好了」。
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headerOf(init, "x-agent-thread-id") ?? "?";
        const focus = headerOf(init, "x-agent-focus") ?? "";
        const body = JSON.parse(raw) as Chat["body"] & { messages: { role: string; content: string }[] };
        chats.push({ threadId, focus, body });
        const n = chats.length;
        const question = [...body.messages].reverse().find((one) => one.role === "user")?.content ?? "";
        const answer = `收到第 ${n} 句。`;
        const events: Record<string, unknown>[] = [{ type: "RUN_STARTED", threadId, runId: `run-${n}` }];
        const toolCalls: Record<string, unknown>[] = [];
        if (options.proposeChapterOnFirst === true && n === 1) {
          const item = chapterAddItem();
          sets.push({ id: item.setId, threadId, roundId: `round-${n}`, createdAt: "2026-10-01T00:00:00Z", status: "pending" });
          items.push(item);
          const result = { message: "已记入清单第 1 条", item };
          toolCalls.push({ name: "propose_chapter", args: { action: "add", title: "夜巡" }, result });
          events.push(
            { type: "TOOL_CALL_START", toolCallId: "tc-1", toolCallName: "propose_chapter" },
            { type: "TOOL_CALL_ARGS", toolCallId: "tc-1", delta: JSON.stringify({ action: "add", title: "夜巡" }) },
            { type: "TOOL_CALL_END", toolCallId: "tc-1" },
            { type: "TOOL_CALL_RESULT", messageId: "tm-1", toolCallId: "tc-1", content: JSON.stringify(result) },
          );
        }
        events.push(
          { type: "TEXT_MESSAGE_START", messageId: `a-${n}`, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: `a-${n}`, delta: answer },
          { type: "TEXT_MESSAGE_END", messageId: `a-${n}` },
          { type: "RUN_FINISHED", threadId, runId: `run-${n}` },
        );
        saved[threadId] = [
          ...(saved[threadId] ?? []),
          {
            id: `round-${n}`,
            createdAt: new Date().toISOString(),
            focus: JSON.parse(focus) as unknown,
            userMessage: question,
            contextText: body.forwardedProps.contextText,
            assistantText: answer,
            toolCalls,
          },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (path === "/api/agent/threads") {
        // 目录那一行认的是第一轮的焦点（服务端 `thread.focus_json`）。
        return json(
          Object.entries(saved).map(([threadId, rounds]) => ({
            threadId,
            focus: rounds[0].focus,
            createdAt: "2026-10-01T00:00:00Z",
            updatedAt: "2026-10-01T00:00:00Z",
            roundCount: rounds.length,
            firstMessage: rounds[0].userMessage,
          })),
        );
      }
      if (path.startsWith("/api/agent/threads/")) {
        const threadId = decodeURIComponent(path.slice("/api/agent/threads/".length));
        return saved[threadId] === undefined ? json({ detail: "no such thread" }, 404) : json({ rounds: saved[threadId] });
      }
      if (path.startsWith("/api/change-sets/") && path.endsWith("/items")) {
        const setId = decodeURIComponent(path.split("/change-sets/")[1].split("/items")[0]);
        return json(items.filter((one) => one.setId === setId));
      }
      if (path === "/api/change-sets") {
        const asked = new URL(url, "http://localhost").searchParams.get("threadId");
        return json(asked === null ? sets : sets.filter((one) => one.threadId === asked));
      }
      if (path === "/api/change-items" && method === "GET") return json(items);
      if (path === "/api/change-items/adopt" && method === "POST") {
        const body = JSON.parse(raw ?? "{}") as { itemIds?: string[] };
        writes.push({ method, url, body });
        const [itemId] = body.itemIds ?? [];
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) {
          target.status = "adopted";
          target.application = {
            kind: "chapterAdd",
            chapterId: NEW_CHAPTER_ID,
            volumeId: null,
            afterId: null,
            title: "夜巡",
            text: "他推开门，海风把桌上的纸吹得翻了个身。",
            outline: "写他第一次巡夜",
          } as never;
        }
        remoteBook = {
          ...emptyBook(),
          chapters: [
            {
              id: NEW_CHAPTER_ID,
              volumeId: null,
              position: 0,
              title: "夜巡",
              text: "他推开门，海风把桌上的纸吹得翻了个身。",
              wordCount: 19,
              version: 1,
              outline: "写他第一次巡夜",
              beats: [],
              timePointId: null, status: "draft",
            },
          ],
        };
        return json({
          results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }],
          stoppedAt: null,
          revision: writes.length,
          historyVersionId: "h1",
        });
      }
      if (path.startsWith("/api/change-items/") && method === "PATCH") {
        const target = items.find((one) => path.includes(one.id));
        const patch = JSON.parse(raw ?? "{}") as Record<string, unknown>;
        writes.push({ method, url, body: patch });
        if (target !== undefined) {
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) target.application = patch["application"] as never;
        }
        return json(target);
      }
      if (path === "/api/history" && method === "POST") {
        return json({ id: "h1", createdAt: "2026-10-01T00:00:00Z", label: "应用变更前", packageTitle: "未命名", source: "before-apply" });
      }
      if (url.includes("/existence-impact")) return json({ snapshotsOutsideRange: 0 });
      if (method !== "GET") {
        writes.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as unknown) });
        return json({ revision: writes.length });
      }
      return json({});
    }),
  );
  return { chats, writes, saved, items };
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
function session(): Session {
  if (current === null) throw new Error("session missing");
  return current;
}

function open(surface: "write" | "plan" | "world", book: Work = emptyBook()) {
  current = null;
  return render(
    <SessionProvider work={book} initialSurface={surface}>
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
}

function sidebar(): HTMLElement {
  return screen.getByRole("complementary", { name: "统一侧边栏" });
}

function livePane(): HTMLElement {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-view="live"]');
  if (pane === null) throw new Error("正在说的那一条不在");
  return pane;
}

/** 空书上输入框那句话：没有「这一章」可言。 */
const BOX = "对这本书说点什么";

async function ask(text: string, label = BOX) {
  fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 正在说的那一条里，每一轮抬头上印的「钉在哪」，一轮一格、按先后；这一轮没印就是 `null`。 */
function roundFocusByRound(): (string | null)[] {
  return [...livePane().querySelectorAll<HTMLElement>("article[data-round-index]")].map(
    (round) => round.querySelector("[data-round-focus]")?.textContent ?? null,
  );
}

/** 「上下文」卡里此刻勾着的行的标题（同 `margin-panel.test.tsx` 的 `checkedTitles`）。 */
function checkedTitles(): string[] {
  // 摊开那张卡：~~卡抬头那一行~~——作者 11-14 · B 起是输入框上面那一排里「共 N 项」那一枚（在输入框那一截里，不在对话那一片里）。
  const toggle = screen.getByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  // 上下文是盖在整页上的弹窗（第二期 2d；~~摊开的卡在正在说的那一条里~~）。
  return within(screen.getByRole("dialog", { name: "上下文" }))
    .getAllByRole("group")
    .filter((row) => {
      const box = within(row).queryByRole("checkbox");
      return box !== null && (box as HTMLInputElement).checked;
    })
    .map((row) => row.getAttribute("aria-label") ?? "")
    .filter((title) => !title.includes("→"));
}

describe.each(["write", "plan", "world"] as const)("空书 · %s 页", (surface) => {
  it("协作侧栏在、能输入能发（焦点是整本书）、「＋ 新对话」开得出来", async () => {
    const backend = stubBackend();
    open(surface);
    // 侧栏和底栏都在：底栏那一条不画的话，输入框无处可放。
    expect(sidebar()).toBeInTheDocument();
    expect(document.querySelector<HTMLElement>("[data-collab-dock]")?.hidden).toBe(false);

    // 目录抬头上那颗「＋ 新对话」按得下去（`enterLiveThread` 走的就是它），进去是一条还没建的新对话。
    enterLiveThread();
    expect(within(livePane()).getByText("全书")).toBeInTheDocument(); // ~~整本书~~（作者 11-15）
    await waitFor(() => expect(screen.getByRole("textbox", { name: BOX })).toBeInTheDocument());

    await ask("这本书想写一个巡夜人的故事，先帮我想想开头。");
    await waitFor(() => expect(within(livePane()).getByText("收到第 1 句。")).toBeInTheDocument());
    expect(backend.chats).toHaveLength(1);
    expect(backend.chats[0].focus).toBe(WHOLE_BOOK_HEADER);
    expect(backend.chats[0].threadId).toMatch(WORK_THREAD);

    // 说过一轮之后抬头上那颗「＋ 新对话」按得下去：开一条新的，下一句落在另一条上。
    const fresh = within(livePane()).getByRole("button", { name: "＋ 新对话" });
    await waitFor(() => expect(fresh).toBeEnabled());
    fireEvent.click(fresh);
    await ask("换个思路：从女主角写起。");
    await waitFor(() => expect(backend.chats).toHaveLength(2));
    expect(backend.chats[1].focus).toBe(WHOLE_BOOK_HEADER);
    expect(backend.chats[1].threadId).toMatch(WORK_THREAD);
    expect(backend.chats[1].threadId).not.toBe(backend.chats[0].threadId);
  });
});

describe("空书 · 创作页没章那一支", () => {
  it("中间照旧是「还没有任何卷章」、左边结构树能建第一章，右边协作那一栏在", async () => {
    stubBackend();
    open("write");
    expect(screen.getByText("这个作品还没有任何卷章")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "建第一章" })).toBeInTheDocument();
    // 右栏是 `WriteSidebar`：协作格挂在它的 `CollabPaneSlot` 里。变异「没章时照旧不画右栏」：这几句当场红。
    const right = sidebar();
    expect(right.querySelector('[data-collab-slot="pane"] [data-collab-host="pane"]')).not.toBeNull();
    // 开页停在协作主页（~~读回来之后抬头是「历史」~~：作者 11-15 那个标题删了，认最上面那一行筛选），那一句说的是「从这里开始」——空书上没有「这一章」可言。
    expect(await within(right).findByRole("group", { name: "筛选" })).toBeInTheDocument();
    expect(within(right).getByText("这本书还没有过协作记录。在下面写下想问的，第一条就从这里开始。")).toBeInTheDocument();
  });
});

describe("空书 · 发出去的上下文", () => {
  it("没有任何「这一章」的段落；守则、设定、资料照常带；屏幕上勾着的每一行都一字不差在发出去的字里", async () => {
    const backend = stubBackend();
    open("write");
    enterLiveThread();
    const confirmed = checkedTitles();
    // 「当前选区」那一区空着：照别的空区那一句说，不写「未知章节」。
    const dialog = screen.getByRole("dialog", { name: "上下文" });
    const selection = within(dialog).getByRole("region", { name: "当前选区" });
    expect(within(selection).getByText("这一区暂时没有内容")).toBeInTheDocument();
    expect(dialog.textContent).not.toContain("未知章节");
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭上下文" }));

    await ask("先把人物关系理一理。");
    await waitFor(() => expect(backend.chats).toHaveLength(1));
    const sent = backend.chats[0].body.forwardedProps.contextText;

    // 跟着「这一章」走的那几段一段都不出现，也不编一章出来。
    for (const heading of ["【正在写的位置】", "【正文】", "【选区邻近", "【这一章的节拍进度", "【此刻在场的人"]) {
      expect(sent).not.toContain(heading);
    }
    expect(sent).not.toContain("未知章节");
    expect(sent).not.toContain("当前章");
    // 不跟章走的照常带。
    expect(sent).toContain("【写作守则");
    expect(sent).toContain("第三人称，不用倒叙");
    expect(sent).toContain("【设定与关系】");
    expect(sent).toContain("【参考资料】");

    // margin-panel 那条「作者确认的就是送出的」在空书里照旧成立。
    expect(confirmed.length).toBeGreaterThan(0);
    for (const title of confirmed) expect(sent).toContain(title);
  });
});

describe("空书 · 一条对话跨焦点", () => {
  /**
   * 「整本书、整本书、第1章、第1章、第2章」五轮：抬头上印钉在哪的只有第 1、3、5 轮（CONTROL 2026-10-01 返修：只在第一轮、
   * 以及焦点和上一轮不同的那一轮印）。变异「每轮都印」红在第 2、4 轮那两个 `null` 上；「只看第一轮、换了焦点不印」红在第
   * 3、5 轮上。本次发的轮次（`buildRounds` 的 `sentFocus`）和重开读回来的轮次（`parseStoredThread`）各问一遍。
   */
  it("整本书 ×2 → 建第一章 ×2 → 再建一章 ×1：同一条对话，抬头只在第 1、3、5 轮印钉在哪，重开读回来也一样", async () => {
    // 建第一章那一下创作页不卸、从没章那一支换到有章那一支：hook 次序不许变（React 会往 console.error 里报）。
    const consoleError = vi.spyOn(console, "error");
    const backend = stubBackend();
    const view = open("write");
    enterLiveThread();
    await ask("一");
    await waitFor(() => expect(within(livePane()).getByText("收到第 1 句。")).toBeInTheDocument());
    await ask("二");
    await waitFor(() => expect(within(livePane()).getByText("收到第 2 句。")).toBeInTheDocument());

    // 建第一章：结构树上那一颗（空书上唯一的建章入口）。
    fireEvent.click(screen.getByRole("button", { name: "建第一章" }));
    await waitFor(() => expect(session().planWork.chapters).toHaveLength(1));
    const firstId = session().planWork.chapters[0].id;
    // 建出来叫「未命名」、左栏那一行进章名编辑（2026-10-05 起和「＋ 添加章」同一套；~~叫「新的一章」、正文抬头进编辑态~~）：
    // 在那儿敲名字回车，同下面第二章那一步。
    const firstName = within(screen.getAllByRole("complementary")[0]).getByRole("textbox", { name: "第1章章名" });
    expect(firstName).toHaveValue("未命名");
    expect(document.activeElement).toBe(firstName);
    fireEvent.change(firstName, { target: { value: "序章" } });
    fireEvent.keyDown(firstName, { key: "Enter" });
    await waitFor(() => expect(session().planWork.chapters[0].title).toBe("序章"));
    // 输入框换回「这一章」那一句：焦点跟着光标落到了第一章上。
    await waitFor(() => expect(screen.getByRole("textbox", { name: "对这一章说点什么" })).toBeInTheDocument());
    await ask("三", "对这一章说点什么");
    await waitFor(() => expect(within(livePane()).getByText("收到第 3 句。")).toBeInTheDocument());
    await ask("四", "对这一章说点什么");
    await waitFor(() => expect(within(livePane()).getByText("收到第 4 句。")).toBeInTheDocument());

    // 再建一章：「未分卷」那一组末尾那一行「＋ 添加章」，建完光标落到新的那一章上。~~先在框里敲名字再按 ✓~~——2026-10-04
    // 起点一下就建「未命名」、新那一行进章名编辑，在那儿敲名字按 ✓。
    // 每一步重新取树：建出来的那一章开在一个新标签里，章树跟着重挂（作者 11-15 批的标签页；~~点之前取一次、后面一直用~~，那是卸掉的那一棵）。
    const tree = () => screen.getAllByRole("complementary")[0];
    fireEvent.click(within(tree()).getByRole("button", { name: "在「未分卷」末尾添加章" }));
    fireEvent.change(within(tree()).getByRole("textbox", { name: "第2章章名" }), { target: { value: "夜巡" } });
    fireEvent.click(within(tree()).getByRole("button", { name: "确认第2章章名" }));
    await waitFor(() => expect(session().planWork.chapters).toHaveLength(2));
    const secondId = session().planWork.chapters.find((one) => one.id !== firstId)?.id;
    if (secondId === undefined) throw new Error("第二章没建出来");
    await waitFor(() => expect(session().chapterId).toBe(secondId));
    await ask("五", "对这一章说点什么");
    await waitFor(() => expect(within(livePane()).getByText("收到第 5 句。")).toBeInTheDocument());

    const chapterHeader = (id: string) => JSON.stringify({ id, kind: "chapter" });
    expect(backend.chats.map((one) => one.focus)).toEqual([
      WHOLE_BOOK_HEADER,
      WHOLE_BOOK_HEADER,
      chapterHeader(firstId),
      chapterHeader(firstId),
      chapterHeader(secondId),
    ]);
    // 同一条：开着哪一条就进哪一条（单 32，作者 11-10）——整本书 → 第一章 → 第二章，换焦点不换对话。~~接续规则认不出「整本书 → 第一章」算不算跨章，
    // 按「不打断」接着说；第一章 → 第二章没过超时，也接着说~~：「跨章 + 超时」那一条删了。
    expect(new Set(backend.chats.map((one) => one.threadId)).size).toBe(1);

    const firstLabel = session().planWork.chapters.find((one) => one.id === firstId)?.title ?? "";
    const expectPrinted = (labels: (string | null)[]) => {
      expect(labels).toHaveLength(5);
      expect(labels[0]).toBe("全书");
      expect(labels[1]).toBeNull();
      expect(labels[2]).toContain(firstLabel);
      expect(labels[3]).toBeNull();
      expect(labels[4]).toContain("夜巡");
    };
    expectPrinted(roundFocusByRound());
    // 抬头那一行小字跟着焦点换了。
    expect(within(livePane()).queryByText("全书", { selector: "header *" })).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();

    // 重开：从目录点进这一条，五轮从「库里」读回来，同一个规矩；目录那一行写第一轮的「整本书」。
    const chapters = session().planWork.chapters;
    view.unmount();
    open("write", { ...emptyBook(), chapters });
    /*
      重开照这台电脑上的标签记录摆（第二期 2a）：协作那个标签记着的是这一条，开页直接在它里面（~~停在目录~~）。这一条问的是「从主页点进来、五轮从库里读回来」：
      先点「‹ 列表」回主页。
    */
    await waitFor(() => expect(within(sidebar()).getByRole("button", { name: "列表" })).toBeInTheDocument());
    fireEvent.click(within(sidebar()).getByRole("button", { name: "列表" }));
    const row = await within(sidebar()).findByRole("button", { name: /^一/ });
    expect(within(row).getByText("全书")).toBeInTheDocument();
    fireEvent.click(row);
    await waitFor(() => expect(roundFocusByRound()).toHaveLength(5));
    expectPrinted(roundFocusByRound());
  });
});

describe("空书 · 采纳 AI 提的第一章", () => {
  it("采纳之后创作页换成有章的样子；协作那一格不重挂，正在说的那一条接着说、焦点换成那一章", async () => {
    const backend = stubBackend({ proposeChapterOnFirst: true });
    open("write");
    enterLiveThread();
    await ask("帮我建第一章。");
    const apply = await within(livePane()).findByRole("button", { name: "应用" });
    const mountsBefore = lifecycle.mounts;
    const box = screen.getByRole("textbox", { name: BOX });
    fireEvent.click(apply);

    // 写进作品：交由后端 `POST /change-items/adopt`，页面接书落出 AI 提议那一刻铸好的 id。
    await waitFor(() =>
      expect(backend.writes.some((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))).toBe(true),
    );
    expect(backend.writes.some((one) => one.method === "POST" && one.url.endsWith("/chapters"))).toBe(false);
    // 创作页换成有章的样子：光标落到了这第一章上（采纳不切章，但空书上「别处」不存在）。
    await waitFor(() => expect(session().chapterId).toBe(NEW_CHAPTER_ID));
    await waitFor(() => expect(screen.queryByText("这个作品还没有任何卷章")).toBeNull());
    expect(screen.getByRole("textbox", { name: "章节正文" })).toBeInTheDocument();

    // 协作那一格不断：同一个实例（一次都没卸），说过的那一轮还在。
    expect(lifecycle.unmounts).toBe(0);
    expect(lifecycle.mounts).toBe(mountsBefore);
    expect(within(livePane()).getByText("收到第 1 句。")).toBeInTheDocument();
    // 输入框换了那句话，但还是同一个节点（换 `key` 重挂的话节点就换了）。
    await waitFor(() => expect(screen.getByRole("textbox", { name: "对这一章说点什么" })).toBe(box));

    await ask("接着写这一章的开头。", "对这一章说点什么");
    await waitFor(() => expect(backend.chats).toHaveLength(2));
    expect(backend.chats[1].threadId).toBe(backend.chats[0].threadId);
    expect(backend.chats[1].focus).toBe(JSON.stringify({ id: NEW_CHAPTER_ID, kind: "chapter" }));
  });
});

describe("空书 · live mode 开着时采纳 AI 提的第一章", () => {
  it("提议一到，胶囊停在它上面、树上画着那一章的影子；在胶囊上应用：写进作品、创作页换成那一章，一个错都不抛", async () => {
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => errors.push(event.error);
    window.addEventListener("error", onError);
    const consoleError = vi.spyOn(console, "error");
    try {
      const backend = stubBackend({ proposeChapterOnFirst: true, live: true });
      open("write");
      enterLiveThread();
      await ask("帮我建第一章。");
      // live 开着：这一条进了导航，胶囊停在它上面（定位得住：新添一章画在结构树上）。
      // live 卡抬头上那一组（~~胶囊 `LiveCapsule` 那一组，live mode 面板上另有一组同名的~~：2026-10-05 并成一组）。
      // AI 顺势进的预览弹出栏收着（第二期 2c，`liveEnteredBy`）：胶囊在那一栏最上面一格，先展开。
      await waitFor(() => expect(document.querySelector("[data-proposal-bar] [data-proposal-toggle]")).not.toBeNull());
      openProposalPopup();
      const capsule = await screen.findByRole("group", { name: "审阅提议导航" });
      const deck = await within(capsule).findByRole("group", { name: "批阅" });
      /*
        影子：那一章还不在作品里，树上「未分卷」那一组开头画着它（绿影，`data-live-ghost`）。~~空书上那一组桶空就不出~~——
        胶囊说「第 1 / 1 处」、树上一行绿影都没有（`StructureTree` 的 `buckets`，2026-10-01 补）。
      */
      const tree = screen.getAllByRole("complementary")[0];
      const ghost = tree.querySelector<HTMLElement>("[data-live-ghost]");
      expect(ghost?.textContent).toContain("夜巡");
      fireEvent.click(within(deck).getByRole("button", { name: "应用" }));
      await waitFor(() =>
        expect(backend.writes.some((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))).toBe(true),
      );
      expect(backend.writes.some((one) => one.method === "POST" && one.url.endsWith("/chapters"))).toBe(false);
      await waitFor(() => expect(session().chapterId).toBe(NEW_CHAPTER_ID));
      await waitFor(() => expect(screen.queryByText("这个作品还没有任何卷章")).toBeNull());
      expect(lifecycle.unmounts).toBe(0);
      expect(errors).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("error", onError);
      consoleError.mockRestore();
    }
  });
});
