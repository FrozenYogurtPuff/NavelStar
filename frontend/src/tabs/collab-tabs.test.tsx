import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { defaultTabs, openPlace, threadPlace, labelThread, TABS_STORAGE_PREFIX, type TabsState } from "./tabModel";

/**
 * 第二期 2a / 2e 接起来以后（作者 11-15，单子 order-tabs 5.1 / 5.3；`design-2.md`「同一时间只有一条对话在跑」）：
 * - 协作主页点一条 → 这个标签变成那条对话（标签写第一轮问的），「‹ 列表」变回主页；那条在别处开着就挪过来、切过去，这个主页不动；
 * - 「＋ 新对话」、在主页上发一句 → 开在新标签里，主页不动；
 * - ~~两组当前都是协作：不活的那一组一句话 +「在这边看」~~ → 两边都是完整的对话页（每个协作标签一份协作格，作者 11-16 推翻 2a，单子 order-dual-run）；
 * - ~~正在回答时切到别的对话标签：说明页……回答完自动接上那一条~~ → 不同对话同时回答：A 正在回答时切到 B 发一句，B 马上答、A 照常答完（请求没被掐断），各在各的对话里；
 *   这一份正在回答时在它的目录里点别的一条，开在新标签里，正在回答的那一条照常答完；
 * - 有标签记录：照记录摆那条对话，不问后端上次开着哪条；
 * - 上下文跟着另一组走（5.3）：左组换章，「本章」跟着换；两组都是协作时跟最近看过的那个非协作标签。
 * 模型那几步在 `tabModel.test.ts`；真浏览器那几条在 e2e。
 */

type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null };
const NOW = new Date().toISOString();
const A = { threadId: "th-a", question: "这一章开头会不会太慢？", answer: "开头那两段可以并成一段。" };
const B = { threadId: "th-b", question: "北衙三年前是什么样子？", answer: "北衙那时还没设夜官。" };

/**
 * `saved`：那一条在后端多存下的几轮（真后端答完一轮就存进库；协作格看不见以后卸掉，点回去照库里读，`heldStreams` 的 `rounds`）。
 */
function stubBackend(chat?: (threadId: string, signal?: AbortSignal | null) => Response, saved?: (threadId: string) => unknown[]): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, headers, body });
      const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) {
        return json(
          [A, B].map((one) => ({
            threadId: one.threadId,
            focus: { kind: "chapter", id: "c1" },
            createdAt: NOW,
            updatedAt: NOW,
            roundCount: 1,
            firstMessage: one.question,
          })),
        );
      }
      const stored = [A, B].find((one) => url.includes(`/agent/threads/${one.threadId}`) && !url.includes("/length"));
      if (stored !== undefined) {
        return json({
          rounds: [
            {
              id: `r-${stored.threadId}`,
              userMessage: stored.question,
              contextText: "（清单）",
              assistantText: stored.answer,
              assistantTextUnavailable: false,
              segments: [{ kind: "text", text: stored.answer }],
              toolCalls: [],
            },
            ...(saved?.(stored.threadId) ?? []),
          ],
        });
      }
      if (url.includes("/agent/threads/")) return json({ rounds: [] });
      if (url.includes("/agent/chat")) {
        if (body === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = headers["x-agent-thread-id"];
        if (chat !== undefined) return chat(threadId, init?.signal);
        const events = [
          { type: "RUN_STARTED", threadId, runId: "r1" },
          { type: "RUN_FINISHED", threadId, runId: "r1" },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.endsWith("/change-items") || url.includes("/change-items?") || url.includes("/change-sets")) return json([]);
      return json({ revision: 1 });
    }),
  );
  return sent;
}

