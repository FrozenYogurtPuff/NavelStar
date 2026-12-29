import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { effectiveRightWidth, getAppearance, setAppearance } from "../appearance";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import { Glyph } from "../ui";
import { VariantA } from "./VariantA";
import { railButton, railLabel } from "./railTestKit";

/*
 * 协作那一格常驻（换页不卸）+ 三页底部协作栏 + 收成浮动按钮（live mode 第一块 LB，`CollabDock.tsx`）。
 *
 * ## 为什么有这一份
 *
 * L0 探针（`research/l0-probe-page-switch.md`）在组件层和真浏览器里都跑出来：回答到一半换页，协作格连同 AG-UI runtime 一起
 * 卸掉，那条对话请求当场中止，真后端同一刻取消这一轮——后面的提议不产生、这一轮不存、已进库的提议成了「目录里算待处理、
 * 点进去找不到卡」的孤儿、输入框里没发的字丢掉。下面前五条就是那五问，一条一条翻过来问。
 *
 * ## 假后端照真后端那样取消
 *
 * 第 2 句的 SSE 流压住，由测试一步步放。**请求的 `AbortSignal` 一触发，「服务端」就当这一轮被取消**：后面推不进任何事件、
 * 提议不再进库、这一轮不存（探针里真后端就是这样：`CancelledError`）。所以协作格要是在换页时又被卸掉，红的不只是
 * 「signal 没 abort」那一句，第二张卡、后半句、存下的轮数都会跟着红。
 *
 * ## 「同一个实例」怎么守
 *
 * 屏幕上字还在不够：字可以住在会话上、重挂之后照样摆回来，那样 runtime 和正在跑的那一轮照样断。所以把 `CollabThread` 在
 * 模块边界上包一层计数（`lifecycle`：挂载几次、卸载几次），换来换去之后问它是不是只挂过一次、一次都没卸过；再问输入框
 * 是不是**同一个 DOM 节点**——`createPortal` 的容器一换，React 会把里面整棵重建，节点就换了。
 */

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

const Q1 = "第一句：先随便问问。";
const A1 = "第一轮的回答。";
const Q2 = "第二句：这一段浆色再想想。";
const A2_HEAD = "先提一条，";
const A2_TAIL = "再提一条，说完了。";
const CARD1 = "纸背还有一道暗记";
const CARD2 = "墨色也不对";
const UNSENT = "还没发出去的这一句";

function seedChapterText(chapterId: string): string {
  const found = work.chapters.find((item) => item.id === chapterId);
  if (found === undefined) throw new Error(`fixture broken: 没有这一章 ${chapterId}`);
  return found.text;
}

function proposal(id: string, setId: string, position: number, proposed: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "浆色也对不上" },
    payload: { text: proposed },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: seedChapterText("c3") },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const headers = init?.headers;
  if (headers === undefined) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((one) => one.toLowerCase() === name);
  return key === undefined ? undefined : record[key];
}

type Backend = ReturnType<typeof stubBackend>;

/**
 * 记状态的假后端。第 1 句当场说完并存下（给导航条凑够两轮）；第 2 句的流压住，由 `propose` / `finish` 一步步放。
 */
