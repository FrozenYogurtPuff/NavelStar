import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ASK_WHILE_ANSWERING, CollabThread, type PendingAsk } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { cardQuote, directionsQuote } from "./quote";
import { isRoundRunning } from "./roundRunning";
import { organizerStatus } from "../settings/organizerStatus.fixture";

/**
 * 协作栏一轮还在回答时的规矩（EXP-BATCH3 单 13，单子 order-fe-collab-running）——`CollabThread` 这一格自己那几道，网络换成桩：
 *
 * - U1：`send` 在回答中自己也拒（兜底，不靠按钮）：拟好的那句话（`pendingAsk`）这时到了，一个请求都不发，落回输入框，报给等它的人「上一轮还没说完」；
 *   回答中那份小仓（`roundRunning.ts`）记着，这一轮收尾就划掉。按钮灰那一半在 e2e `collab-running.spec.ts`。
 * - U6：「重试」照原来那一次原样发：引用的是卡（继续抽卡那一路）带回 `derivedFromItemId` 和 `quote`、同一号报回去；照方向说的带回 `chosenDirectionId` 和 `quote`。
 */

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const THREAD = threadIdForFocus(FOCUS);

const MODEL_SETTINGS = {
  models: [{ qualified: "profile-1:gpt-4o-mini", profileId: "profile-1", providerName: "OpenAI 正式", model: "gpt-4o-mini" }],
  model: "profile-1:gpt-4o-mini",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [
    {
      id: "profile-1",
      name: "OpenAI 正式",
      baseUrl: "https://api.example.com/v1",
      apiKey: { configured: true, hint: "…cdef" },
      enabledModels: ["gpt-4o-mini"],
      availableModels: ["gpt-4o-mini"],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const frames = (events: Record<string, unknown>[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

/** 一整轮：说一句、收尾。 */
const answered = (threadId: string, n: number) =>
  new Response(
    frames([
      { type: "RUN_STARTED", threadId, runId: `r${n}` },
      { type: "TEXT_MESSAGE_START", messageId: `am${n}`, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: `am${n}`, delta: `第 ${n} 轮说完了。` },
      { type: "TEXT_MESSAGE_END", messageId: `am${n}` },
      { type: "RUN_FINISHED", threadId, runId: `r${n}` },
    ]),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );

/**
 * 同 `answered`，分两拍到（头一拍开了头、隔一下才说完）：真网络上流总要隔几拍，runtime 才报得出「在跑」——拟好的那句话那一轮的结局认的是「开跑过又停了」
 * （`askInFlight`），一拍就到底的话它看不见开跑。
 */
function paced(threadId: string, n: number): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(frames([{ type: "RUN_STARTED", threadId, runId: `r${n}` }])));
      setTimeout(() => {
        controller.enqueue(
          encoder.encode(
            frames([
              { type: "TEXT_MESSAGE_START", messageId: `am${n}`, role: "assistant" },
              { type: "TEXT_MESSAGE_CONTENT", messageId: `am${n}`, delta: `第 ${n} 轮说完了。` },
              { type: "TEXT_MESSAGE_END", messageId: `am${n}` },
              { type: "RUN_FINISHED", threadId, runId: `r${n}` },
            ]),
          ),
        );
        controller.close();
      }, 30);
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

/** 说了半句就停着（这一轮一直在回答），`release` 才说完。 */
function hanging(threadId: string): { response: Response; release: () => void } {
  const encoder = new TextEncoder();
  let finish: () => void = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          frames([
            { type: "RUN_STARTED", threadId, runId: "r-hang" },
            { type: "TEXT_MESSAGE_START", messageId: "am-hang", role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "am-hang", delta: "我先说半句，" },
          ]),
        ),
      );
      finish = () => {
        controller.enqueue(
          encoder.encode(
            frames([
              { type: "TEXT_MESSAGE_CONTENT", messageId: "am-hang", delta: "再说完。" },
              { type: "TEXT_MESSAGE_END", messageId: "am-hang" },
              { type: "RUN_FINISHED", threadId, runId: "r-hang" },
            ]),
          ),
        );
        controller.close();
      };
    },
  });
  return { response: new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }), release: () => finish() };
}

type Chat = { body: Record<string, unknown> };

/** `chat`：第 n 次真对话（不算探测那一次）回什么；`stored`：读这条对话回什么（缺省 404，一轮都没有）。交回每一次真对话的请求体。 */
function stub(chat: (threadId: string, n: number) => Response, stored: unknown = null): Chat[] {
  const chats: Chat[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.includes("/agent/threads/")) return stored === null ? json(404, { detail: "Not Found" }) : json(200, stored);
      if (url.includes("/agent/runs/")) return json(200, { runId: "x", settled: true, adopted: [] });
      if (url.includes("/agent/chat")) {
        if (init?.body === undefined || init.body === null) return json(400, { detail: "request body must be non-empty JSON" });
        chats.push({ body: JSON.parse(String(init.body)) as Record<string, unknown> });
        const threadId = (init.headers as Record<string, string>)["x-agent-thread-id"];
        return chat(threadId, chats.length);
      }
      return json(404, { detail: `没有预料到的请求：${url}` });
    }),
  );
  return chats;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * 那一轮 500 时 runtime 把 `runAgent` 的拒绝漏成一条 unhandled rejection（`CollabThread.test.tsx` 的 `absorbRunRejection` 那一段写了为什么，不归这一块）。
 * 只把那一条接住并数清楚，别的原样交还给 vitest。
 */
