import { StrictMode, useState, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollabThread, type PendingAsk } from "./CollabThread";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";
import { threadIdForFocus, type AgentFocus } from "./focus";

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";
/** 后端 `agent.py:142` 现在还在说的那句。前端**不转发**它，见 `errors.ts`。 */
const STALE_MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";
const UNAVAILABLE_SENTENCE = "这本书指定的模型本机没有，去设置里选";

/** 右下那两个下拉要读的设置。这一格默认给一份配好的。 */
const MODEL_SETTINGS = {
  baseUrl: "https://api.example.com/v1",
  apiKey: { configured: true, hint: "…cdef" },
  enabledModels: ["gpt-4o-mini"],
  availableModels: ["gpt-4o-mini", "gpt-4o"],
  model: "gpt-4o-mini",
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
};

type Call = { url: string; init: RequestInit | undefined };

function sse(events: Record<string, unknown>[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** 一整轮：调一次工具、拿到返回、再说一句话。 */
function oneRoundStream(threadId: string): Response {
  return sse([
    { type: "RUN_STARTED", threadId, runId: "r1" },
    { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "read_setting_card" },
    { type: "TOOL_CALL_ARGS", toolCallId: "tc1", delta: '{"title_or_id":"沈砚"}' },
    { type: "TOOL_CALL_END", toolCallId: "tc1" },
    {
      type: "TOOL_CALL_RESULT",
      messageId: "tm1",
      toolCallId: "tc1",
      content: '{"此刻":"初始","found":true,"text":"少年剑客"}',
    },
    { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "沈砚是少年剑客。" },
    { type: "TEXT_MESSAGE_END", messageId: "am1" },
    { type: "RUN_FINISHED", threadId, runId: "r1" },
  ]);
}

/**
 * 一段思考。`showThinking` 在 `useAgUiRuntime` 里默认 `true`
 * （`node_modules/@assistant-ui/react-ag-ui/dist/useAgUiRuntime.js:23`），
 * `CollabThread` 没关它，所以这些事件真的会落进 `message.content`。
 */
function reasoningEvents(id: string, text: string): Record<string, unknown>[] {
  return [
    // `role` 是 `ReasoningMessageStartEventSchema` 的必填字面量
    // （`node_modules/@ag-ui/core/dist/index.js:572-575`），漏了这条流会被 zod 拒掉。
    { type: "REASONING_MESSAGE_START", messageId: id, role: "reasoning" },
    { type: "REASONING_MESSAGE_CONTENT", messageId: id, delta: text },
    { type: "REASONING_MESSAGE_END", messageId: id },
  ];
}

/** 一次 `read_chapter`：存的是 0 起半开 `[5, 105)`，句子里该是 `第 6–105 段`。 */
function readChapterEvents(): Record<string, unknown>[] {
  return [
    { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "read_chapter" },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "tc1",
      delta: '{"chapter_id":"c3","paragraph_start":5,"paragraph_end":105}',
    },
    { type: "TOOL_CALL_END", toolCallId: "tc1" },
    { type: "TOOL_CALL_RESULT", messageId: "tm1", toolCallId: "tc1", content: '{"found":true}' },
  ];
}

/**
 * 一次 `search_text`。和 `readChapterEvents` 同处一轮时，`toolCallId` 与
 * `messageId` 都不能撞——撞了聚合器会把两次调用当成同一次。
 */
function searchTextEvents(): Record<string, unknown>[] {
  return [
    { type: "TOOL_CALL_START", toolCallId: "tc2", toolCallName: "search_text" },
    { type: "TOOL_CALL_ARGS", toolCallId: "tc2", delta: '{"keyword":"转折"}' },
    { type: "TOOL_CALL_END", toolCallId: "tc2" },
    { type: "TOOL_CALL_RESULT", messageId: "tm2", toolCallId: "tc2", content: '{"hits":0}' },
  ];
}

/** 一次 `read_timeline`，读的是 `t3` 那个时刻——句子里该是它的**标题**。 */
function readTimelineEvents(): Record<string, unknown>[] {
  return [
    { type: "TOOL_CALL_START", toolCallId: "tc3", toolCallName: "read_timeline" },
    { type: "TOOL_CALL_ARGS", toolCallId: "tc3", delta: '{"at":"t3"}' },
    { type: "TOOL_CALL_END", toolCallId: "tc3" },
    { type: "TOOL_CALL_RESULT", messageId: "tm3", toolCallId: "tc3", content: '{"found":true}' },
  ];
}

function answerEvents(): Record<string, unknown>[] {
  return [
    { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "我看了第三章……" },
    { type: "TEXT_MESSAGE_END", messageId: "am1" },
  ];
}

/** 事件到达序**就是**发生序：中间这一段原样排进流里，不在别处重排。 */
function roundStream(middle: Record<string, unknown>[]): (threadId: string) => Response {
  return (threadId) =>
    sse([
      { type: "RUN_STARTED", threadId, runId: "r1" },
      ...middle,
      { type: "RUN_FINISHED", threadId, runId: "r1" },
    ]);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type BackendOptions = {
  /** 探测「配没配模型」时的答复。 */
  probe?: () => Response;
  /** `GET /agent/threads/{id}` 的答复。 */
  stored?: () => Response;
  /** 一轮对话的答复。 */
  chat?: (threadId: string) => Response;
  /** `GET /settings/model` 的答复——右下那两个下拉读它。 */
  settings?: () => Response;
};

function stubBackend(options: BackendOptions = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      if (url.includes("/settings/")) {
        return (options.settings ?? (() => json(200, MODEL_SETTINGS)))();
      }
      if (url.includes("/agent/threads/")) {
        return (options.stored ?? (() => json(404, { detail: "Not Found" })))();
      }
      if (url.includes("/agent/chat")) {
        const body = init?.body;
        if (body === undefined || body === null) {
          // 空请求体 —— 探测。
          return (options.probe ?? (() => json(400, { detail: "request body must be non-empty JSON" })))();
        }
        const threadId = (init?.headers as Record<string, string>)["x-agent-thread-id"];
        return (options.chat ?? oneRoundStream)(threadId);
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

/** 作品树里查得到的那一章。查不到的 id 走 `null`，摘要那边会原样显示 id。 */
function lookupChapterName(chapterId: string): string | null {
  return chapterId === "c3" ? "第三章 · 雨夜" : null;
}

/** 时间轴上查得到的那个时刻。同一个形状、同一条规矩：查不到走 `null`。 */
function lookupTimePointTitle(timePointId: string): string | null {
  return timePointId === "t3" ? "青绫抵司" : null;
}

/** 作品树里查得到的那一个节拍。同一个形状、同一条规矩：查不到走 `null`。 */
function lookupBeatTitle(beatId: string): string | null {
  return beatId === "b5" ? "未拆的信" : null;
}

/**
 * 作品树里反查得到的那张关系卡。`kind` 是**查到的东西实际是什么**——这个夹具只
 * 认识 `k9` 一个 id，别的一律 `null`，摘要那边会退回 AI 报的词、原样显示 id。
 */
function lookupCardLabel(
  id: string,
): { kind: "concept" | "relation" | "plan.node"; label: string } | null {
  return id === "k9" ? { kind: "relation", label: "沈砚 →怀疑→ 程录事" } : null;
}

/**
 * `wrap` 只有「挂载时 effect 跑几遍」那一条用得上（`StrictMode`）。默认原样渲染，
 * 所以对其余每一条来说这个参数不存在。
 */
function renderThread(
  overrides: Partial<Parameters<typeof CollabThread>[0]> = {},
  wrap: (node: ReactNode) => ReactNode = (node) => node,
) {
  const onFlushWrites = vi.fn();
  const result = render(
    wrap(
      <CollabThread
        focus={FOCUS}
        focusLabel="第三章 · 雨夜"
        contextText={"【正在参考】\n- 设定卡 · 沈砚"}
        nowTimeId="t3"
        lookupChapterName={lookupChapterName}
        lookupTimePointTitle={lookupTimePointTitle}
        lookupCardLabel={lookupCardLabel}
        lookupBeatTitle={lookupBeatTitle}
        onFlushWrites={onFlushWrites}
        {...overrides}
      />,
    ),
  );
  return { ...result, onFlushWrites };
}

async function send(text: string) {
  const { fireEvent } = await import("@testing-library/react");
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("焦点始终钉住可见", () => {
  beforeEach(() => stubBackend());

  it("任何时候都说得出这条脉络钉在哪", async () => {
    renderThread();
    expect(screen.getByText(/本条脉络钉在/)).toBeInTheDocument();
    expect(screen.getByText("第三章 · 雨夜")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  });

  it("还没落在任何一章上时不装作有脉络", () => {
    renderThread({ focus: null });
    expect(screen.getByText("还没有落在哪一章上")).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).not.toBeInTheDocument();
  });
});

describe("一轮对话", () => {
  it("发出去之前先把待写入 flush 掉", async () => {
    const calls = stubBackend();
    const { onFlushWrites } = renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("沈砚是谁？");

    // 顺序是这一条的全部内容：flush 落在请求之后，工具读到的就是没落盘的旧
    // 状态——而作者看到的是新的，两边都不会报错。
    expect(onFlushWrites).toHaveBeenCalledTimes(1);
    const chatCall = calls.findIndex((call) => call.init?.body !== undefined);
    expect(chatCall).toBeGreaterThanOrEqual(0);
    expect(onFlushWrites.mock.invocationCallOrder[0]).toBeLessThan(
      (globalThis.fetch as unknown as { mock: { invocationCallOrder: number[] } }).mock
        .invocationCallOrder[chatCall],
    );
  });

  it("问了一句就有一轮，问句与回答都在", async () => {
    stubBackend();
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("沈砚是谁？");

    expect(screen.getByText("沈砚是谁？")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());
  });

  it("展开这一轮，看得到本轮上下文清单和 agent 调过的工具", async () => {
    const { fireEvent } = await import("@testing-library/react");
    stubBackend();
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("沈砚是谁？");
    await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());

    // 收起时不该已经看得到——否则「可展开」这件事本身没有被测到。
    expect(screen.queryByText("read_setting_card")).not.toBeInTheDocument();
    // 原始 args/result 同样收起时不可见。摘要句进正文之后，这一条是「原始返回还
    // 留在展开区里」的守卫——C-U1（把 `<pre>` 挪到「看原始返回」后面）本任务不做，
    // 真去做的那天这里要跟着改，而不是悄悄失效。
    expect(screen.queryByText(/"title_or_id"/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /展开本轮依据/ }));

    expect(screen.getByText("本轮上下文清单")).toBeInTheDocument();
    // 原来是 `/设定卡 · 沈砚/`。工具摘要句（`读取设定卡 · 沈砚`）进正文之后这个
    // 正则同时命中两处，`getByText` 直接报「找到多个」。钉的还是同一件事——展开
    // 后看得到本轮清单**原文**——只是说清楚要的是清单里那一项，不是摘要句。
    expect(screen.getByText(/【正在参考】.*设定卡 · 沈砚/)).toBeInTheDocument();
    expect(screen.getByText("read_setting_card")).toBeInTheDocument();
    // 两处：回答里一处，工具返回里一处。工具返回没画出来的话这里是 1。
    expect(screen.getAllByText(/少年剑客/)).toHaveLength(2);
  });
});

describe("别处拟好的那句话进这条脉络", () => {
  /** 「让 agent 按新原文重出」拟的就是这个形状：带着**某一章**现在的原文。 */
  const ASK_TEXT = "这一段现在是：外面仿得再像，浆色也对不上。照它重出一版。";
  const THIS_THREAD = threadIdForFocus(FOCUS);
  const OTHER_THREAD = threadIdForFocus({ kind: "chapter", id: "c9" });

  /**
   * 真出到线上的那几次。
   *
   * 空请求体的那一发是探测（`probeModel`），不是一轮对话——按 `body` 分，不按
   * 次数分：探测发几次是另一件事的自由，混进来这里的计数就说不准了。
   */
  function chats(calls: Call[]): Call[] {
    return calls.filter(
      (call) => call.url.includes("/agent/chat") && (call.init?.body ?? null) !== null,
    );
  }

  /** 让挂载时那几件异步的事（探测、读历史、runtime 订阅）都落定。 */
  async function settle() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("拟给这条脉络的那句话，进来就出到线上，一次", async () => {
    // 这一条是下面两条的前提：同样的形状在**对得上**的时候确实会发，所以下面那两条
    // 断言的「没发」「只发了一次」不是因为这条路本来就走不通。
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    renderThread({ pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT }, onPendingAskSent });

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    await settle();
    expect(chats(calls)).toHaveLength(1);
    expect(onPendingAskSent).toHaveBeenCalledTimes(1);
    // 作者看得见它进来了——不是背地里发掉的。
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument();
  });

  it("拟给另一章的那句话，这一格一个字都不发", async () => {
    /*
      这句话里带着「这一段现在是：<那一章的原文>」。发进这条脉络就是让 agent 照它
      读不到的东西作答——而两边都不会报错：屏幕上多出一轮，回答看着也像回答。

      留着不发不是丢掉：作者切回那一章时，那一格重挂，对得上了才交出去。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    renderThread({ pendingAsk: { id: 1, threadId: OTHER_THREAD, text: ASK_TEXT }, onPendingAskSent });

    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await settle();

    expect(chats(calls)).toHaveLength(0);
    // 也没有假装「已经交出去了」——上层还留着它，切回那一章才发。
    expect(onPendingAskSent).not.toHaveBeenCalled();
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument();
  });

  it("挂载时 effect 跑两遍（StrictMode），这句话也只进得去一次", async () => {
    /*
      **这是 `sentAskId` 那本账唯一真咬得住的那一处。** 平时去重靠的是上层那次清空
      （下一条钉的就是它）：effect 里 `send` 之后同步调 `onPendingAskSent`，下一次
      render 手上的 `pendingAsk` 已经是 `null`。但 `main.tsx` 把整个 App 包在
      `StrictMode` 里，开发态下**挂载那一次**的 effect 会跑 → 清理 → 再跑一遍，两遍
      拿到的是同一份 `pendingAsk`（上层那次清空是 setState，还没轮到重渲染）。这一拍
      上层救不了场。

      断言落在 `onFlushWrites` 上，因为 `send` 没有返回值，而它是 `send` 的第一句：
      进去两次，`sentContexts` 也就按发送顺序压了两笔，从此每一轮「展开本轮依据」拿
      到的都是**别人那一轮**的清单——错位一格，且屏幕上看不出来。

      「出到线上恰好 1 条」这一条现在也断得住了，而且它断的是**另一件事**：
      `StrictMode` 下第一遍 commit 里发出去的 `runtime.thread.append` 会随那一遍一起
      被 runtime 丢掉，所以同步发等于一条都没发出去——这一格是这个功能唯一的入口
      （切页签 = 重挂 = 带着 `pendingAsk` 进来），一条都没发就是「让 agent 按新原文
      重出」永远到不了模型，且屏幕上看不出来。靠的是 `CollabThread.tsx` 里那一拍
      推迟：发送推到那一遍拆解之后，活着的只剩第二遍排的那个定时器。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    const { onFlushWrites } = renderThread(
      { pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT }, onPendingAskSent },
      (node) => <StrictMode>{node}</StrictMode>,
    );

    await settle();
    await settle();

    expect(onFlushWrites).toHaveBeenCalledTimes(1);
    expect(onPendingAskSent).toHaveBeenCalledTimes(1);
    // 前提：这一格确实在 `StrictMode` 里挂起来了，不是渲染成了空壳。
    expect(screen.getByText("第三章 · 雨夜")).toBeInTheDocument();
    // 恰好一条：不是两条（那是 `sentAskId` 那本账管的），也不是零条（零条曾经是
    // 这里的实况——第一遍那次 append 被 runtime 吞了，而账已经记上，没人补发）。
    expect(chats(calls)).toHaveLength(1);
  });

  it("点完立刻切走，这一发就不该再飞出去", async () => {
    /*
      推迟一拍换来的是一个「还没发出去的将来」，它必须跟着组件一起没。

      作者点「让 agent 按新原文重出」的那一下正好就是切页签，而三格切走就卸掉——
      所以「点完立刻切走」不是刁难，是同一个动作再快一点。清理里不 `clearTimeout`
      的话，那一发照样飞出去，落在一个已经没人的界面上：`send` 头一件事就是
      `onFlushWrites`，它会替一个不在了的组件去催写入链。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { unmount, onFlushWrites } = renderThread({
      pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT },
      onPendingAskSent,
    });
    // 不等它落定。等了就成了另一条测试。
    unmount();
    await settle();
    await settle();

    expect(chats(calls)).toHaveLength(0);
    expect(onFlushWrites).not.toHaveBeenCalled();
    // 上层那份也没被当成「已经交出去了」——作者切回来时它还在。
    expect(onPendingAskSent).not.toHaveBeenCalled();
    // 也没有「在已卸载组件上 setState」那一类告警。
    expect(errors).not.toHaveBeenCalled();
    expect(warns).not.toHaveBeenCalled();
    errors.mockRestore();
    warns.mockRestore();
  });

  it("发出去就得通知上层清掉——不清，切走再切回来会照着再发一遍", async () => {
    /*
      重挂会把 `sentAskId` 那本账一起清零（ref 跟着组件走），所以「只发一次」在跨挂载
      这件事上全靠上层把 `pendingAsk` 清掉。这里的 harness 就是 `MarginPanel` 的接法：
      话存在两格之上的那一层，`onPendingAskSent` 一到就清。
    */
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend();

    function Harness() {
      const [pending, setPending] = useState<PendingAsk | null>({
        id: 1,
        threadId: THIS_THREAD,
        text: ASK_TEXT,
      });
      const [mounting, setMounting] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setMounting((value) => value + 1)}>
            切走再切回来
          </button>
          <CollabThread
            key={mounting}
            focus={FOCUS}
            focusLabel="第三章 · 雨夜"
            contextText={"【正在参考】\n- 设定卡 · 沈砚"}
            nowTimeId="t3"
            lookupChapterName={lookupChapterName}
            lookupTimePointTitle={lookupTimePointTitle}
            lookupCardLabel={lookupCardLabel}
            lookupBeatTitle={lookupBeatTitle}
            onFlushWrites={() => {}}
            pendingAsk={pending}
            onPendingAskSent={() => setPending(null)}
          />
        </>
      );
    }

    render(<Harness />);
    await waitFor(() => expect(chats(calls)).toHaveLength(1));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "切走再切回来" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await settle();

    expect(chats(calls)).toHaveLength(1);
  });
});

