import { StrictMode, useState, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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

      注意这里断言的不是「出到线上几次」：`StrictMode` 下挂载那一刻的
      `runtime.thread.append` 会被 runtime 整个吞掉（两遍都吞），网络那一层看不出
      分别。吞掉这件事本身是另一个问题，不在这一格里。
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
    // 眼下是 0（被吞了）。写成「至多一轮」而不是 `toBe(0)`：哪天那个吞掉修好了，
    // 这里该变成 1 而不是变红——这一条钉的是「不会走两轮」。
    expect(chats(calls).length).toBeLessThanOrEqual(1);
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
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("测试，调用所有工具");
    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
  }

  function thinkingToggles(): HTMLElement[] {
    return screen.queryAllByRole("button", { name: /思考/ });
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

    const toggles = thinkingToggles();
    expect(toggles).toHaveLength(2);
    expect(within(toggles[0]).getByText("思考 (2 段)")).toBeInTheDocument();
    expect(within(toggles[1]).getByText("思考 (1 段)")).toBeInTheDocument();
  });

  it("判据 3 · 思考默认折叠，点开才看得到正文", async () => {
    const { fireEvent } = await import("@testing-library/react");
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...readChapterEvents(),
      ...reasoningEvents("rm2", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    // 折叠不是嫌它占地方：思考是 agent 的过程稿，摊开会把作者真正要读的那句话
    // 挤下去。但也不能藏得没有痕迹——所以标题里带段数，正文默认不在文档里。
    expect(screen.queryByText("先看看第三章写到哪了")).not.toBeInTheDocument();
    expect(screen.queryByText("看完了，这一章缺一个转折")).not.toBeInTheDocument();

    fireEvent.click(thinkingToggles()[0]);
    expect(screen.getByText("先看看第三章写到哪了")).toBeInTheDocument();
    // 点开的是第一块，第二块照旧折叠——每块各管各的。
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

  it("未登记的工具只显示名字，不编一句后半句", async () => {
    // 编一句通用话比留空更糟——它看起来像知道。
    await runOneRound([
      { type: "TOOL_CALL_START", toolCallId: "tc9", toolCallName: "some_new_tool" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc9", delta: '{"whatever":1}' },
      { type: "TOOL_CALL_END", toolCallId: "tc9" },
      { type: "TOOL_CALL_RESULT", messageId: "tm9", toolCallId: "tc9", content: "{}" },
      ...answerEvents(),
    ]);

    expect(screen.getByText("· 工具：some_new_tool")).toBeInTheDocument();
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
    // 钉的是「这一格里**只有**工具名」，不是「没有某个兜底词」。断言某个具体文案
    // 不存在，实现者换一个词就绕过去了；整块文本相等则是任何一句兜底都会撞上。
    expect(screen.getByTestId("round-tool").textContent).toBe("· 工具：some_new_tool");
  });

  it("三种段一律按发生序落在 DOM 里", async () => {
    // 顺序本身就是这一轮要给作者看的那条信息：先想了什么才去调工具、调完才写的
    // 这一句。所以用**一条**断言把三种段串起来——一条覆盖三种段的原序守卫，比
    // 三条各管一段好：thinking 的块数守卫只在重排恰好动了 thinking 时才咬，
    // 单把 tool 和 text 对调它一声不吭。
    await runOneRound([
      { type: "TEXT_MESSAGE_START", messageId: "am0", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "am0", delta: "我先翻一下第三章。" },
      { type: "TEXT_MESSAGE_END", messageId: "am0" },
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...readChapterEvents(),
      ...answerEvents(),
    ]);

    expect(
      domOrder([
        ["正文一", screen.getByText("我先翻一下第三章。")],
        ["思考", thinkingToggles()[0]],
        ["工具", screen.getByTestId("round-tool")],
        ["正文二", screen.getByText("我看了第三章……")],
      ]),
    ).toEqual(["正文一", "思考", "工具", "正文二"]);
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