function absorbRunRejection(expected: string) {
  const original = process.listeners("unhandledRejection");
  const absorbed: unknown[] = [];
  const listener = (reason: unknown, promise: Promise<unknown>) => {
    if (reason instanceof Error && reason.message === expected) {
      absorbed.push(reason);
      return;
    }
    for (const forward of original) forward(reason, promise);
  };
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  return {
    absorbed,
    restore() {
      process.off("unhandledRejection", listener);
      for (const forward of original) process.on("unhandledRejection", forward);
    },
  };
}


type Props = Partial<Parameters<typeof CollabThread>[0]>;
function thread(props: Props = {}) {
  return (
    <CollabThread
      focus={FOCUS}
      threadId={THREAD}
      contextText=""
      includeRecap
      nowTimeId="t3"
      lookupChapterName={() => null}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => undefined}
      {...props}
    />
  );
}

async function say(text: string) {
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const forwarded = (chat: Chat) => (chat.body.forwardedProps ?? {}) as Record<string, unknown>;
const ask = (over: Partial<PendingAsk>): PendingAsk => ({
  id: 7,
  threadId: THREAD,
  text: "换一种写法，重新出一版。",
  derivedFromItemId: null,
  direction: null,
  quote: null,
  ...over,
});

describe("U1：有一轮还在回答时 send 自己也拒（兜底，不靠按钮）", () => {
  it("回答中拟好的那句话到了：一个请求都不发，落回输入框，报「上一轮还没说完」；回答中那份小仓记着，说完了划掉", async () => {
    let held: { response: Response; release: () => void } | null = null;
    const chats = stub((threadId, n) => {
      if (n === 1) {
        held = hanging(threadId);
        return held.response;
      }
      return answered(threadId, n);
    });
    const done = vi.fn();
    const view = render(thread({ onPendingAskDone: done }));
    await say("第一句");
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeInTheDocument());
    expect(isRoundRunning()).toBe(true);

    const pending = ask({ derivedFromItemId: "a1", quote: cardQuote("a1", "沈砚") });
    view.rerender(thread({ onPendingAskDone: done, pendingAsk: pending }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(chats).toHaveLength(1);
    expect(done).toHaveBeenCalledWith(7, { ok: false, why: ASK_WHILE_ANSWERING });
    expect(screen.getByLabelText("对这一章说点什么")).toHaveValue("换一种写法，重新出一版。");

    // 这一轮说完：小仓划掉，再发照常发。
    await act(async () => {
      (held as { release: () => void } | null)?.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(isRoundRunning()).toBe(false));
    await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
    await say("第二句");
    await waitFor(() => expect(chats).toHaveLength(2));
  });

  it("这一格卸了：小仓划掉（别处那几颗按钮不再照它灰）", async () => {
    stub((threadId) => hanging(threadId).response);
    const view = render(thread());
    await say("第一句");
    await waitFor(() => expect(isRoundRunning()).toBe(true));
    view.unmount();
    expect(isRoundRunning()).toBe(false);
  });
});

describe("U6：「重试」照原来那一次原样发", () => {
  const failing = () => json(500, { detail: "provider exploded" });
  let leak: ReturnType<typeof absorbRunRejection> | null = null;
  beforeEach(() => {
    leak = absorbRunRejection(`HTTP 500: ${JSON.stringify({ detail: "provider exploded" })}`);
  });
  afterEach(async () => {
    // 每一条恰好漏一条（失败的那一轮），放空一拍看没有第二条。
    await waitFor(() => expect(leak?.absorbed).toHaveLength(1));
    leak?.restore();
    leak = null;
  });

  it("失败的继续抽卡（引用卡、derivedFromItemId）：重试带回同一条 derivedFromItemId 和同一个 quote，同一号先报「再来一次」、结局再报一次", async () => {
    const chats = stub((threadId, n) => (n === 1 ? failing() : paced(threadId, n)));
    const done = vi.fn();
    const retried = vi.fn();
    const quote = cardQuote("a1", "沈砚");
    render(thread({ pendingAsk: ask({ derivedFromItemId: "a1", quote }), onPendingAskDone: done, onPendingAskRetry: retried }));
    const retry = await screen.findByRole("button", { name: "重试" });
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(done.mock.calls[0][1]).toMatchObject({ ok: false });
    expect(forwarded(chats[0])).toMatchObject({ derivedFromItemId: "a1", quote: { kind: "card", targetId: "a1", label: "沈砚" } });

    await act(async () => {
      fireEvent.click(retry);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(2));
    expect(chats[1].body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", content: "换一种写法，重新出一版。" })]));
    expect(forwarded(chats[1])).toMatchObject({ derivedFromItemId: "a1", quote: { kind: "card", targetId: "a1", label: "沈砚" } });
    expect(retried).toHaveBeenCalledWith(7);
    await waitFor(() => expect(done).toHaveBeenCalledTimes(2));
    expect(done.mock.calls[1]).toEqual([7, { ok: true }]);
  });

  it("失败的照方向说那一轮（方向块的引用、chosenDirectionId）：重试带回同一个方向和同一个 quote", async () => {
    const chats = stub((threadId, n) => (n === 1 ? failing() : answered(threadId, n)));
    const quote = directionsQuote("tc-dir", [{ title: "收得更冷" }, { title: "放出火气" }]);
    render(
      thread({
        pendingAsk: ask({ id: 8, text: "按「收得更冷」这个方向写。", direction: { kind: "offered", id: "d1" }, quote }),
      }),
    );
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(forwarded(chats[0])).toMatchObject({ chosenDirectionId: "d1", quote: { kind: "direction", targetId: "tc-dir" } });
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(2));
    expect(forwarded(chats[1])).toMatchObject({ chosenDirectionId: "d1", quote: { kind: "direction", targetId: "tc-dir", label: "收得更冷 / 放出火气" } });
    expect(forwarded(chats[1])).not.toHaveProperty("derivedFromItemId");
  });

  it("底下输入框发的那一轮（什么都没带）：重试照旧只发那句话，不多带一格", async () => {
    const chats = stub((threadId, n) => (n === 1 ? failing() : answered(threadId, n)));
    render(thread());
    await say("你好");
    const retry = await screen.findByRole("button", { name: "重试" });
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(2));
    for (const key of ["derivedFromItemId", "quote", "chosenDirectionId", "customDirection", "approveHandoff", "auto"]) {
      expect(forwarded(chats[1])).not.toHaveProperty(key);
    }
  });

  it("点「重试」真发出去了才报给上层（SENDFOLLOW：协作栏到最底下、跟着回答长）；第一次发、失败、写入没存上没发出去那一下都不报", async () => {
    const chats = stub((threadId, n) => (n === 1 ? failing() : answered(threadId, n)));
    const retried = vi.fn();
    let flush: () => Promise<boolean> | undefined = () => undefined;
    render(thread({ onRetrySent: retried, onFlushWrites: () => flush() }));
    await say("你好");
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(retried).not.toHaveBeenCalled();

    // 正文的改动没存上：这一次没发出去，不报。
    flush = () => Promise.resolve(false);
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chats).toHaveLength(1);
    expect(retried).not.toHaveBeenCalled();

    flush = () => undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(2));
    expect(retried).toHaveBeenCalledTimes(1);
  });
});

describe("U5：读回来那一轮记着半路出错（ended: failed）", () => {
  const storedFailed = (round: Record<string, unknown>) => ({
    rounds: [{ id: "srv-1", userMessage: "这一句会出错", assistantText: "先说半句，再说半句，", toolCalls: [], ended: "failed", ...round }],
  });

  it("气泡底下「请求失败 · 回复未完成」（截断的半句不再看着像说完了），最后一轮带「重试」，按下去重发那句话", async () => {
    const chats = stub((threadId, n) => answered(threadId, n), storedFailed({}));
    render(thread());
    const failure = await screen.findByText("请求失败");
    const block = failure.closest("[data-round-failure]");
    expect(block?.textContent ?? "").toContain("回复未完成");
    // 整句逐字（作者 11-07 定）：~~「……半路出错了，当时的原话没有留下来。」~~
    expect(block?.textContent ?? "").toContain("回复未完成：半路出错了，错误原因未知。");
    expect(block?.textContent ?? "").not.toContain("当时的原话");
    expect(screen.getByText("先说半句，再说半句，")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(1));
    expect(chats[0].body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: "user", content: "这一句会出错" })]));
  });

  it("读回来那一轮引用的是卡（继续抽卡那一路）：重试照库里记着的补上 derivedFromItemId 和 quote", async () => {
    const chats = stub(
      (threadId, n) => answered(threadId, n),
      storedFailed({ userMessage: "再收一点", quote: { kind: "card", targetId: "a1", label: "沈砚", choice: null } }),
    );
    render(thread());
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "重试" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats).toHaveLength(1));
    expect(forwarded(chats[0])).toMatchObject({ derivedFromItemId: "a1", quote: { kind: "card", targetId: "a1", label: "沈砚" } });
  });

  it("读回来那一轮是批准交接单：库里没记批的是哪一张，不摆「重试」（照普通的话发会白花一轮），说去交接单上再点「开始撰写」", async () => {
    stub((threadId, n) => answered(threadId, n), storedFailed({ userMessage: "批准交接单（第 2 版），开始写" }));
    render(thread());
    const block = (await screen.findByText("请求失败")).closest("[data-round-failure]");
    expect(block?.textContent ?? "").toContain("在交接单上再点一次「开始撰写」");
    expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
  });

  it("读回来那一轮好好说完了（ended 是 null）：不画那一块", async () => {
    stub((threadId, n) => answered(threadId, n), storedFailed({ ended: null }));
    render(thread());
    await screen.findByText("先说半句，再说半句，");
    expect(screen.queryByText("请求失败")).not.toBeInTheDocument();
  });
});