describe("回合卡按发生顺序摊开这一轮", () => {
  async function runOneRound(middle: Record<string, unknown>[]) {
    stubBackend({ chat: roundStream(middle) });
    const view = renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("测试，调用所有工具");
    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
    return view;
  }

  function thinkingToggles(): HTMLElement[] {
    return screen.queryAllByRole("button", { name: /思考/ });
  }

  /**
   * 按标题上写着的**段数**认出一块思考。
   *
   * 不用 `thinkingToggles()[i]`：下标问的是「第几块」，而「第几块」正是渲染顺序
   * 说了算的东西——源码把两块对调，下标指向的就换了一块，断言却一声不吭。段数是
   * 作者在屏幕上读得到的字，对调之后它还认得出原来那一块。
   * 所以同一轮里两块思考要给不同的段数，否则它们在屏幕上根本无从分辨。
   */
  function thinkingBlock(segments: number): HTMLElement {
    return screen.getByRole("button", { name: new RegExp(`思考 \\(${segments} 段\\)`) });
  }

  /**
   * `after` 相对 `before` 多出来的那一段文字：两头没变的部分剪掉，剩下的就是差。
   *
   * 反着再调一次（`textDelta(after, before)`）拿到的是**少掉**的那一段。两条一起
   * 断，才算「恰好多出这一句，别处一个字没动」。
   */
  function textDelta(before: string, after: string): string {
    let head = 0;
    while (head < before.length && head < after.length && before[head] === after[head]) {
      head += 1;
    }
    let tail = 0;
    while (
      tail < before.length - head &&
      tail < after.length - head &&
      before[before.length - 1 - tail] === after[after.length - 1 - tail]
    ) {
      tail += 1;
    }
    return after.slice(head, after.length - tail);
  }

  /**
   * 这一轮在屏幕上的全部文字，**减去**「展开本轮依据 · 工具 N」那一句。
   *
   * 减掉它是因为它自己带着这一轮的**工具条数**：两遍渲染一遍 0 条、一遍 1 条，
   * 这句话会跟着从「工具 0」变成「工具 1」，差就成了两处，而两处差说不清「多出
   * 来的那一句到底是什么」。它按作者看得见的名字找出来（一个写着「展开本轮依据」
   * 的按钮），不是按结构找。
   */
  async function roundText(middle: Record<string, unknown>[]): Promise<string> {
    const { container } = await runOneRound(middle);
    const detail = screen.getByRole("button", { name: /展开本轮依据/ });
    return (container.textContent ?? "").replace(detail.textContent ?? "", "");
  }

  /**
   * 把这几个节点**按它们在 DOM 里的先后**重排，返回标签序。
   *
   * 用 `compareDocumentPosition` 而不是在整页 `textContent` 里比子串位置：同一个
   * 字符串在正文摘要和展开区里可能各有一份，子串索引挑中哪一份说不准，测试就不
   * 是在钉顺序了。传进来的顺序不影响结果——结果是从 DOM 里读出来的。
   */
  function domOrder(labelled: readonly (readonly [string, HTMLElement])[]): string[] {
    return [...labelled]
      .sort(([, a], [, b]) =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? -1 : 1,
      )
      .map(([label]) => label);
  }

  it("判据 2 · 想 → 调工具 → 再想，是两块思考不是一块", async () => {
    // 合并成一块就把「调工具之前想的」和「调完之后想的」抹成了一件事——而作者要
    // 看的恰恰是这两者的分别。
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...readChapterEvents(),
      ...reasoningEvents("rm2", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    expect(thinkingToggles()).toHaveLength(2);
    expect(screen.getAllByText("思考 (1 段)")).toHaveLength(2);
  });

  it("判据 2-bis · 相邻的思考并成一块，被工具隔开的另起一块", async () => {
    // 「(N 段)」这个说法只有在相邻段并块时才有意义。模型连着吐的两小段本来就是
    // 一次想，拆成两个 toggle 只是两次同样的点击；隔着一次工具调用的那一段则是
    // 另一件事，并进去就等于说它们是同时想的。
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...reasoningEvents("rm2", "顺便看看段落数"),
      ...readChapterEvents(),
      ...reasoningEvents("rm3", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    expect(thinkingToggles()).toHaveLength(2);
    // 并起来的那两段在前、隔着工具的那一段在后。两块各按自己标题上的段数认出来，
    // 不按下标：下标只会说「第一块是 2 段」，而源码把两块对调之后，「第一块」
    // 指的已经是另一块了，这条断言却还是绿的。
    expect(
      domOrder([
        ["并起来的那两段", thinkingBlock(2)],
        ["隔着工具的那一段", thinkingBlock(1)],
      ]),
    ).toEqual(["并起来的那两段", "隔着工具的那一段"]);
  });

  it("判据 3 · 思考默认折叠，点开才看得到正文", async () => {
    const { fireEvent } = await import("@testing-library/react");
    // 两块思考给不同的段数，下面那一次点击才认得出点的是哪一块——同为「(1 段)」
    // 时屏幕上没有任何东西能把它们分开，只剩下标可用，而下标钉不住任何东西。
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...reasoningEvents("rm2", "顺便看看段落数"),
      ...readChapterEvents(),
      ...reasoningEvents("rm3", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    // 折叠不是嫌它占地方：思考是 agent 的过程稿，摊开会把作者真正要读的那句话
    // 挤下去。但也不能藏得没有痕迹——所以标题里带段数，正文默认不在文档里。
    expect(screen.queryByText("先看看第三章写到哪了")).not.toBeInTheDocument();
    expect(screen.queryByText("顺便看看段落数")).not.toBeInTheDocument();
    expect(screen.queryByText("看完了，这一章缺一个转折")).not.toBeInTheDocument();

    fireEvent.click(thinkingBlock(2));
    expect(screen.getByText("先看看第三章写到哪了")).toBeInTheDocument();
    expect(screen.getByText("顺便看看段落数")).toBeInTheDocument();
    // 点开的是「2 段」那块，另一块照旧折叠——每块各管各的。
    expect(screen.queryByText("看完了，这一章缺一个转折")).not.toBeInTheDocument();
  });

  it("工具段出摘要句，不是把 args 的 JSON 摊在脸上", async () => {
    // 摘要来自既有的 `toolSummary`（波 3），这一条钉的是**接线**：卡片确实把
    // 解析后的 args 递了进去，而且 0 起半开 → 1 起闭区间那一次换算真的发生了。
    await runOneRound([...readChapterEvents(), ...answerEvents()]);

    expect(screen.getByText("· 工具：read_chapter")).toBeInTheDocument();
    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
    // 收起时正文里没有原始参数。展开区里那份 `<pre>` 原地不动（C-U1 不做）。
    expect(screen.queryByText(/paragraph_start/)).not.toBeInTheDocument();
  });

  it("时刻摘要出的是标题，一路传到卡上的是那张查表", async () => {
    // **这一条钉的是接线，不是「渲染出了某个字符串」。** `lookupTimePointTitle`
    // 要穿过 `CollabThread` → `RoundCard` → `ToolLine` 三层；中间任何一层少传一
    // 个、或者顺手给个 `() => null` 糊过去，屏幕上照样会有一句
    // 「读取时刻 · t3」——它看着完全正常，只是那个 id 永远不会再变成标题。
    // 所以断言问的是**标题在不在**，而且反过来钉一遍 id 不许出现在这句话里。
    await runOneRound([...readTimelineEvents(), ...answerEvents()]);

    expect(screen.getByText("· 工具：read_timeline")).toBeInTheDocument();
    expect(screen.getByText("读取时刻 · 青绫抵司")).toBeInTheDocument();
    expect(screen.queryByText(/读取时刻 · t3/)).not.toBeInTheDocument();
    // 收起时正文里没有原始参数。
    expect(screen.queryByText(/"at"/)).not.toBeInTheDocument();
  });

  it("未登记的工具只显示名字，不编一句后半句", async () => {
    // 编一句通用话比留空更糟——它看起来像知道。
    //
    // 钉法是**同一轮跑两遍**：一遍中间什么都不发生，一遍中间是那次未登记的调用；
    // 两次屏幕上的文字之**差**必须恰好是一句 `· 工具：some_new_tool`。断的是
    // 「这次调用一共让作者多读到了什么」，所以兜底句写在源码的哪一行、用的哪个
    // 词都无所谓——多出来一个字就撞。
    //
    // 以前断的是「`round-tool` 这一格的整块文本等于工具名」。那是靠一个
    // `data-testid` 圈出格子，而圈到哪一层由源码单方面说了算：把 testid 挪到只包
    // 着工具名的那一层，兜底句落在圈外，判据照样绿。**元素怎么找出来这件事本身
    // 能被源码改掉，就等于没守。**
    const call = [
      { type: "TOOL_CALL_START", toolCallId: "tc9", toolCallName: "some_new_tool" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc9", delta: '{"whatever":1}' },
      { type: "TOOL_CALL_END", toolCallId: "tc9" },
      { type: "TOOL_CALL_RESULT", messageId: "tm9", toolCallId: "tc9", content: "{}" },
    ];

    const without = await roundText([...answerEvents()]);
    // 两棵树不能同时挂在 document 上，否则 `screen` 分不清取到的是哪一遍的。
    cleanup();
    const withCall = await roundText([...call, ...answerEvents()]);

    expect(textDelta(without, withCall)).toBe("· 工具：some_new_tool");
    // 反向：一个字也没少。少掉的那一侧不看，就漏掉了「把别处的话删了来抵账」。
    expect(textDelta(withCall, without)).toBe("");
    expect(screen.getByText("· 工具：some_new_tool")).toBeInTheDocument();
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
  });

  it("三种段一律按发生序落在 DOM 里", async () => {
    // 顺序本身就是这一轮要给作者看的那条信息：先想了什么才去调工具、调完才写的
    // 这一句。所以用**一条**断言把六个段串起来——一条覆盖三种段的原序守卫，比
    // 三条各管一段好：thinking 的块数守卫只在重排恰好动了 thinking 时才咬，
    // 单把 tool 和 text 对调它一声不吭。
    //
    // 这一轮**有两次工具调用、两块思考**，而且两两可分辨：工具靠各自的名字，
    // 思考靠标题上的段数（2 段 / 1 段）。以前一轮里只有一次工具调用、一块思考，
    // 于是「工具」只能靠 `data-testid` 取、「思考」只能靠下标取——把两次工具调用
    // 的相对顺序对调，全量测试一条都不红，因为**没有哪一轮同时有两次调用**。
    //
    // 六个元素全部用作者屏幕上读得到的字认出来：认元素的办法要是能被源码单方面
    // 改掉（testid 圈到哪一层、下标指第几块），这条断言就是在自己钉自己。
    await runOneRound([
      { type: "TEXT_MESSAGE_START", messageId: "am0", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "am0", delta: "我先翻一下第三章。" },
      { type: "TEXT_MESSAGE_END", messageId: "am0" },
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...reasoningEvents("rm2", "顺便想想要不要搜一下"),
      ...readChapterEvents(),
      ...answerEvents(),
      ...searchTextEvents(),
      ...reasoningEvents("rm3", "搜完了，转折点在这儿"),
    ]);
    // `runOneRound` 等到的是中间那句正文，它后面还有两段没落地。
    await waitFor(() => expect(screen.getByText("· 工具：search_text")).toBeInTheDocument());

    expect(
      domOrder([
        ["正文一", screen.getByText("我先翻一下第三章。")],
        ["思考一", thinkingBlock(2)],
        ["工具一", screen.getByText("· 工具：read_chapter")],
        ["正文二", screen.getByText("我看了第三章……")],
        ["工具二", screen.getByText("· 工具：search_text")],
        ["思考二", thinkingBlock(1)],
      ]),
    ).toEqual(["正文一", "思考一", "工具一", "正文二", "工具二", "思考二"]);
  });
});

describe("没配模型时优雅停用", () => {
  it("停用对话区并说清楚现在该去哪儿配", async () => {
    stubBackend({
      probe: () => json(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.getByText(MODEL_NOT_CONFIGURED_SENTENCE)).toBeInTheDocument();
    // 后端那句已经过时的话（它指的是两个环境变量）一个字都不许上屏。
    expect(screen.queryByText(STALE_MODEL_SENTENCE)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("NAVELSTAR_AGENT_MODEL");
    // 不是空白也不是报错：焦点照样钉在那儿。
    expect(screen.getByText("第三章 · 雨夜")).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).not.toBeInTheDocument();
  });

  it("配了、但这本书那个本机没启用时，说的是另一句", async () => {
    // 这一句是后端给的，而且现在还是对的，所以原样转发。
    stubBackend({
      probe: () => json(503, { error: "model_unavailable", detail: UNAVAILABLE_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.getByText(UNAVAILABLE_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).not.toBeInTheDocument();
  });

  it("写入排队冲突同样是 503，但**不**停用对话面", async () => {
    /*
      `backend/app.py:361` 的 `write_busy_handler` 返回 `503 {"error":"write_busy"}`。
      判据要是「状态码是不是 503」，一次正好撞上的写入冲突就会把整格对话停掉，还
      告诉作者去配模型——而他的模型没有任何问题。
    */
    stubBackend({
      probe: () => json(503, { error: "write_busy", detail: "另一处正在写入，请稍后再试" }),
    });
    renderThread();

    // 输入框在，就是没被停用。
    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );
    expect(screen.queryByText("对话暂时停用")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "去设置里配" })).not.toBeInTheDocument();
  });
});

describe("停用时有一条去得到设置的路", () => {
  it("「去设置里配」直接打开项目设置，并落在「模型」那一类", async () => {
    const { fireEvent } = await import("@testing-library/react");
    stubBackend({
      probe: () => json(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "去设置里配" }));

    const dialog = await screen.findByRole("dialog", { name: "项目设置" });
    // 从「对话停用」点进来的人要找的就是模型。让他再挑一次分类，等于把刚给的
    // 那条路又收回去一半。
    expect(within(dialog).getByRole("button", { name: "模型" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await within(dialog).findByLabelText("Base URL")).toBeInTheDocument();
  });

  it("这个入口是**增量**：把它拿掉，停用态该说的话、该藏的输入框一个都不变", async () => {
    /*
      守卫的是「加功能时顺手改坏旁边那个」。上面那条「没配模型时优雅停用」不依赖
      这个按钮的存在——它断言的是提示语和输入框，两者都在按钮外面。这条只钉住
      按钮确实是**多出来的一件东西**，不是把原来的话包起来或换掉了。
    */
    stubBackend({
      probe: () => json(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    const button = screen.getByRole("button", { name: "去设置里配" });
    // 提示语不在按钮里面：按钮删掉，那句话照样在。
    expect(button).not.toContainElement(screen.getByText(MODEL_NOT_CONFIGURED_SENTENCE));
    expect(button.textContent).toBe("去设置里配");
  });
});

describe("协作历史读不动", () => {
  it("原样显示那句话，不提示换焦点", async () => {
    stubBackend({ stored: () => json(422, { detail: HISTORY_SENTENCE }) });
    renderThread();

    await waitFor(() => expect(screen.getByText(HISTORY_SENTENCE)).toBeInTheDocument());
    expect(screen.queryByText(/换.*焦点/)).not.toBeInTheDocument();
    expect(screen.queryByText(/新建作品包|清空/)).not.toBeInTheDocument();
  });
});

describe("重开之后", () => {
  it("库里的轮次接在前面，展开看得到当时的清单与工具", async () => {
    const { fireEvent } = await import("@testing-library/react");
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-old",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              toolCalls: [{ name: "search_text", args: { keyword: "雨" }, result: { found: false } }],
              assistantText: "上一次的回答",
            },
          ],
        }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("上一次问的")).toBeInTheDocument());
    expect(screen.getByText("上一次的回答")).toBeInTheDocument();
    expect(screen.getByText(/来自作品包里的协作记录/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /展开本轮依据/ }));
    expect(screen.getByText("上一次的清单")).toBeInTheDocument();
    expect(screen.getByText("search_text")).toBeInTheDocument();
  });

  it("历史没能读回来时照实说，不画成空脉络", async () => {
    stubBackend({ stored: () => json(500, { detail: "boom" }) });
    renderThread();

    await waitFor(() =>
      expect(screen.getByText("这条脉络的历史没能读回来")).toBeInTheDocument(),
    );
    // 「还没说过话」是另一句话，说错了作者会去找记录。
    expect(screen.queryByText(/这条脉络还没有说过话/)).not.toBeInTheDocument();
  });

  it("读不出来的那一轮明说，不画成一片空白", async () => {
    const { fireEvent } = await import("@testing-library/react");
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-broken",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              toolCalls: [{ name: "search_text", args: { keyword: "雨" }, result: { found: true } }],
              assistantText: "",
              assistantTextUnavailable: true,
            },
          ],
        }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText(/这一轮的回答读不出来/)).toBeInTheDocument());
    // 这一轮的其余部分照常能展开 —— 回答缺一块不该让整轮变得没用。
    fireEvent.click(screen.getByRole("button", { name: /展开本轮依据/ }));
    expect(screen.getByText("上一次的清单")).toBeInTheDocument();
    expect(screen.getByText("search_text")).toBeInTheDocument();
  });

  it("404 才是真的还没说过话", async () => {
    stubBackend({ stored: () => json(404, { detail: "Not Found" }) });
    renderThread();
    await waitFor(() => expect(screen.getByText(/这条脉络还没有说过话/)).toBeInTheDocument());
  });
});