/** 一条不马上说完的流：先说半句，等测试喊 `finish` 再说完（同 `multi-thread.test.tsx`）。 */
function heldStream() {
  let finish = () => {};
  const make = (threadId: string) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        const push = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        push({ type: "RUN_STARTED", threadId, runId: "r1" });
        push({ type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" });
        push({ type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "前半句，" });
        finish = () => {
          push({ type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "后半句。" });
          push({ type: "TEXT_MESSAGE_END", messageId: "am1" });
          push({ type: "RUN_FINISHED", threadId, runId: "r1" });
          controller.close();
        };
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  return { make, finish: () => finish() };
}

/**
 * 每条对话各一条不马上说完的流（不同对话同时回答）：`make(threadId)` 先说半句，`finish(threadId)` 那一条才说完。`signals` 记着每一条那一次请求的 `AbortSignal`
 * ——问「切走以后那一条被掐断没有」；`cancelled`：说完之前读的那一头不读了（掐断了，后端那边就是停了）。说完的那一条记成存下的一轮（`rounds`，交给 `stubBackend` 的 `saved`）。
 */
function heldStreams() {
  const finishers = new Map<string, () => void>();
  const signals = new Map<string, AbortSignal>();
  const cancelled = new Set<string>();
  const done = new Set<string>();
  const make = (threadId: string, signal?: AbortSignal | null) => {
    if (signal !== undefined && signal !== null) signals.set(threadId, signal);
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled.add(threadId);
      },
      start(controller) {
        const encoder = new TextEncoder();
        const push = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        const messageId = `am-${threadId}`;
        push({ type: "RUN_STARTED", threadId, runId: `run-${threadId}` });
        push({ type: "TEXT_MESSAGE_START", messageId, role: "assistant" });
        push({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: `${threadId} 前半句，` });
        finishers.set(threadId, () => {
          push({ type: "TEXT_MESSAGE_CONTENT", messageId, delta: `${threadId} 后半句。` });
          push({ type: "TEXT_MESSAGE_END", messageId });
          push({ type: "RUN_FINISHED", threadId, runId: `run-${threadId}` });
          controller.close();
          done.add(threadId);
        });
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
  const rounds = (threadId: string) => {
    if (!done.has(threadId)) return [];
    const text = `${threadId} 前半句，${threadId} 后半句。`;
    return [
      {
        id: `r2-${threadId}`,
        userMessage: "（这一轮）",
        contextText: "（清单）",
        assistantText: text,
        assistantTextUnavailable: false,
        segments: [{ kind: "text", text }],
        toolCalls: [],
      },
    ];
  };
  return { make, finish: (threadId: string) => finishers.get(threadId)?.(), signals, cancelled, rounds };
}

function open() {
  return render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
}

/** 先在这台电脑上存一份标签记录（同 `TabsProvider` 存的那一份）。 */
function seed(state: TabsState) {
  window.localStorage.setItem(`${TABS_STORAGE_PREFIX}${work.packageName}`, JSON.stringify({ tabs: state, sidebarCollapsed: false }));
}

const group = (side: "left" | "right") => document.querySelector<HTMLElement>(`[data-tab-group="${side}"]`)!;
const groupTabs = (side: "left" | "right") =>
  [...group(side).querySelectorAll('[role="tab"][data-tab-id]')].map((one) => one.getAttribute("aria-label"));
const selected = (side: "left" | "right") => group(side).querySelector('[role="tab"][aria-selected="true"]')?.getAttribute("aria-label");
const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const row = (pattern: RegExp) => within(sidebar()).getByRole("button", { name: pattern });
const live = () => sidebar().querySelector<HTMLElement>('[data-collab-scroll="live"]')!;
const railCollab = () => within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name: "协作" });
const composer = () => screen.getByLabelText("对这一章说点什么");

async function ask(text: string) {
  fireEvent.change(composer(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("协作标签（第二期 2a）", () => {
  it("主页点一条：这个标签变成那条对话，标签上写第一轮问的；「‹ 列表」变回主页", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(row(/这一章开头会不会太慢/));
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    await waitFor(() => expect(groupTabs("right")).toEqual([A.question]));
    fireEvent.click(within(sidebar()).getByRole("button", { name: "列表" }));
    await waitFor(() => expect(groupTabs("right")).toEqual(["协作"]));
    await waitFor(() => expect(row(/北衙三年前/)).toBeInTheDocument());
  });

  it("那条对话已经在别的标签开着：从另一个主页点它，弹小列表（作者 11-20 同一条对话能开两份，~~挪过来、不开第二份~~）——点那一行切过去、主页不动；「新建页面」这个主页就地变成那一条（两份）", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(row(/这一章开头会不会太慢/));
    await waitFor(() => expect(groupTabs("right")).toEqual([A.question]));
    // 图标栏「协作」：刚操作的那一组（右组）里没有主页了，新开一个。jsdom 的 `click` 不带 `pointerdown`：先补一下「刚在右组里点过」（真浏览器点那一行就是）。
    fireEvent.pointerDown(group("right"));
    fireEvent.click(railCollab());
    await waitFor(() => expect(groupTabs("right")).toEqual([A.question, "协作"]));
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(row(/这一章开头会不会太慢/));
    const menu = document.querySelector<HTMLElement>("[data-open-copies]")!;
    expect(menu).not.toBeNull();
    expect([...menu.querySelectorAll("[data-open-copy-tag]")].map((tag) => tag.textContent)).toEqual(["[右]"]);
    // 点那一行：切到开着的那一个，主页不动、不开第二份。
    fireEvent.click(within(menu).getByRole("button", { name: `切到右边的「${A.question}」` }));
    await waitFor(() => expect(selected("right")).toBe(A.question));
    expect(groupTabs("right")).toEqual([A.question, "协作"]);
    expect(screen.getAllByRole("tab", { name: A.question })).toHaveLength(1);
    // 回主页再点，选「新建页面」：这个主页就地变成那一条（标签写那一句），同一条对话两份。
    fireEvent.pointerDown(group("right"));
    fireEvent.click(screen.getByRole("tab", { name: "协作" }));
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(row(/这一章开头会不会太慢/));
    fireEvent.click(within(document.querySelector<HTMLElement>("[data-open-copies]")!).getByRole("button", { name: "新建页面" }));
    await waitFor(() => expect(groupTabs("right")).toEqual([A.question, A.question]));
    expect(selected("right")).toBe(A.question);
  });

  it("「＋ 新对话」：开一个新标签「新对话」、切过去，主页不动", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(within(sidebar()).getByRole("button", { name: "＋ 新对话" }));
    await waitFor(() => expect(groupTabs("right")).toEqual(["协作", "新对话"]));
    expect(selected("right")).toBe("新对话");
  });

  it("在主页上发一句：开一个新对话、开在新标签里（标签写这一句），主页不动", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    await ask("入司那一场再紧一点。");
    await waitFor(() => expect(groupTabs("right")).toEqual(["协作", "入司那一场再紧一点。"]));
    expect(selected("right")).toBe("入司那一场再紧一点。");
  });

  /*
    ~~两组当前都是协作：不活的那一组写「协作正在另一边显示」+「在这边看」~~、~~正在回答时切到别的对话标签：一页说明……~~、~~说明页上「切到正在回答的那一条」~~——
    作者 11-16 推翻（单子 order-dual-run：「同一时间只有一条对话在回答：不可以」）。每个协作标签一份协作格（`CollabDock`），下面三条守的是新那一套。
  */
  it("两组当前都是对话标签：两边都是完整的对话页——各一份协作格、各一个输入框，各画各的那一条", async () => {
    stubBackend();
    let state = defaultTabs("c1");
    // 左组：正文 + 对话 A（当前）；右组：对话 B（当前）。
    state = openPlace(state, threadPlace(A.threadId), "left");
    state = labelThread(state, A.threadId, A.question);
    state = openPlace(state, threadPlace(B.threadId), "right");
    state = labelThread(state, B.threadId, B.question);
    seed(state);
    open();
    await waitFor(() => expect(within(group("left")).getByText(A.answer)).toBeVisible());
    await waitFor(() => expect(within(group("right")).getByText(B.answer)).toBeVisible());
    expect(within(group("left")).queryByText(B.answer)).toBeNull();
    expect(within(group("right")).queryByText(A.answer)).toBeNull();
    for (const side of ["left", "right"] as const) {
      expect(group(side).querySelectorAll('[data-collab-host="pane"]')).toHaveLength(1);
      expect(group(side).querySelector<HTMLElement>("[data-collab-dock]")!.hidden).toBe(false);
      expect(within(group(side)).getByRole("textbox", { name: /说点什么/ })).toBeInTheDocument();
    }
    expect(document.querySelector("[data-collab-waiting]")).toBeNull();
    expect(screen.queryByText("协作正在另一边显示")).toBeNull();
  });

  it("A 正在回答时切到 B 发一句：B 马上开始答、A 照常答完（那一次请求没被掐断），各在各的对话里", async () => {
    const held = heldStreams();
    const sent = stubBackend((threadId, signal) => held.make(threadId, signal), held.rounds);
    // 右组两个对话标签：A 在前、当前；B 在后。
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace(A.threadId), "right");
    state = labelThread(state, A.threadId, A.question);
    state = openPlace(state, threadPlace(B.threadId), "right");
    state = labelThread(state, B.threadId, B.question);
    state = openPlace(state, threadPlace(A.threadId), "right");
    seed(state);
    open();
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    await ask("再快一点。");
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句/)).toBeInTheDocument());

    // 切到 B：B 那一条画出来，~~一页说明~~；输入框照常在。
    fireEvent.click(screen.getByRole("tab", { name: B.question }));
    await waitFor(() => expect(within(live()).getByText(B.answer)).toBeVisible());
    expect(document.querySelector("[data-collab-waiting]")).toBeNull();
    expect(document.querySelector<HTMLElement>("[data-collab-dock]")!.hidden).toBe(false);
    await ask("那三年前呢？");
    await waitFor(() => expect(within(live()).getByText(/th-b 前半句/)).toBeInTheDocument());
    // 两条都在答：发出去的两次各带各的 thread id，A 那一次没被掐断。
    const chats = sent.filter((one) => one.url.includes("/agent/chat") && one.body !== null);
    expect(chats.map((one) => one.headers["x-agent-thread-id"])).toEqual([A.threadId, B.threadId]);
    // 请求带着掐断用的那个信号（`transport.ts`），问它掐没掐才有意义。
    expect(held.signals.get(A.threadId)).toBeInstanceOf(AbortSignal);
    expect(held.signals.get(A.threadId)?.aborted).toBe(false);

    // A 在后面答完；B 也答完。
    await act(async () => {
      held.finish(A.threadId);
      held.finish(B.threadId);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(within(live()).getByText(/th-b 前半句，th-b 后半句。/)).toBeInTheDocument());
    expect(within(live()).queryByText(/th-a/)).toBeNull();
    // A 那一条一直读到说完（没在半路掐断——掐断了后端那边就是停了、不存）。
    expect(held.cancelled.has(A.threadId)).toBe(false);
    // 回到 A：答完的那一轮在（A 看不见、答完以后那一份卸了，点回去照库里读，同目录里点一行）。
    fireEvent.click(screen.getByRole("tab", { name: A.question }));
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句，th-a 后半句。/)).toBeInTheDocument());
    expect(within(live()).queryByText(/th-b/)).toBeNull();
  });

  it("这一份正在回答时在它的目录里点别的一条：开在新标签里，正在回答的那一条照常答完", async () => {
    const held = heldStreams();
    stubBackend((threadId, signal) => held.make(threadId, signal));
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace(A.threadId), "right");
    state = labelThread(state, A.threadId, A.question);
    seed(state);
    open();
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    await ask("再快一点。");
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句/)).toBeInTheDocument());
    // 「‹ 列表」：这个标签回主页（正在回答的那一份还挂着、接着答）。
    fireEvent.click(within(sidebar()).getByRole("button", { name: /列表/ }));
    fireEvent.click(await waitFor(() => row(/北衙三年前是什么样子/)));
    await waitFor(() => expect(groupTabs("right")).toContain(B.question));
    await waitFor(() => expect(within(live()).getByText(B.answer)).toBeVisible());
    expect(held.signals.get(A.threadId)?.aborted).toBe(false);
    await act(async () => {
      held.finish(A.threadId);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(held.cancelled.has(A.threadId)).toBe(false);
  });

  it("这一份正在回答时「‹ 列表」、再从目录点回它自己那一条（那一条已经在库里）：就地回去、还是正在答的那一轮，不另开标签", async () => {
    // 那一条早就存在库里（目录里有它自己那一行，不是补上的那一行——补上的那一行走「返回当前」那一口，问不到这一句）。
    const held = heldStreams();
    stubBackend((threadId, signal) => held.make(threadId, signal));
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace(A.threadId), "right");
    state = labelThread(state, A.threadId, A.question);
    seed(state);
    open();
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    await ask("再快一点。");
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句/)).toBeInTheDocument());
    fireEvent.click(within(sidebar()).getByRole("button", { name: /列表/ }));
    fireEvent.click(await waitFor(() => row(/这一章开头会不会太慢/)));
    // 还是同一个标签（就地回去），~~开一个新标签读库里那一份~~：屏幕上是正在答的那一轮（库里那一份还没有它）。
    // 右组照旧是开页那两个（缺省那个主页 + 这一条），~~多出一个标签~~。
    await waitFor(() => expect(groupTabs("right")).toEqual(["协作", A.question]));
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "停止回复" })).toBeInTheDocument();
    await act(async () => {
      held.finish(A.threadId);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(held.cancelled.has(A.threadId)).toBe(false);
  });

  it("关掉一个正在回答的对话标签：那一轮在后台接着答完（请求没断），主页那一行写「正在回答」，答完变回平常样子（作者 11-16 定（丙））", async () => {
    const held = heldStreams();
    stubBackend((threadId, signal) => held.make(threadId, signal), held.rounds);
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace(A.threadId), "right");
    state = labelThread(state, A.threadId, A.question);
    seed(state);
    open();
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    await ask("再快一点。");
    await waitFor(() => expect(within(live()).getByText(/th-a 前半句/)).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: `关闭「${A.question}」` }));
    // 右组落到旁边那个主页；那一行写「正在回答」，~~那一轮跟着停~~。
    await waitFor(() => expect(groupTabs("right")).toEqual(["协作"]));
    await waitFor(() => expect(row(/这一章开头会不会太慢/).querySelector("[data-thread-answering]")).not.toBeNull());
    expect(held.signals.get(A.threadId)?.aborted).toBe(false);
    await act(async () => {
      held.finish(A.threadId);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 读到说完（没在半路掐断——掐断了后端那边就是停了、不存）；那一行变回平常样子。
    expect(held.cancelled.has(A.threadId)).toBe(false);
    await waitFor(() => expect(row(/这一章开头会不会太慢/).querySelector("[data-thread-answering]")).toBeNull());
  });

  it("有标签记录：开页照记录摆那条对话，不问后端上次开着哪条", async () => {
    const sent = stubBackend();
    let state = defaultTabs("c1");
    state = openPlace(state, threadPlace(B.threadId), "right");
    state = labelThread(state, B.threadId, B.question);
    seed(state);
    open();
    await waitFor(() => expect(within(live()).getByText(B.answer)).toBeVisible());
    expect(sent.filter((one) => one.url.includes("/agent/open-thread") && one.method === "GET")).toHaveLength(0);
  });
});