function stubBackend() {
  const sets: ChangeSetView[] = [];
  const items: ChangeItemView[] = [];
  const saved: Record<string, unknown[]> = {};
  let chats = 0;
  /** `GET /agent/threads`（目录）被读了几次。 */
  const reads = { threadList: 0 };
  const held: {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
    signal: AbortSignal | null;
    threadId: string | null;
    /** 「服务端」把这一轮取消了（请求被中止）。之后什么都不再发生。 */
    cancelled: boolean;
  } = { controller: null, signal: null, threadId: null, cancelled: false };

  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
  const encode = (event: unknown) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      if (url.endsWith("/agent/threads")) {
        reads.threadList += 1;
        return json(
          Object.entries(saved).map(([threadId, rounds]) => ({
            threadId,
            focus: { kind: "chapter", id: "c3" },
            createdAt: "2026-09-17T00:00:00Z",
            updatedAt: "2026-09-17T00:00:00Z",
            roundCount: rounds.length,
            firstMessage: Q1,
          })),
        );
      }
      if (url.includes("/agent/threads/")) {
        const threadId = decodeURIComponent(url.split("/agent/threads/")[1]);
        return json({ rounds: saved[threadId] ?? [] });
      }
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headerOf(init, "x-agent-thread-id") ?? "?";
        chats += 1;
        if (chats === 1) {
          saved[threadId] = [{ id: "round-1", userMessage: Q1, assistantText: A1, toolCalls: [] }];
          return new Response(
            [
              { type: "RUN_STARTED", threadId, runId: "run-1" },
              { type: "TEXT_MESSAGE_START", messageId: "a1", role: "assistant" },
              { type: "TEXT_MESSAGE_CONTENT", messageId: "a1", delta: A1 },
              { type: "TEXT_MESSAGE_END", messageId: "a1" },
              { type: "RUN_FINISHED", threadId, runId: "run-1" },
            ]
              .map((event) => `data: ${JSON.stringify(event)}\n\n`)
              .join(""),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          );
        }
        held.threadId = threadId;
        held.signal = init?.signal ?? null;
        held.signal?.addEventListener("abort", () => {
          held.cancelled = true;
        });
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            held.controller = controller;
          },
          cancel() {
            held.cancelled = true;
          },
        });
        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.includes("/change-sets/") && url.includes("/items")) {
        const setId = decodeURIComponent(url.split("/change-sets/")[1].split("/items")[0]);
        return json(items.filter((one) => one.setId === setId));
      }
      if (url.includes("/change-sets?threadId=")) {
        const params = new URL(url, "http://localhost").searchParams;
        const groups = sets.filter((one) => one.threadId === params.get("threadId"));
        if (params.get("includeItems") !== "true") return json(groups);
        return json(groups.map((group) => ({
          ...group,
          items: items.filter((item) => item.setId === group.id).map((item) => ({ ...item, batchId: null, batchSize: 0 })),
        })));
      }
      if (url.endsWith("/change-sets")) return json(sets);
      if (url.endsWith("/change-items")) return json(items);
      return json({ revision: 1 });
    }),
  );

  /** 往第 2 句的流里推。先做服务端那一侧的副作用（提议进库、整轮存下）；这一轮已经取消了就什么都不做。 */
  function emit(events: Record<string, unknown>[], sideEffect?: () => void) {
    if (held.cancelled || held.controller === null) return;
    sideEffect?.();
    for (const event of events) held.controller.enqueue(encode(event));
  }

  function start() {
    emit([{ type: "RUN_STARTED", threadId: held.threadId, runId: "run-2" }]);
  }

  function propose(n: 1 | 2) {
    const id = `i-${n}`;
    const setId = "s-2";
    const call = `tc-${n}`;
    emit(
      [
        { type: "TOOL_CALL_START", toolCallId: call, toolCallName: "propose_text_change" },
        { type: "TOOL_CALL_ARGS", toolCallId: call, delta: '{"chapter_id":"c3","anchor":"浆色也对不上"}' },
        { type: "TOOL_CALL_END", toolCallId: call },
        {
          type: "TOOL_CALL_RESULT",
          messageId: `tm-${n}`,
          toolCallId: call,
          content: JSON.stringify({
            message: `已记入清单第 ${n} 条`,
            item: { id, setId, position: n - 1, status: "pending" },
          }),
        },
      ],
      () => {
        if (!sets.some((one) => one.id === setId)) {
          sets.push({
            id: setId,
            threadId: held.threadId ?? "?",
            roundId: "round-2",
            createdAt: "2026-09-17T00:00:00Z",
            status: "pending",
          });
        }
        items.push(proposal(id, setId, n - 1, `浆色也对不上，${n === 1 ? CARD1 : CARD2}`));
      },
    );
  }

  function say(delta: string, messageId: string) {
    emit([
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta },
      { type: "TEXT_MESSAGE_END", messageId },
    ]);
  }

  function finish() {
    const threadId = held.threadId ?? "?";
    say(A2_TAIL, "a2b");
    emit([{ type: "RUN_FINISHED", threadId, runId: "run-2" }], () => {
      saved[threadId] = [
        ...(saved[threadId] ?? []),
        {
          id: "round-2",
          userMessage: Q2,
          assistantText: `${A2_HEAD}${A2_TAIL}`,
          toolCalls: [1, 2].map((n) => ({
            name: "propose_text_change",
            args: {},
            result: { message: `已记入清单第 ${n} 条`, item: { id: `i-${n}` } },
          })),
        },
      ];
    });
    if (!held.cancelled) held.controller?.close();
  }

  return { held, items, saved, reads, start, propose, say, finish };
}

function openWrite(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

function sidebar() {
  return screen.getByRole("complementary", { name: "统一侧边栏" });
}

function livePane(): HTMLElement {
  const pane = sidebar().querySelector<HTMLElement>('[data-collab-view="live"]');
  if (pane === null) throw new Error("正在说的那一条不在");
  return pane;
}

const liveText = () => livePane().textContent ?? "";

/** 对话那一片自己的滚动区（`CollabPane` 的 `data-collab-scroll="live"`）：换页搬节点时要原样带回来的就是它的位置。 */
function liveScroll(): HTMLElement {
  const found = document.querySelector<HTMLElement>('[data-collab-scroll="live"]');
  if (found === null) throw new Error("对话那个滚动区不在");
  return found;
}

function composer(): HTMLTextAreaElement {
  return screen.getByLabelText("对这一章说点什么") as HTMLTextAreaElement;
}

function railRounds(): string[] {
  return [...sidebar().querySelectorAll<HTMLElement>('[role="option"]')].map(
    (one) => `${one.getAttribute("aria-label")}${one.querySelector("[data-pending-dot]") ? " [待处理]" : ""}`,
  );
}

function goToChapter(shortTitle: string) {
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

async function goToSurface(label: "创作" | "故事计划" | "世界观") {
  await act(async () => {
    fireEvent.click(railButton(railLabel(label)));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function release(step: () => void) {
  await act(async () => {
    step();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * 造出探针里那一刻：第 2 句已经提了一条、说了「先提一条，」，流压住；输入框里打了一句没发。
 */
async function heldRound(): Promise<{ backend: Backend; session: () => Session }> {
  const backend = stubBackend();
  const session = openWrite();
  goToChapter("青绫纸");
  enterLiveThread();
  await waitFor(() => expect(composer()).toBeInTheDocument());

  await ask(Q1);
  await waitFor(() => expect(liveText()).toContain(A1));

  await ask(Q2);
  await waitFor(() => expect(backend.held.controller).not.toBeNull());
  await release(() => {
    backend.start();
    backend.propose(1);
    backend.say(A2_HEAD, "a2a");
  });
  await waitFor(() => expect(liveText()).toContain(CARD1));
  await waitFor(() => expect(liveText()).toContain(A2_HEAD));
  fireEvent.change(composer(), { target: { value: UNSENT } });
  // 前提立住：这一轮确实还没说完。
  expect(liveText()).not.toContain(A2_TAIL);
  expect(backend.held.cancelled).toBe(false);
  return { backend, session };
}

describe("回答到一半换页，这一轮不断（L0 探针那五问）", () => {
  it("1. 换到故事计划页再换回创作页，再放行：请求没有中止，这一轮说完并存下", async () => {
    const { backend, session } = await heldRound();

    await goToSurface("故事计划");
    expect(session().surface).toBe("plan");
    await goToSurface("创作");
    expect(session().surface).toBe("write");

    expect(backend.held.signal?.aborted).toBe(false);
    expect(backend.held.cancelled).toBe(false);

    await release(() => {
      backend.propose(2);
      backend.finish();
    });
    await waitFor(() => expect(liveText()).toContain(A2_TAIL));
    expect(liveText()).toContain(Q2);
    expect(liveText()).toContain(A2_HEAD);
    await waitFor(() => expect(liveText()).not.toContain("正在读作品"));
    expect(livePane().querySelectorAll("[data-round-index]")).toHaveLength(2);
    // 服务端那一侧：这一轮存下了。
    expect(Object.values(backend.saved)[0]).toHaveLength(2);
  });

  it("2. 换页再换回之后放行：后面的事件照收，不用再换一次页，第二张卡和后半句就上屏", async () => {
    const { backend } = await heldRound();

    await goToSurface("故事计划");
    await goToSurface("创作");

    await release(() => backend.propose(2));
    await waitFor(() => expect(liveText()).toContain(CARD2));
    await release(() => backend.finish());
    await waitFor(() => expect(liveText()).toContain(A2_TAIL));
  });

  it("3. 换页期间到的第二条提议：进库、有卡，导航条两轮都在；每一条待处理的都有卡（没有孤儿）", async () => {
    const { backend } = await heldRound();

    await goToSurface("故事计划");
    await release(() => {
      backend.propose(2);
      backend.finish();
    });
    await goToSurface("创作");

    expect(backend.items.map((one) => one.id)).toEqual(["i-1", "i-2"]);
    await waitFor(() => expect(liveText()).toContain(CARD2));
    await waitFor(
      () =>
        expect(railRounds()).toEqual([`第 1 轮：${Q1}`, `第 2 轮：${Q2} [待处理]`]),
    );
    // 孤儿：库里算「待处理」、屏幕上却没有卡的那一条。探针里换页前进库的那条就是。
    for (const pending of backend.items.filter((one) => one.status === "pending")) {
      expect(liveText()).toContain(String(pending.payload.text).replace("浆色也对不上，", ""));
    }
  });

  it("4. 输入框里没发出去的字：换到别页还在，换回来还在", async () => {
    await heldRound();

    await goToSurface("故事计划");
    expect(composer()).toHaveValue(UNSENT);
    await goToSurface("世界观");
    expect(composer()).toHaveValue(UNSENT);
    await goToSurface("创作");
    expect(composer()).toHaveValue(UNSENT);
  });

  it("5. 停在故事计划页等它说完：那一页侧栏里看得到这一轮接着长，回到创作页是完整的一轮", async () => {
    const { backend, session } = await heldRound();

    /*
      作者先把 live 退出来，自己停在计划页等。~~不退也停得住~~：那是最短停留在帮忙——第二条流过来时第一条亮了不到 5 秒，live 不跳；
      作者 2026-10-11 撤了最短停留（「只要下一条出来了就可以切换」），第二条一到 live 就把人带回它那一处（创作页）。这一条问的是协作这一格
      换页不断，不是 live 跟不跟，所以先退出 live。
    */
    act(() => session().liveExit());
    await goToSurface("故事计划");
    await release(() => backend.propose(2));
    await waitFor(() => expect(liveText()).toContain(CARD2));
    expect(session().surface).toBe("plan");
    expect(livePane()).toBeVisible();

    await release(() => backend.finish());
    await waitFor(() => expect(liveText()).toContain(A2_TAIL));
    expect(session().surface).toBe("plan");

    await goToSurface("创作");
    expect(liveText()).toContain(CARD1);
    expect(liveText()).toContain(CARD2);
    expect(liveText()).toContain(A2_TAIL);
    expect(livePane().querySelectorAll("[data-round-index]")).toHaveLength(2);
    expect(backend.held.signal?.aborted).toBe(false);
  });

  it("换页照旧重读一遍目录：别处多出来的对话，换一次页就出现在目录里", async () => {
    const backend = stubBackend();
    openWrite();
    goToChapter("青绫纸");
    // 开页停在目录上，目录读过一次、一条对话都没有。
    await waitFor(() => expect(backend.reads.threadList).toBeGreaterThan(0));
    await waitFor(() => expect(sidebar().textContent).toContain("这本书还没有过协作记录"));
    const readsBefore = backend.reads.threadList;

    // 别处（另一个标签页、后台）多出来一条对话。
    backend.saved["chapter:c3~elsewhere"] = [{ id: "r-x", userMessage: Q1, assistantText: A1, toolCalls: [] }];

    await goToSurface("世界观");
    await goToSurface("创作");
    await waitFor(() => expect(backend.reads.threadList).toBeGreaterThan(readsBefore));
    await waitFor(() =>
      expect(within(sidebar()).getByRole("button", { name: new RegExp(Q1) })).toBeInTheDocument(),
    );
  });

  it("协作格滚到一半，换页回来还在原处（搬节点的第一个代价：`restoreScroll`）", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    enterLiveThread();
    await waitFor(() => expect(composer()).toBeInTheDocument());

    const area = liveScroll();
    const realRemoveChild = Node.prototype.removeChild;
    try {
      /*
        真浏览器：一个节点从 DOM 上摘下来，它里面每个滚动区的位置就被清成 0（`CollabDock` 头上「搬节点的两个代价」
        第一条，常驻协作格换页时正是这样搬的）。**jsdom 不会**——实测摘下来再挂回去 `scrollTop` 还是原来那个数，
        于是把 `restoreScroll(paneHost, scroll.current)` 整句删掉，六份测试照样全绿（CONTROL 2026-09-18 实测）。
        所以那一刀在这里由桩补上：补的是浏览器的行为，不是断言。
      */
      Node.prototype.removeChild = function <T extends Node>(this: Node, child: T): T {
        const gone = realRemoveChild.call(this, child) as T;
        if (child instanceof HTMLElement) {
          child.querySelectorAll<HTMLElement>("[data-collab-scroll]").forEach((one) => {
            one.scrollTop = 0;
          });
        }
        return gone;
      };

      area.scrollTop = 137;
      // 作者真滚出来的那一下会带一个 `scroll` 事件（协作格自己也记一份位置，见 `CollabPane` 的 `liveTop`）。
      fireEvent.scroll(area);

      await goToSurface("故事计划");
      await goToSurface("创作");

      // 还是同一个节点（常驻），位置也还在原处。
      expect(liveScroll()).toBe(area);
      expect(area.scrollTop).toBe(137);
    } finally {
      Node.prototype.removeChild = realRemoveChild;
    }
  });

  it("换来换去，协作格始终是同一个：只挂载过一次、一次都没卸，输入框是同一个节点", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    enterLiveThread();
    await waitFor(() => expect(composer()).toBeInTheDocument());
    const box = composer();
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });

    for (const page of ["故事计划", "世界观", "创作", "世界观", "故事计划", "创作"] as const) {
      await goToSurface(page);
      expect(composer()).toBe(box);
    }
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });
});

/*
  ~~「给底栏留的那段空，留在哪一层」：世界观页留白在两列自己身上、不在包着它们的那个滚动容器上（作者 2026-09-19「被底栏狠狠切走了一大块」）~~——
  作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进协作栏最底下、不再浮在中间那一栏上，那段留白（`--collab-dock-space`）整个拿掉了，挂在哪一层的问题跟着没了。
  现在钉的是反过来那一句：三页每一格都**不再**为它垫（下面「三页里没有一处为输入框垫的底边」）。
*/

/** 顶栏第二排那几格（故事计划四格、世界观两格）。 */
async function goToPane(label: string) {
  await act(async () => {
    fireEvent.click(
      railButton(railLabel(label)),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const PAGES: { surface: "创作" | "故事计划" | "世界观"; panes: string[] }[] = [
  { surface: "创作", panes: [] },
  { surface: "故事计划", panes: ["故事线", "大纲", "时间轴", "时序图"] },
  { surface: "世界观", panes: ["设定卡", "参考资料"] },
];

async function eachPane(visit: (where: string) => void | Promise<void>) {
  for (const page of PAGES) {
    await goToSurface(page.surface);
    if (page.panes.length === 0) {
      await visit(page.surface);
      continue;
    }
    for (const pane of page.panes) {
      await goToPane(pane);
      await visit(`${page.surface}·${pane}`);
    }
  }
}

const collapseButton = () => screen.queryByRole("button", { name: "收起协作栏" });
const fab = () => screen.queryByRole("button", { name: "展开协作栏" });

function bar(): HTMLElement {
  const found = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (found === null) throw new Error("底栏不在");
  return found;
}

function workbench(): HTMLElement {
  const found = document.querySelector<HTMLElement>("[data-workbench]");
  if (found === null) throw new Error("三页那一层不在");
  return found;
}

async function openWithBar(): Promise<() => Session> {
  stubBackend();
  const session = openWrite();
  goToChapter("青绫纸");
  await waitFor(() => expect(collapseButton()).not.toBeNull());
  return session;
}

describe("三页的输入框：在协作栏最底下、排在对话下面（作者 11-14（单子 order-collab-layout-abcf · A））", () => {
  /**
   * **输入框到底画在哪**——按 DOM 父链问，三页各问一次（2026-09-21 补的那一条，理由照旧：portal 不改 React 的父子关系，只有 DOM 分得清）。
   * ~~走到三页外面那一条浮着的底栏、不在侧栏那一格里~~——作者 11-14 · A 起反过来：**在**协作格那个常驻节点里、排在对话后面。
   *
   * 不等「收起协作栏」那颗按钮，只等输入框自己出现（理由见旧版：挂点丢了时红成断言、不红成超时）。
   */
  it("三页各一个：输入框在协作格那个常驻节点最底下（侧栏里、对话后面），三页是同一个挂点", async () => {
    stubBackend();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());

    const hosts = new Set<HTMLElement>();
    for (const surface of ["创作", "故事计划", "世界观"] as const) {
      await goToSurface(surface);
      const box = composer();
      const host = box.closest<HTMLElement>('[data-collab-host="composer"]');
      expect(host, `${surface}：输入框不在那个常驻挂点里`).not.toBeNull();
      const dock = host?.closest<HTMLElement>("[data-collab-dock]");
      expect(dock, `${surface}：挂点不在协作栏最底下那一截里`).not.toBeNull();
      // 在协作格那个常驻节点里，而且是它最后一样东西：对话那一片在它上面。
      const pane = box.closest<HTMLElement>('[data-collab-host="pane"]');
      expect(pane, `${surface}：输入框不在协作格里`).not.toBeNull();
      expect(pane?.lastElementChild, `${surface}：那一截不是协作格最底下那一样`).toBe(dock);
      expect(sidebar(), `${surface}：输入框不在侧栏里`).toContainElement(box);
      const talk = sidebar().querySelector('[data-collab-view="live"]');
      if (talk === null) throw new Error("对话那一片不在");
      expect(talk.compareDocumentPosition(dock as HTMLElement) & 4, `${surface}：输入框排在对话前面`).toBeTruthy();
      hosts.add(host as HTMLElement);
    }
    // 常驻的意思：三页是**同一个**节点，不是各页一个长得一样的。
    expect(hosts.size, "三页的挂点不是同一个节点").toBe(1);
  });

  it("每一页每一格都是同一截：在协作栏里、不浮（不绝对定位）；三页里没有一处为输入框垫的底边", async () => {
    await openWithBar();
    const theBar = bar();

    const seen: string[] = [];
    await eachPane((where) => {
      expect(bar(), `${where}：那一截换了一个`).toBe(theBar);
      expect(theBar).toContainElement(composer());
      expect(composer(), `${where}：输入框看不见`).toBeVisible();
      expect(sidebar(), `${where}：输入框不在侧栏里`).toContainElement(composer());
      // 不浮：不绝对定位、不带层级（~~`absolute bottom-0 LAYER.dock`，浮在三页外面那一层~~）。
      expect(theBar.className).not.toMatch(/\b(absolute|fixed)\b/);
      expect(theBar.style.left).toBe("");
      expect(theBar.style.right).toBe("");
      /*
        三页里没有一处为输入框垫的底边：没有行内的底边留白（09-18 作者圈出来的那一条底色，就是外框上一个 `paddingBottom`），
        也没有哪一格的类名还带着那个变量（~~`--collab-dock-space`~~）或正文为它空的那一段（~~`pb-52`~~）。
      */
      const padded = [...workbench().querySelectorAll<HTMLElement>("*")].filter(
        (node) => node.style.paddingBottom !== "" || node.style.marginBottom !== "",
      );
      expect(padded, `${where}：三页里有行内的底边留白`).toEqual([]);
      const reserved = [...workbench().querySelectorAll<HTMLElement>("*")].filter((node) =>
        /collab-dock-space|collab-pane-dock-space|\bpb-52\b/.test(node.getAttribute("class") ?? ""),
      );
      expect(reserved.map((node) => node.tagName), `${where}：还有为浮着的输入框垫的底边`).toEqual([]);
      seen.push(where);
    });
    expect(seen).toEqual([
      "创作",
      "故事计划·故事线",
      "故事计划·大纲",
      "故事计划·时间轴",
      "故事计划·时序图",
      "世界观·设定卡",
      "世界观·参考资料",
    ]);
  });

  it("引用条只在创作页点得回正文：故事计划页、世界观页也带着引用条，是一行字", async () => {
    const session = await openWithBar();
    act(() => {
      session().setSelection({ from: 24, to: 38, text: "外面仿得再像，浆色也对不上。", paragraphIndex: 0 });
    });

    const quote = () => screen.getByRole("group", { name: "引用" });
    await waitFor(() => expect(quote()).toBeInTheDocument());
    expect(within(quote()).queryByTitle("滚到正文里这一处")).not.toBeNull();

    for (const page of ["故事计划", "世界观"] as const) {
      await goToSurface(page);
      expect(bar()).toContainElement(quote());
      expect(within(quote()).queryByTitle("滚到正文里这一处"), `${page}：引用条还是按钮`).toBeNull();
      expect(quote().querySelector("[data-quote-text]")).not.toBeNull();
    }
    // 回到创作页正文重挂、选区跟着清掉（原有行为，`VariantAWrite.test`「跨过换页还在『正在参考』里」最后那一句），引用条也就没了，
    // 这里不再往回问。创作页上是按钮那一半在上面开头已经问过。
  });

  /*
    上下文标签那一排第一枚、框里那句提示跟着页面走（作者 11-14 · B）：创作页第一枚是「本章」、提示「对这一章说点什么…」；故事计划「故事线」
    选中节点「节点 X」/「对这个节点说点什么…」，别的格「对故事计划说点什么…」；世界观「设定卡」打开的卡「设定卡 X」/「对『X』这张卡说点什么…」，
    参考资料那一格「对设定说点什么…」。**可访问名一直是「对这一章说点什么」**（CONTROL 定，很多判据在用）。
  */
  it("标签那一排第一枚、框里的提示跟着页面走；可访问名不变", async () => {
    const session = await openWithBar();
    const focusChip = () => document.querySelector<HTMLElement>('[data-context-chip="focus"]');
    const firstChip = () => document.querySelector<HTMLElement>("[data-context-chips] [data-context-chip]");
    const node = work.nodes.find((one) => one.title.trim() !== "")!;
    const card = work.concepts[0];

    const seen: [string, string, string | null][] = [];
    await eachPane((where) => {
      if (where === "故事计划·故事线") act(() => session().setNodeId(node.id));
      if (where === "世界观·设定卡") {
        act(() => {
          session().setSettingView("concept");
          session().setConceptId(card.id);
        });
      }
      expect(composer(), `${where}：可访问名变了`).toHaveAccessibleName("对这一章说点什么");
      seen.push([where, composer().placeholder, focusChip()?.textContent ?? null]);
      if (where === "创作") expect(firstChip()?.dataset.contextChip).toBe("selection");
      else if (focusChip() !== null) expect(firstChip()).toBe(focusChip());
    });
    /*
      提示后面都接一句 @ 的用法（作者 11-14 批 · F，`MENTION_HINT`）。停在协作主页上（开页没有记过开着哪条）：各页那一句后面先接「，发出去会开一个新对话」（作者 11-15，
      单子 order-tabs 5.1「主页输入框提示语照原型「对这一章说点什么，发出去会开一个新对话…」」）。
    */
    const home = "，发出去会开一个新对话";
    expect(seen).toEqual([
      ["创作", `对这一章说点什么${home}，输入 @ 引用设定或章节…`, null],
      ["故事计划·故事线", `对这个节点说点什么${home}，输入 @ 引用设定或章节…`, `节点${node.title}`],
      ["故事计划·大纲", `对故事计划说点什么${home}，输入 @ 引用设定或章节…`, null],
      ["故事计划·时间轴", `对故事计划说点什么${home}，输入 @ 引用设定或章节…`, null],
      ["故事计划·时序图", `对故事计划说点什么${home}，输入 @ 引用设定或章节…`, null],
      ["世界观·设定卡", `对『${card.title}』这张卡说点什么${home}，输入 @ 引用设定或章节…`, `设定卡${card.title}`],
      ["世界观·参考资料", `对设定说点什么${home}，输入 @ 引用设定或章节…`, null],
    ]);
  });
});

describe("收起成浮动按钮、点了在底部原位恢复", () => {
  it("那颗 × 浮在对话框边缘左上角，不在输入框那一行里", async () => {
    /*
      作者 2026-09-19：「左上角的最小化按钮可以改成 x，并且有小圆圈气泡，浮动在对话框边缘
      左上角，而且只有 hover 在对话框的时候才出现」。行为一个字没变（收起），改的是长相和
      位置，所以行为那几条（下面几个 it）原样留着，这一条只管摆位。

      jsdom 量不出「左上角」，能量的是**它怎么被摆上去的**：绝对定位、往左上偏出去、在白
      胶囊那一层里（`relative` 的那一层），而且**不在**发送按钮所在的那一排。
    */
    await openWithBar();
    const button = collapseButton()!;
    const box = composer();

    expect(button.className).toContain("absolute");
    expect(button.className).toContain("-left-2");
    expect(button.className).toContain("-top-2");
    expect(button.className).toContain("rounded-full");
    // 锚在白胶囊上：那一层得是 `relative`，不然它会飞到更外面某一层的角上。
    expect(button.parentElement?.className).toContain("relative");
    expect(button.parentElement).toBe(box.parentElement);
    // 底下那一排（发送在里面）不该有它。
    expect(screen.getByRole("button", { name: "发送" }).parentElement).not.toContainElement(button);
    // 记号是 ×，不是上一版那个「−」。
    expect(button.textContent).toContain("×");
  });

  it("平时不显示，hover 到对话框上才出现", async () => {
    /*
      变异点：把 `opacity-0` 或 `group-hover:opacity-100` 去掉——这一条红。

      **这一条管的是类，不是像素**：jsdom 不套 CSS，`:hover` 在这里根本不会发生。它守的是
      「藏起来的那套写法还在、而且 hover 那一支挂在对的地方」——`group-hover` 只有在祖先带
      `group` 时才会生效，所以那一句也一起断。真正「hover 之后看得见」是靠真浏览器截图确认
      的（写在提交说明里）。
    */
    await openWithBar();
    const button = collapseButton()!;
    expect(button.className).toContain("opacity-0");
    expect(button.className).toContain("group-hover:opacity-100");
    expect(button.parentElement?.className).toContain("group");
  });

  it("键盘够得着：它一直在 DOM 里，且自己拿到焦点时会现身", async () => {
    /*
      变异点：改成「hover 时才渲染」（`{hovered && <button/>}`）——这一条红。

      这是这一族里**唯一在 jsdom 里站得住的真判据**：只挂 hover 的写法有两种，一种是
      `opacity-0`（元素一直在，Tab 停得上去），一种是条件渲染（元素根本不存在，用键盘的人
      永远够不到它）。后者在这里会当场红——按名字找不到那颗按钮。

      另外断一句焦点可见：`focus:opacity-100`（它自己被 Tab 到）和 `group-focus-within`
      （胶囊里任何东西拿到焦点）。少了前一条，用键盘的人 Tab 到它时屏幕上仍是空的。
    */
    await openWithBar();
    const button = collapseButton()!;

    // 没有 hover 这回事，它也在——而且是一颗真按钮，Tab 停得上去。
    expect(button).toBeInTheDocument();
    expect(button.tagName).toBe("BUTTON");
    expect(button).not.toHaveAttribute("aria-hidden");
    expect(button).not.toHaveAttribute("tabindex", "-1");

    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.className).toContain("focus:opacity-100");
    expect(button.className).toContain("group-focus-within:opacity-100");
  });

  it("收起之后每一页每一格都是那颗浮动按钮：不在侧栏里、不在任何一页里，输入框藏着", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);

    await eachPane((where) => {
      const button = fab();
      expect(button, `${where}：没有浮动按钮`).not.toBeNull();
      expect(sidebar()).not.toContainElement(button);
      expect(button!.closest("[data-workbench]")).toBeNull();
      expect(composer(), `${where}：收起了输入框还看得见`).not.toBeVisible();
    });

    fireEvent.click(fab()!, { detail: 1 });
    expect(composer()).toBeVisible();
    expect(fab()).toBeNull();
  });

  it("收起再恢复：框里的字还在，协作格没有重挂", async () => {
    await openWithBar();
    const box = composer();
    fireEvent.change(box, { target: { value: UNSENT } });

    fireEvent.click(collapseButton()!);
    expect(composer()).not.toBeVisible();
    fireEvent.click(fab()!, { detail: 1 });

    expect(composer()).toBeVisible();
    expect(composer()).toHaveValue(UNSENT);
    expect(composer()).toBe(box);
    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("收起状态跟着换页走：创作页收起，到故事计划页、世界观页还收着；世界观页恢复，回到创作页是展开的", async () => {
    await openWithBar();

    fireEvent.click(collapseButton()!);
    await goToSurface("故事计划");
    expect(fab()).not.toBeNull();
    expect(composer()).not.toBeVisible();
    await goToSurface("世界观");
    expect(fab()).not.toBeNull();

    fireEvent.click(fab()!, { detail: 1 });
    await goToSurface("创作");
    expect(fab()).toBeNull();
    expect(composer()).toBeVisible();
  });

  it("刷新回到展开：收起之后重新打开页面，底栏是展开的", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);
    expect(fab()).not.toBeNull();

    // 刷新 = 整个应用重新挂一遍（新的 `SessionProvider`）。
    cleanup();
    openWrite();
    goToChapter("青绫纸");
    await waitFor(() => expect(composer()).toBeInTheDocument());
    expect(composer()).toBeVisible();
    expect(fab()).toBeNull();
    expect(collapseButton()).not.toBeNull();
  });

  /*
    ~~「收着的时候按工具条上的『AI 辅助 ✦』：底栏展开，光标落进输入框」~~——**2026-09-19
    作者把那颗按钮删了**（「工具栏上AI辅助按钮删除」）。它是 `useFocusComposer` 唯一的
    调用方，那条通道一并清掉了，所以这一条连同它守的行为一起没了，不是挪走了。

    收着的时候怎么回来：点那颗浮动按钮（下面「浮动按钮」那一族守着）。
  */
});

/**
 * 浮动按钮的拖动（作者 09-18：「这个 FAB button 可以四处拖动，点击后在原位置还原之前的底边协作栏」）。
 *
 * 顺序照浏览器真实发生的那一串：按下 → 移动 → 松手 → **浏览器补发一次 `click`**（指针触发的 `detail` ≥ 1）。jsdom 不补发，
 * 所以每一次「松手」后面都手动跟一个 `click`：少了它，「拖完也当点」的错法在这里照样绿。键盘触发的 `click` 的 `detail` 是 0。
 */
describe("浮动按钮：拖到哪都行，拖不算点，点了底栏回底部原位", () => {
  function place(button: HTMLElement) {
    return { left: button.style.left, top: button.style.top };
  }

  function dragBy(button: HTMLElement, dx: number, dy: number) {
    fireEvent.pointerDown(button, { pointerId: 7, button: 0, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx / 2, clientY: 400 + dy / 2 });
    fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
    fireEvent.pointerUp(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
    fireEvent.click(button, { detail: 1 });
  }

  /** 拖完**不**补那一次指针 `click`：见下面「拖完那一下指针 click 没送到」那一条。 */
  function dragOnly(button: HTMLElement, dx: number, dy: number) {
    fireEvent.pointerDown(button, { pointerId: 7, button: 0, clientX: 500, clientY: 400 });
    fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx / 2, clientY: 400 + dy / 2 });
    fireEvent.pointerMove(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
    fireEvent.pointerUp(button, { pointerId: 7, clientX: 500 + dx, clientY: 400 + dy });
  }

  function tap(button: HTMLElement, wobble = 0) {
    fireEvent.pointerDown(button, { pointerId: 8, button: 0, clientX: 500, clientY: 400 });
    if (wobble !== 0) fireEvent.pointerMove(button, { pointerId: 8, clientX: 500 + wobble, clientY: 400 });
    fireEvent.pointerUp(button, { pointerId: 8, clientX: 500 + wobble, clientY: 400 });
    fireEvent.click(button, { detail: 1 });
  }

  it("图标是铅笔加星星那一个，不是随便哪个字形", async () => {
    /*
      作者 09-18 点名要的（prd 验收第 9 条）：「icon 为铅笔周围有一些小星星，pencil
      sparkling representing artificial intelligence writing」。

      **判据只能钉到「用的是哪一个字形」**：把 `aiWrite` 换成别的字形必红。「那幅画看
      起来像不像一支笔」没有自动判据——形状本身由 `ui.test.tsx` 那一族和这里的笔画数
      兜着：一根笔杆 + 一道笔尖横线（描边），加三颗星（实心）。
    */
    const session = await openWithBar();
    fireEvent.click(collapseButton()!);
    await waitFor(() => expect(fab()).not.toBeNull());
    void session;

    const drawn = fab()!.querySelector("svg");
    const wanted = render(<Glyph name="aiWrite" />).container.querySelector("svg");
    expect(drawn).not.toBeNull();
    expect(drawn!.innerHTML).toBe(wanted!.innerHTML);
    // 三颗星：少一颗、或者换成一幅没有星的画，上面那一句就不成立了——这一句是说给
    // 读代码的人听的，说明「同一个字形」到底同的是什么。
    expect(drawn!.querySelectorAll("g[fill] path")).toHaveLength(3);
  });

  it("刚收起、还没拖过：在协作栏右下角（没换位置时就是窗口右下角；换过位置协作栏在中间，就在它的右下角）", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);
    // ~~主内容区右下角：窗口宽 − 侧栏 316~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框原来在的那一角。离右边、离底各 24；按钮 44 见方。
    expect(place(fab()!)).toEqual({
      left: `${window.innerWidth - 24 - 44}px`,
      top: `${window.innerHeight - 24 - 44}px`,
    });

    // 换过位置：协作栏在中间，右边是那一页的主体（宽 = 换过时那一格的宽，`effectiveRightWidth`）。
    act(() => setAppearance({ panesSwapped: true }));
    const right = effectiveRightWidth(getAppearance(), window.innerWidth);
    expect(place(fab()!)).toEqual({
      left: `${window.innerWidth - right - 24 - 44}px`,
      top: `${window.innerHeight - 24 - 44}px`,
    });
  });

  it("拖动：按钮跟着走，底栏不恢复（松手时补发的那一下点击不算）", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);
    const before = place(fab()!);

    dragBy(fab()!, -120, -90);

    expect(fab(), "拖了一下，底栏就恢复了").not.toBeNull();
    expect(composer()).not.toBeVisible();
    expect(place(fab()!)).toEqual({
      left: `${parseFloat(before.left) - 120}px`,
      top: `${parseFloat(before.top) - 90}px`,
    });
  });

  it("挪动不到几个像素算点：底栏恢复", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);

    tap(fab()!, 2);

    expect(fab()).toBeNull();
    expect(composer()).toBeVisible();
  });

  /*
    ~~「侧栏拖宽之后，底栏跟着走」：底栏那一条的 `left` / `right` 和两栏宽度是同一组数（CONTROL 2026-09-20 点名）~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框在
    协作栏里，侧栏多宽它就多宽，没有自己的一组数要对齐了（上面「每一页每一格都是同一截」钉着它不带行内的左右）。
  */

  it("拖开之后点一下：输入框回到协作栏最底下原来的位置，不跟着按钮走；拖过的位置再收起时还在那里", async () => {
    await openWithBar();
    const theBar = bar();
    fireEvent.click(collapseButton()!);
    dragBy(fab()!, -300, -400);
    const dragged = place(fab()!);

    tap(fab()!);

    expect(composer()).toBeVisible();
    expect(bar()).toBe(theBar);
    expect(theBar).toContainElement(composer());
    // 还在协作栏里、还是协作格最底下那一样（作者 11-14（单子 order-collab-layout-abcf · A））；~~贴底 + 横铺正文那一列，`left` 等于左栏宽~~。
    expect(sidebar()).toContainElement(theBar);
    expect(theBar.closest('[data-collab-host="pane"]')?.lastElementChild).toBe(theBar);
    expect(theBar.style.left).toBe("");
    expect(theBar.style.top).toBe("");
    expect(theBar.style.transform).toBe("");

    fireEvent.click(collapseButton()!);
    expect(place(fab()!)).toEqual(dragged);
  });

  it("拖不出窗口：往哪边拖都夹在窗口里，窗口缩小了也夹回来", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);

    dragBy(fab()!, 99999, 99999);
    expect(place(fab()!)).toEqual({
      left: `${window.innerWidth - 44}px`,
      top: `${window.innerHeight - 44}px`,
    });

    dragBy(fab()!, -99999, -99999);
    expect(place(fab()!)).toEqual({ left: "0px", top: "0px" });

    dragBy(fab()!, 99999, 99999);
    const width = window.innerWidth;
    const height = window.innerHeight;
    try {
      act(() => {
        window.innerWidth = 600;
        window.innerHeight = 500;
        window.dispatchEvent(new Event("resize"));
      });
      expect(place(fab()!)).toEqual({ left: `${600 - 44}px`, top: `${500 - 44}px` });
    } finally {
      act(() => {
        window.innerWidth = width;
        window.innerHeight = height;
        window.dispatchEvent(new Event("resize"));
      });
    }
  });

  it("键盘：是一颗真按钮、Tab 到得了、有名字；键盘触发的点击恢复底栏，刚拖完也不被吞", async () => {
    await openWithBar();
    fireEvent.click(collapseButton()!);
    const button = fab()!;
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
    expect(button.tabIndex).toBe(0);

    dragBy(button, -50, -50);
    button.focus();
    expect(document.activeElement).toBe(button);
    // Enter / 空格在真浏览器里落成一次 `detail` 为 0 的 `click`。
    fireEvent.click(button, { detail: 0 });

    expect(composer()).toBeVisible();
  });

  it("拖完那一下指针 click 没送到：接着按键盘，底栏照样恢复（`detail !== 0` 那一支）", async () => {
    /*
      上面那一条走不到这条路：`dragBy` 末尾按真浏览器补了一次指针 `click`，那一下已经把「吞掉下一次点击」的旗子用掉了，
      后面键盘那一次走的是「旗子没举着」那条路——把 `if (event.detail !== 0) return;` 整句换成 `return;`（等于键盘那一下
      也吞），六份测试照样全绿（CONTROL 2026-09-18 实测）。

      这一条把那一次指针 `click` **拿掉**：松手之后旗子还举着（真浏览器里指针 `click` 不一定送得到按钮上——松手时指针被
      捕获在别处、或者拖出去之后浏览器不补发），这时作者伸手按键盘。键盘那一次 `detail` 是 0，不该被吞。
    */
    await openWithBar();
    fireEvent.click(collapseButton()!);
    const button = fab()!;

    dragOnly(button, -50, -50);
    expect(fab(), "拖动本身就把底栏恢复了").not.toBeNull();

    fireEvent.click(button, { detail: 0 });

    expect(composer()).toBeVisible();
    expect(fab()).toBeNull();
  });
});