describe("上下文跟着另一组走（第二期 2e，单子 5.3）", () => {
  const thisChapter = (name: string) => screen.getByRole("button", { name: `在上下文里查看 本章 ${name}` });
  const tree = () => screen.getAllByRole("complementary")[0];
  const clickChapter = (title: string) => fireEvent.click(within(tree()).getByText(title).closest("button")!);

  it("协作看得见：左组换章，输入框上面那一行的「本章」跟着换；两组都是协作时停在最近看过的那个非协作标签", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(thisChapter("入司")).toBeInTheDocument());
    clickChapter("青绫纸");
    await waitFor(() => expect(thisChapter("青绫纸")).toBeInTheDocument());
    // 左组也换成协作（图标栏「协作」开在刚操作的左组）：两组都是协作，「本章」停在刚才那一章。
    fireEvent.click(railCollab());
    await waitFor(() => expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "协作"]));
    // 两组各一份协作格（不同对话同时回答，单子 order-dual-run）：两边输入框上面那一行都停在刚才那一章。
    for (const side of ["left", "right"] as const) {
      expect(within(group(side)).getByRole("button", { name: "在上下文里查看 本章 青绫纸" })).toBeInTheDocument();
    }
  });
});

describe("提议那一条、上下文一行 + 弹窗（第二期 2c / 2d，单子 5.2）", () => {
  it("这条对话一条提议都没有：输入框上面那一条不出现", async () => {
    stubBackend();
    open();
    await waitFor(() => expect(row(/这一章开头会不会太慢/)).toBeInTheDocument());
    fireEvent.click(row(/这一章开头会不会太慢/));
    await waitFor(() => expect(within(live()).getByText(A.answer)).toBeVisible());
    expect(document.querySelector("[data-proposal-bar]")).toBeNull();
  });

  it("点「共 N 项」：弹窗里每一组都展开；点某一枚：同一个弹窗、只有那一组展开、别的收着；「此刻」在弹窗最上面", async () => {
    stubBackend();
    open();
    const total = await screen.findByRole("button", { name: /^上下文 · 共 \d+ 项$/ });
    fireEvent.click(total);
    const dialog = await screen.findByRole("dialog", { name: "上下文" });
    const folds = () => [...dialog.querySelectorAll<HTMLElement>("[data-context-fold]")];
    expect(folds().length).toBeGreaterThan(1);
    expect(folds().every((one) => one.getAttribute("aria-expanded") === "true")).toBe(true);
    expect(within(dialog).getByRole("button", { name: /^当前故事时间：/ })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭上下文" }));
    expect(screen.queryByRole("dialog", { name: "上下文" })).toBeNull();

    // 「选区邻近」那一枚另说（面板上不画那一段，点它全部展开，下面那一条）：取一枚面板上画的。
    const chip = document.querySelector<HTMLElement>("[data-context-line] button[data-context-chip]:not([data-context-chip='selection']):not([data-context-chip='passage'])")!;
    const title = chip.getAttribute("aria-label")!.replace(/^在上下文里查看「(.*)」$/, "$1");
    fireEvent.click(chip);
    const again = await screen.findByRole("dialog", { name: "上下文" });
    const expanded = [...again.querySelectorAll<HTMLElement>("[data-context-fold]")].filter((one) => one.getAttribute("aria-expanded") === "true");
    expect(expanded.map((one) => one.textContent)).toEqual([title]);
  });

  it("点「选区邻近」那一项：面板上不画那一段（作者 09-19），弹窗全部展开（不是一组都不开）", async () => {
    stubBackend();
    open();
    const passage = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-context-line] button[data-context-chip='passage']");
      if (found === null) throw new Error("没有「选区邻近」那一项");
      return found;
    });
    fireEvent.click(passage);
    const dialog = await screen.findByRole("dialog", { name: "上下文" });
    const folds = [...dialog.querySelectorAll<HTMLElement>("[data-context-fold]")];
    expect(folds.length).toBeGreaterThan(1);
    expect(folds.every((one) => one.getAttribute("aria-expanded") === "true")).toBe(true);
  });
});
