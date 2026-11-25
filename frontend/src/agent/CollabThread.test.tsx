import { StrictMode, useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPOSING } from "../ime.testkit";
import { RETRY_SAVE_ACTION } from "../packages/library";
import { CollabThread, UNSAVED_BEFORE_ASK, type PendingAsk } from "./CollabThread";

/*
  设置入口要的那一个会话格子（`openSettingsAt`，作者 11-15：设置是一页）。缺省 `null`——同不挂会话（这一格单挂）；只有问设置入口的那一条塞一个假的进去。
*/
const sessionStub = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  useOptionalSession: () => sessionStub.current,
}));
afterEach(() => {
  sessionStub.current = null;
});
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { organizerStatus } from "../settings/organizerStatus.fixture";

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";
/** 后端 `agent.py:142` 现在还在说的那句。前端**不转发**它，见 `errors.ts`。 */
const STALE_MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";
const UNAVAILABLE_SENTENCE = "这本书指定的模型本机没有，请前往设置重新选择";

/** 右下那两个下拉要读的设置。这一格默认给一份配好的。 */
/**
 * `GET /settings/model` 那一份：一个服务商档案，加上后端摊平出来的那张
 * `models` 表（`qualified` = 档案 id + `:` + 模型名）。这个文件不问模型怎么选，
 * 只要它读得进去——形状不对的话 `parseModelSettings()` 会整份拒掉，右下那两个
 * 下拉根本画不出来。
 */
const MODEL_SETTINGS = {
  models: [
    {
      qualified: "profile-1:gpt-4o-mini",
      profileId: "profile-1",
      providerName: "OpenAI 正式",
      model: "gpt-4o-mini",
    },
  ],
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
      availableModels: ["gpt-4o-mini", "gpt-4o"],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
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
    { type: "TOOL_CALL_START", toolCallId: "tc1", toolCallName: "read_card" },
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

/**
 * 一次 `read_timeline`，读的**是模型按后端说明书写的那个词** `now`，不是一个时刻 id。
 * 屏幕上该出的是此刻（夹具里是 `t3`）那一刻的标题。
 */
function readTimelineNowEvents(): Record<string, unknown>[] {
  return [
    { type: "TOOL_CALL_START", toolCallId: "tc8", toolCallName: "read_timeline" },
    { type: "TOOL_CALL_ARGS", toolCallId: "tc8", delta: '{"at":"now"}' },
    { type: "TOOL_CALL_END", toolCallId: "tc8" },
    { type: "TOOL_CALL_RESULT", messageId: "tm8", toolCallId: "tc8", content: '{"found":true}' },
  ];
}

/**
 * 一次**被后端当场退回**的提议：模型漏填了「改哪一刻」，`agent.py` 回
 * `{"error": "invalid_target", ...}`，模型自己会重提一次。
 *
 * 这一段是照着后端那两处退回抄的形状，不是照文档手写的。
 */
function rejectedProposalEvents(): Record<string, unknown>[] {
  return [
    {
      type: "TOOL_CALL_START",
      toolCallId: "tc7",
      toolCallName: "propose_description_change",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "tc7",
      delta: '{"target":{"kind":"relation","id":"k9"},"new_description":"x","rationale":"y"}',
    },
    { type: "TOOL_CALL_END", toolCallId: "tc7" },
    {
      type: "TOOL_CALL_RESULT",
      messageId: "tm7",
      toolCallId: "tc7",
      content: '{"error":"invalid_target","message":"请写明要改哪一刻"}',
    },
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
      // 「前往设置」会把整个「模型」面板挂起来，那一段最下面（索引层）要读一次索引进度。
      // **这一条要在 `/settings/` 前面**：不然它会被那一条顺手接走，答一份模型设置
      // 回去——而屏幕上就会多出一句读不到索引进度的报错。
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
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

/** 计划树里数得出后代数的那一个节点。查不到走 `null`，摘要那边整块括号不印。 */
function lookupPlanNodeDescendantCount(id: string): number | null {
  return id === "p7" ? 3 : null;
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
        threadId={threadIdForFocus(FOCUS)}
        contextText={"【正在参考】\n- 设定卡 · 沈砚"}
        includeRecap
        nowTimeId="t3"
        lookupChapterName={lookupChapterName}
        lookupTimePointTitle={lookupTimePointTitle}
        lookupCardLabel={lookupCardLabel}
        lookupBeatTitle={lookupBeatTitle}
        lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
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

/**
 * 切到「过程」。~~打开「本轮明细」~~——那一块作者 2026-09-15 删了（D61）：这一轮带上的材料是「过程」第 1 步，每次读取
 * 读到的内容写在那一步底下。屏幕上只有一轮时用。
 */
function openRoundProcess() {
  fireEvent.click(screen.getByRole("tab", { name: /^过程 · / }));
}

/**
 * 发起一轮之前，**等**没存的写入真落盘了再发（145-FE）。
 *
 * 142-FE 的一次性探针量出来的：从前 `onFlushWrites` 是 `() => void`，`send` 调完它下一句就发——flush 还没
 * 落定，对话请求已经出去 1 条，工具读到的是改动之前的包。这一族把那条探针转正，再补上「没存上怎么办」
 * 「等的时候连点」「没东西可等时不许多等」三件。每一条都在自己头上写着它钉的是哪一个变异。
 *
 * `onFlushWrites` 在这里直接给：交回一个由测试决定什么时候落定的承诺，就是「有待写入」；交回 `undefined`
 * 就是「没东西可等」。整机那一头（会话的 `settleWrites` 真的等到正文那一笔 PUT 回来）在
 * `variants/VariantAWrite.test.tsx` 那一条里。
 */
describe("发起一轮之前，等写入真落盘了再发", () => {
  const box = () => screen.getByLabelText("对这一章说点什么");
  const sendButton = () => screen.getByRole("button", { name: "发送" });
  /** 真出到线上的那几次对话。空请求体那一发是探测，不算。 */
  const chats = (calls: Call[]) =>
    calls.filter((call) => call.url.includes("/agent/chat") && (call.init?.body ?? null) !== null);

  /** 一次由这条测试决定什么时候落定、落成什么的「等写入」。 */
  function heldFlush() {
    let settle: (landed: boolean) => void = () => {};
    const promise = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    return { promise, settle: (landed: boolean) => settle(landed) };
  }

  /** 让一段真计时器过去：够 runtime 把请求发出去——要是它会发的话。 */
  const pass = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

  async function ready() {
    await waitFor(() => expect(box()).toBeInTheDocument());
  }

  function ask(text: string) {
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.click(sendButton());
  }

  // H1：`send` 里调了 `onFlushWrites` 却不等它 → 落定之前那一句就出去了，这一条红。
  it("写入还没落定，一条对话请求都不发；落定之后才发，框这时才清空", async () => {
    const calls = stubBackend();
    const flush = heldFlush();
    renderThread({ onFlushWrites: () => flush.promise });
    await ready();

    ask("沈砚是谁？");
    await pass();
    expect(chats(calls)).toHaveLength(0);
    // 等的这一下屏幕上有反应：发送键说「正在保存…」、按不下去；字还在框里。
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(box()).toHaveValue("沈砚是谁？");

    await act(async () => {
      flush.settle(true);
    });
    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(box()).toHaveValue("");
  });

  // H2：flush 没存上照样发 → 这一条红。
  it("写入没存上：不发，字留在框里，框上面说为什么，旁边是那颗「重试保存」", async () => {
    const calls = stubBackend();
    const retryWrite = vi.fn();
    renderThread({ onFlushWrites: () => Promise.resolve(false), retryWrite });
    await ready();

    ask("沈砚是谁？");
    await pass();
    expect(chats(calls)).toHaveLength(0);
    expect(box()).toHaveValue("沈砚是谁？");
    expect(screen.getByText(UNSAVED_BEFORE_ASK)).toBeInTheDocument();
    // 和失败横条、退出拦截里是同一颗：同一个名字，按下去调的是同一个 `retryWrite`。
    fireEvent.click(screen.getByRole("button", { name: RETRY_SAVE_ACTION }));
    expect(retryWrite).toHaveBeenCalledTimes(1);
    // 发送键回来了——存好之后作者再按一次就行，不用重打一遍。
    expect(sendButton()).toBeEnabled();
  });

  // H2 的另一种样子：等的那个承诺 reject 了。
  it("等的那个承诺 reject 了，也算没存上：同样不发、字同样留着", async () => {
    const calls = stubBackend();
    renderThread({ onFlushWrites: () => Promise.reject(new Error("链断了")), retryWrite: vi.fn() });
    await ready();

    ask("沈砚是谁？");
    await pass();
    expect(chats(calls)).toHaveLength(0);
    expect(box()).toHaveValue("沈砚是谁？");
    expect(screen.getByText(UNSAVED_BEFORE_ASK)).toBeInTheDocument();
  });

  // H3：等的时候再点一次发送（按钮和回车两道闸一起拆），发出两条 → 这一条红。
  it("等的时候再点一次发送、再敲一次回车，最后也只发出一条", async () => {
    const calls = stubBackend();
    const flush = heldFlush();
    const onFlushWrites = vi.fn(() => flush.promise);
    renderThread({ onFlushWrites });
    await ready();

    ask("沈砚是谁？");
    await pass();
    fireEvent.click(screen.getByRole("button", { name: "正在保存…" }));
    fireEvent.keyDown(box(), { key: "Enter" });
    await pass();

    await act(async () => {
      flush.settle(true);
    });
    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    await pass();
    expect(chats(calls)).toHaveLength(1);
    expect(onFlushWrites).toHaveBeenCalledTimes(1);
  });

  // H4：没有待写入时也先等一拍（比如先 await 一个 setTimeout）→ 同步那一拍之后框还没空，这一条红。
  it("没有待写入时照旧当场发：同一拍里框就清空，从头到尾不出现「正在保存…」", async () => {
    stubBackend();
    const onFlushWrites = vi.fn(() => undefined);
    renderThread({ onFlushWrites });
    await ready();

    fireEvent.change(box(), { target: { value: "沈砚是谁？" } });
    fireEvent.click(sendButton());
    // 这里一个 await 都没有：点下去那一拍之后，框就已经空了。
    expect(box()).toHaveValue("");
    expect(screen.queryByRole("button", { name: "正在保存…" })).toBeNull();
    expect(onFlushWrites).toHaveBeenCalledTimes(1);
  });

  it("别处拟好的那句话遇上没存上：落回输入框，不丢", async () => {
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    renderThread({
      pendingAsk: { id: 7, threadId: threadIdForFocus(FOCUS), text: "按新原文再出一版。", derivedFromItemId: null, direction: null, quote: null },
      onPendingAskSent,
      onFlushWrites: () => Promise.resolve(false),
    });

    await waitFor(() => expect(box()).toHaveValue("按新原文再出一版。"));
    await pass();
    expect(chats(calls)).toHaveLength(0);
    // 上层那一份照旧清掉了——框就是它现在唯一在的地方。
    expect(onPendingAskSent).toHaveBeenCalledTimes(1);
    expect(screen.getByText(UNSAVED_BEFORE_ASK)).toBeInTheDocument();
  });
});

describe("焦点始终钉住可见", () => {
  beforeEach(() => stubBackend());

  /**
   * ~~任何时候都说得出这条脉络钉在哪~~——「本条脉络钉在：X」那个横幅作者 2026-09-14 点名删了：它说的
   * 永远是光标所在那一章（~~`activeThreadFor` 只认章 id 对得上的钉子~~——2026-09-16 起钉子不带章了），
   * 正文抬头上已经写着。留下的是另一半：钉住了就有输入框；再断一句横幅不回来。
   */
  it("钉住了就能说话；「本条脉络钉在：」那个横幅不在了", async () => {
    renderThread();
    expect(screen.queryByText(/本条脉络钉在/)).toBeNull();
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

  it("切到「过程」：第 1 步是这一轮带上的材料，清单原文在它底下；读设定卡那一步底下是它读到的内容（D61）", async () => {
    stubBackend();
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("沈砚是谁？");
    await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());

    // 还在「回复」页：清单和读到的内容都不在屏幕上——「过程」要切过去才看得到。
    expect(screen.queryByText(/【正在参考】/)).not.toBeInTheDocument();
    // 原始参数任何时候都不上屏（原来的「本轮明细」印原样 JSON，删了）。
    expect(screen.queryByText(/"title_or_id"/)).not.toBeInTheDocument();

    openRoundProcess();

    const context = document.querySelector<HTMLElement>('li[data-step-kind="context"]');
    if (context === null) throw new Error("「过程」里没有带上的材料那一步");
    expect(within(context).getByText("带上了这一轮的材料")).toBeInTheDocument();
    expect(within(context).getByText(/【正在参考】.*设定卡 · 沈砚/)).toBeInTheDocument();
    // 英文原名不上屏，只在那一步的提示里（作者 2026-09-09 实测第 11 条）。
    expect(screen.queryByText("read_card")).not.toBeInTheDocument();
    expect(screen.queryByText(/"title_or_id"/)).not.toBeInTheDocument();
    // 读到的内容写在读设定卡那一步底下：回答在「回复」那一页，这一页上只有这一处。
    expect(screen.getAllByText(/少年剑客/)).toHaveLength(1);
    const read = screen.getByText(/少年剑客/).closest("li");
    expect(read?.querySelector("[data-step-description]")?.textContent).toBe("少年剑客");
    expect(read?.querySelector('[title="read_card"]')).not.toBeNull();
  });
});

describe("别处拟好的那句话进这条脉络", () => {
  /** 「使用新版重做」拟的就是这个形状：带着**某一章**现在的原文。 */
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
    renderThread({ pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT, derivedFromItemId: null, direction: null, quote: null }, onPendingAskSent });

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    await settle();
    expect(chats(calls)).toHaveLength(1);
    expect(onPendingAskSent).toHaveBeenCalledTimes(1);
    // 作者看得见它进来了——不是背地里发掉的。
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument();
  });

  /*
    ~~「新的一轮开始时报一次「一轮的边界」，挂载那一刻不报」~~：`onRoundStart` 那个口子 10-15 拿掉了（作者：「live mode不自动跳转，只要用户不点击，
    永远停留在第一条」——live 那台状态机不再有「作者接管了本轮」那道闸要它放开）。
  */
  it("「在此基础上继续修改」那句话，把「基于哪一条」一路带到请求体里", async () => {
    /*
      **判据落在真发出去的请求体上，不落在界面上。** 这条路少了那一格不会报错：这一轮
      照样发得出去、照样有回答、照样落库，只是后端记不下「由哪一版改出」——两版并排、
      互指、胶囊切版本从此全线哑掉，而屏幕上一切如常。

      也顺手钉住**紧接着的下一轮不许还带着它**：那一格活在一个跨渲染的引用上
      （`params`），忘了清就会把后面每一轮普通提问都记成「基于那一条改的」。
    */
    const calls = stubBackend();
    renderThread({
      pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT, derivedFromItemId: "item-7", direction: null, quote: null },
    });

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    const first = JSON.parse(String(chats(calls)[0].init?.body));
    expect(first.forwardedProps.derivedFromItemId).toBe("item-7");

    // 接着从输入框问一句普通的：那一格必须已经清掉。带 `null` 也不行——服务端按
    // 「键在不在」判，键在而值不是非空字符串就是 400（`backend/agent.py`）。
    const box = screen.getByLabelText("对这一章说点什么");
    fireEvent.change(box, { target: { value: "接着说说别的" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));

    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    expect(JSON.parse(String(chats(calls)[1].init?.body)).forwardedProps).not.toHaveProperty(
      "derivedFromItemId",
    );
  });

  it("点中的那个方向，一路带到请求体里", async () => {
    /*
      和「基于哪一条」同一条理由：少了这一格不报错——这一轮照样有回答、照样落库，只是
      模型不知道作者选了哪个方向，于是自己挑一个写全文，而屏幕上看不出差别。

      顺手钉住紧接着的下一轮不许还带着它：那一格活在一个跨渲染的引用上。
    */
    const calls = stubBackend();
    renderThread({
      pendingAsk: {
        id: 1,
        threadId: THIS_THREAD,
        text: "按「收在动作上」这个方向写",
        derivedFromItemId: null,
        direction: { kind: "offered", id: "d1" },
        quote: null,
      },
    });

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(JSON.parse(String(chats(calls)[0].init?.body)).forwardedProps.chosenDirectionId).toBe(
      "d1",
    );

    const box = screen.getByLabelText("对这一章说点什么");
    fireEvent.change(box, { target: { value: "接着说说别的" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    expect(JSON.parse(String(chats(calls)[1].init?.body)).forwardedProps).not.toHaveProperty(
      "chosenDirectionId",
    );
  });

  it("「其他：我自己说」那一句：消息就是作者写的那段原样，带 customDirection、不带 chosenDirectionId；下一轮不再带", async () => {
    const calls = stubBackend();
    const said = "别写心理了，\n让他把信直接烧掉。";
    renderThread({
      pendingAsk: { id: 1, threadId: THIS_THREAD, text: said, derivedFromItemId: null, direction: { kind: "custom" }, quote: null },
    });

    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    const body = JSON.parse(String(chats(calls)[0].init?.body)) as {
      forwardedProps: Record<string, unknown>;
      messages: { role: string; content: unknown }[];
    };
    expect(body.forwardedProps.customDirection).toBe(true);
    expect(body.forwardedProps).not.toHaveProperty("chosenDirectionId");
    expect([...body.messages].reverse().find((message) => message.role === "user")?.content).toBe(said);

    const box = screen.getByLabelText("对这一章说点什么");
    fireEvent.change(box, { target: { value: "接着说说别的" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    expect(JSON.parse(String(chats(calls)[1].init?.body)).forwardedProps).not.toHaveProperty("customDirection");
  });

  it("拟给另一章的那句话，这一格一个字都不发", async () => {
    /*
      这句话里带着「这一段现在是：<那一章的原文>」。发进这条脉络就是让 agent 照它
      读不到的东西作答——而两边都不会报错：屏幕上多出一轮，回答看着也像回答。

      留着不发不是丢掉：作者切回那一章时，那一格重挂，对得上了才交出去。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    renderThread({ pendingAsk: { id: 1, threadId: OTHER_THREAD, text: ASK_TEXT, derivedFromItemId: null, direction: null, quote: null }, onPendingAskSent });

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
      进去两次，`sentContexts` 也就按发送顺序压了两笔，从此每一轮「过程」第 1 步拿
      到的都是**别人那一轮**的清单——错位一格，且屏幕上看不出来。

      「出到线上恰好 1 条」这一条现在也断得住了，而且它断的是**另一件事**：
      `StrictMode` 下第一遍 commit 里发出去的 `runtime.thread.append` 会随那一遍一起
      被 runtime 丢掉，所以同步发等于一条都没发出去——这一格是这个功能唯一的入口
      （切页签 = 重挂 = 带着 `pendingAsk` 进来），一条都没发就是「使用新版重做」
      永远到不了模型，且屏幕上看不出来。靠的是 `CollabThread.tsx` 里那一拍
      推迟：发送推到那一遍拆解之后，活着的只剩第二遍排的那个定时器。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    const { onFlushWrites } = renderThread(
      { pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT, derivedFromItemId: null, direction: null, quote: null }, onPendingAskSent },
      (node) => <StrictMode>{node}</StrictMode>,
    );

    await settle();
    await settle();

    expect(onFlushWrites).toHaveBeenCalledTimes(1);
    expect(onPendingAskSent).toHaveBeenCalledTimes(1);
    // 前提：这一格确实在 `StrictMode` 里挂起来了，不是渲染成了空壳。~~认的是横幅上的章名~~
    // （横幅 2026-09-14 删了），改认输入框。
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument();
    // 恰好一条：不是两条（那是 `sentAskId` 那本账管的），也不是零条（零条曾经是
    // 这里的实况——第一遍那次 append 被 runtime 吞了，而账已经记上，没人补发）。
    expect(chats(calls)).toHaveLength(1);
  });

  it("点完立刻切走，这一发就不该再飞出去", async () => {
    /*
      推迟一拍换来的是一个「还没发出去的将来」，它必须跟着组件一起没。

      作者点「使用新版重做」的那一下正好就是切页签，而三格切走就卸掉——
      所以「点完立刻切走」不是刁难，是同一个动作再快一点。清理里不 `clearTimeout`
      的话，那一发照样飞出去，落在一个已经没人的界面上：`send` 头一件事就是
      `onFlushWrites`，它会替一个不在了的组件去催写入链。
    */
    const calls = stubBackend();
    const onPendingAskSent = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { unmount, onFlushWrites } = renderThread({
      pendingAsk: { id: 1, threadId: THIS_THREAD, text: ASK_TEXT, derivedFromItemId: null, direction: null, quote: null },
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
        derivedFromItemId: null, direction: null, quote: null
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
            threadId={threadIdForFocus(FOCUS)}
                contextText={"【正在参考】\n- 设定卡 · 沈砚"}
        includeRecap
            nowTimeId="t3"
            lookupChapterName={lookupChapterName}
            lookupTimePointTitle={lookupTimePointTitle}
            lookupCardLabel={lookupCardLabel}
            lookupBeatTitle={lookupBeatTitle}
            lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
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

/**
 * 协作栏换成原型 D 之后，一轮分两页（`CollabRound`）：「回复」是正文和提议卡，默认在这一页；「过程 · N 步」是思考与
 * 工具的步骤清单。这一族原来钉的是回合卡上折叠的思考块 / 工具块（段数、块标题、默认折叠）；那一套换成了页签，
 * 块标题与段数退场（D14），问的事留下来：发生序、相邻的思考算一步、过程不喧宾夺主、摘要句的接线。
 */
describe("一轮按发生顺序摊开：回复一页，过程一页", () => {
  async function runOneRound(middle: Record<string, unknown>[]) {
    stubBackend({ chat: roundStream(middle) });
    const view = renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("测试，调用所有工具");
    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
    return view;
  }

  const processTab = () => screen.getByRole("tab", { name: /^过程 · / });
  const openProcess = () => fireEvent.click(processTab());

  /** 「过程」里写着这句话的那一步。认的是作者读得到的字，不是下标。 */
  function stepOf(text: string): HTMLElement {
    const step = screen.getByText(text).closest("li");
    if (step === null) throw new Error(`「${text}」不在「过程」的某一步里`);
    return step;
  }

  /**
   * `after` 相对 `before` 多出来的那一段文字：两头没变的部分剪掉，剩下的就是差。反着再调一次拿到的是**少掉**的那一段。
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
   * 这一轮在屏幕上的全部文字。~~减去「展开本轮明细 · 工具 N」那一句~~——那一块删了（D61），剩下的字里没有再带
   * 工具条数的那一处（「过程 · N 步」数的是真上屏的步，被退回的那次不算）。
   */
  async function roundText(middle: Record<string, unknown>[]): Promise<string> {
    const { container } = await runOneRound(middle);
    return container.textContent ?? "";
  }

  /** 这几个节点按它们在 DOM 里的先后排，返回标签序。传进来的顺序不影响结果。 */
  function domOrder(labelled: readonly (readonly [string, HTMLElement])[]): string[] {
    return [...labelled]
      .sort(([, a], [, b]) =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 ? -1 : 1,
      )
      .map(([label]) => label);
  }

  it("判据 2 · 想 → 调工具 → 再想，是两步思考不是一步", async () => {
    // 合成一步就把「调工具之前想的」和「调完之后想的」抹成了一件事——而作者要看的恰恰是这两者的分别。
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...readChapterEvents(),
      ...reasoningEvents("rm2", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    expect(processTab()).toHaveTextContent("过程 · 4 步");
    openProcess();
    expect(screen.getAllByText("想了想")).toHaveLength(2);
    expect(stepOf("先看看第三章写到哪了")).not.toBe(stepOf("看完了，这一章缺一个转折"));
  });

  it("判据 2-bis · 相邻的思考并成一步，被工具隔开的另起一步（D14）", async () => {
    // 模型连着吐的两小段本来就是一次想，拆成两步只是两次同样的阅读；隔着一次工具调用的那一段是另一件事。
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...reasoningEvents("rm2", "顺便看看段落数"),
      ...readChapterEvents(),
      ...reasoningEvents("rm3", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    expect(processTab()).toHaveTextContent("过程 · 4 步");
    openProcess();
    expect(screen.getAllByText("想了想")).toHaveLength(2);
    const merged = stepOf("先看看第三章写到哪了");
    expect(stepOf("顺便看看段落数")).toBe(merged);
    expect(
      domOrder([
        ["隔着工具的那一步", stepOf("看完了，这一章缺一个转折")],
        ["并起来的那两段", merged],
      ]),
    ).toEqual(["并起来的那两段", "隔着工具的那一步"]);
  });

  it("判据 3 · 过程不喧宾夺主：默认在「回复」，思考和工具要切到「过程」才在屏幕上", async () => {
    await runOneRound([
      ...reasoningEvents("rm1", "先看看第三章写到哪了"),
      ...reasoningEvents("rm2", "顺便看看段落数"),
      ...readChapterEvents(),
      ...reasoningEvents("rm3", "看完了，这一章缺一个转折"),
      ...answerEvents(),
    ]);

    expect(screen.getByRole("tab", { name: "回复" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
    expect(screen.queryByText("先看看第三章写到哪了")).not.toBeInTheDocument();
    expect(screen.queryByText("看完了，这一章缺一个转折")).not.toBeInTheDocument();
    expect(screen.queryByText("读取 第三章 · 雨夜 第 6–105 段")).not.toBeInTheDocument();
    // 也不能藏得没有痕迹：页签上写着这一轮有几步。
    expect(processTab()).toHaveTextContent("过程 · 4 步");

    openProcess();
    expect(screen.getByText("先看看第三章写到哪了")).toBeInTheDocument();
    expect(screen.getByText("看完了，这一章缺一个转折")).toBeInTheDocument();
    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
  });

  it("工具一次一步：连着调的两次、隔着正文的那一次，各是一步，按发生序（D14）", async () => {
    await runOneRound([
      ...readChapterEvents(),
      ...searchTextEvents(),
      ...answerEvents(),
      ...readTimelineEvents(),
    ]);
    await waitFor(() => expect(processTab()).toHaveTextContent("过程 · 4 步"));

    openProcess();
    const read = stepOf("读取 第三章 · 雨夜 第 6–105 段");
    const timeline = stepOf("读取时间点 · 青绫抵司");
    const steps = [...document.querySelectorAll<HTMLElement>("li[data-step]")];
    expect(steps).toHaveLength(3);
    const search = steps.find((step) => step !== read && step !== timeline);
    if (search === undefined) throw new Error("搜索那一步不在「过程」里");
    expect(
      domOrder([
        ["隔着正文的那一次", timeline],
        ["第二次", search],
        ["第一次", read],
      ]),
    ).toEqual(["第一次", "第二次", "隔着正文的那一次"]);
  });

  it("工具那一步出摘要句，不是把 args 的 JSON 摊在脸上", async () => {
    // 摘要来自既有的 `toolSummary`，这一条钉的是**接线**：解析后的 args 真的递了进去，0 起半开 → 1 起闭区间那一次
    // 换算真的发生了。
    await runOneRound([...readChapterEvents(), ...answerEvents()]);
    openProcess();

    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
    // 原始参数不上屏（D61）。
    expect(screen.queryByText(/paragraph_start/)).not.toBeInTheDocument();
  });

  it("时刻摘要出的是标题，一路传到那一步的是那张查表", async () => {
    // **钉的是接线**：`lookupTimePointTitle` 要穿过 `CollabThread` → `CollabRound` → 那一步；中间任何一层少传一个、
    // 或者顺手给个 `() => null`，屏幕上照样会有一句「读取时间点 · t3」——看着完全正常，只是 id 永远不再变成标题。
    await runOneRound([...readTimelineEvents(), ...answerEvents()]);
    openProcess();

    expect(screen.getByText("读取时间点 · 青绫抵司")).toBeInTheDocument();
    expect(screen.queryByText(/读取时间点 · t3/)).not.toBeInTheDocument();
    expect(screen.queryByText(/"at"/)).not.toBeInTheDocument();
  });

  it("模型写的 `now` 不许原样印给作者 —— 屏幕上是此刻那一刻的标题", async () => {
    // 同一个理由：`nowTimeId` 少传一层，没有此刻时 `now` 等价于 `origin`，每一次都印成「初始」——看着最正常的那种错。
    await runOneRound([...readTimelineNowEvents(), ...answerEvents()]);
    openProcess();

    expect(screen.getByText("读取时间点 · 青绫抵司")).toBeInTheDocument();
    expect(screen.queryByText(/读取时间点 · now/)).not.toBeInTheDocument();
    expect(screen.queryByText("读取时间点 · 初始")).not.toBeInTheDocument();
  });

  it("被后端退回的那次调用，屏幕上一个字都没有", async () => {
    // 作者原话：「失败的工具调用不应该汇报到前台，静默发回让AI重新提就好了。」
    //
    // 钉法：**同一轮跑两遍比差**。一遍中间什么都不发生，一遍中间是那次被退回的提议；两次屏幕上的文字之差必须是
    // **空的**——它连「过程」页签都不该长出来。
    const without = await roundText([...answerEvents()]);
    // 两棵树不能同时挂在 document 上，否则 `screen` 分不清取到的是哪一遍的。
    cleanup();
    const withCall = await roundText([...rejectedProposalEvents(), ...answerEvents()]);

    expect(textDelta(without, withCall)).toBe("");
    expect(textDelta(withCall, without)).toBe("");
    expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
    expect(screen.queryByText(/在「初始」/)).not.toBeInTheDocument();
    expect(screen.queryByText(/提议改描述/)).not.toBeInTheDocument();
  });

  /**
   * 作者 2026-09-09 实测：「前端显示工具调用时应渲染对应工具中文名，并且更人性化显示」。他看见的是
   * `read_plan_node` 这种后端函数名。「过程」那一步写人话（摘要句，认不出来时是中文名）；英文原名只在那一步的提示
   * （`title`）里（D61）。名字齐不齐由 `toolNames.test.ts` 拿合同去数。
   */
  it("工具那一步写人话，英文函数名不上屏", async () => {
    await runOneRound([...readChapterEvents(), ...answerEvents()]);
    openProcess();

    expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
    expect(screen.queryByText(/read_chapter/)).not.toBeInTheDocument();
  });

  it("未登记的工具只显示名字，不编一句后半句", async () => {
    // 编一句通用话比留空更糟——它看起来像知道。中文名那张表同一条规矩：表里没有的原样退回英文名。
    await runOneRound([
      { type: "TOOL_CALL_START", toolCallId: "tc9", toolCallName: "some_new_tool" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc9", delta: '{"whatever":1}' },
      { type: "TOOL_CALL_END", toolCallId: "tc9" },
      { type: "TOOL_CALL_RESULT", messageId: "tm9", toolCallId: "tc9", content: "{}" },
      ...answerEvents(),
    ]);
    openProcess();

    // 那一行：只有工具名——兜底句一旦被编出来，它就挂在这一行后面。
    const step = stepOf("some_new_tool");
    expect(screen.getByText("some_new_tool").textContent).toBe("some_new_tool");
    // 底下原样印它的返回，不藏（D61）；序号是 2：第 1 步是这一轮带上的材料。
    const glyph = step.querySelector('[aria-hidden="true"]')?.textContent ?? "";
    const description = step.querySelector("[data-step-description]")?.textContent ?? "";
    expect(description).toBe("{}");
    expect(step.textContent).toBe(`2${glyph}some_new_tool{}`);
  });

  it("三种段一律按发生序：回复里的正文按序，过程里的思考与工具按序", async () => {
    // 顺序本身就是要给作者看的那条信息：先想了什么才去调工具、调完才写的这一句。每个元素都用屏幕上读得到的字认。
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
    // `runOneRound` 等到的是中间那句正文，它后面还有两段没落地。带上的材料 + 四步。
    await waitFor(() => expect(processTab()).toHaveTextContent("过程 · 5 步"));

    expect(
      domOrder([
        ["正文二", screen.getByText("我看了第三章……")],
        ["正文一", screen.getByText("我先翻一下第三章。")],
      ]),
    ).toEqual(["正文一", "正文二"]);

    openProcess();
    const thinkingOne = stepOf("先看看第三章写到哪了");
    expect(stepOf("顺便想想要不要搜一下")).toBe(thinkingOne);
    const toolOne = stepOf("读取 第三章 · 雨夜 第 6–105 段");
    const toolTwo = [...document.querySelectorAll<HTMLElement>("li[data-step]")].find(
      (step) => step !== toolOne,
    );
    if (toolTwo === undefined) throw new Error("搜索那一步不在「过程」里");
    expect(
      domOrder([
        ["思考二", stepOf("搜完了，转折点在这儿")],
        ["工具二", toolTwo],
        ["思考一", thinkingOne],
        ["工具一", toolOne],
      ]),
    ).toEqual(["思考一", "工具一", "工具二", "思考二"]);
  });

  it("判据 C-1 · agent 那一侧的字过 markdown，作者自己那句原样照旧", async () => {
    // **接线守卫。** 两侧用同一串标记：agent 那边星号被吃掉、字进了 `<strong>`；作者那边星号原样留着——那是他
    // 打进去的字，不是我们的输出。
    stubBackend({
      chat: roundStream([
        { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
        {
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "am1",
          delta: "改的是 **浆色** 那一句。",
        },
        { type: "TEXT_MESSAGE_END", messageId: "am1" },
      ]),
    });
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("帮我看看 **浆色** 那一句。");

    await waitFor(() => expect(screen.getByText("浆色")).toBeInTheDocument());
    expect(screen.getByText("浆色").tagName).toBe("STRONG");
    expect(screen.getByText("帮我看看 **浆色** 那一句。")).toBeInTheDocument();
  });

  it("判据 C-1-bis · 思考正文也过 markdown", async () => {
    // 同一段字在回答里渲染、在思考里不渲染，就等于换个位置换个长相。
    await runOneRound([
      ...reasoningEvents("rm1", "先确认 `read_chapter` 拿到了哪一段"),
      ...answerEvents(),
    ]);
    openProcess();

    expect(screen.getByText("read_chapter").tagName).toBe("CODE");
  });
});

// ~~判据 D · 单轮卡片可收起~~——作者 2026-09-14 确认去掉「收起这一轮」（D10），在一堆轮里找某一轮交给导航条。
// 那一族三条（默认展开、收起留问句、和本轮明细各管各的）随按钮一起删了；「没有这颗按钮」由 `CollabRound.test.tsx` 守。

describe("「参考了」跟着回答一起出现", () => {
  /*
    作者 2026-09-11 画的那一屏：回答底下跟着一块「根据：」，列出这一轮真的读过的东西。D11 换成原型 D 的「参考了」
    一排标签，**口径不变、缺省可见**。这个 describe 钉的是那一排在屏幕上的行为——出不出现、列进去的是哪几条；
    行怎么遣词由 `toolSummary.test.ts` 管。
  */

  async function runRound(middle: Record<string, unknown>[]) {
    stubBackend({ chat: roundStream(middle) });
    const view = renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("这一章和前面对得上吗？");
    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
    return view;
  }

  /** 一次读工具。`found` 缺省给 `true`——查不到的那一支由调用方显式传 `false`。 */
  function readEvents(
    seq: string,
    name: string,
    args: Record<string, unknown>,
    found = true,
  ): Record<string, unknown>[] {
    return [
      { type: "TOOL_CALL_START", toolCallId: `bt${seq}`, toolCallName: name },
      { type: "TOOL_CALL_ARGS", toolCallId: `bt${seq}`, delta: JSON.stringify(args) },
      { type: "TOOL_CALL_END", toolCallId: `bt${seq}` },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `bm${seq}`,
        toolCallId: `bt${seq}`,
        content: JSON.stringify({ found }),
      },
    ];
  }

  /**
   * 「参考了」那一排标签上的字；整排不在屏幕上就是 `null`。分开「没有这一排」和「有这一排但是空的」：后者是
   * **不许出现**的形态（空抬头等于说「这一轮有出处，只是没列」）。
   */
  function sourcesText(): string[] | null {
    const label = screen.queryByText("参考了");
    if (label === null) return null;
    const row = label.parentElement;
    if (row === null) throw new Error("「参考了」没挂在一排标签上");
    return within(row)
      .queryAllByRole("button")
      .map((button) => button.textContent ?? "");
  }

  it("**缺省就看得见 —— 不用点开任何东西**", async () => {
    // 一句「这一章和前面对不上」，如果作者得再点一下才知道它是照着哪几段说的，那句话在被点开之前就只是个断言。
    await runRound([
      ...readEvents("1", "read_chapter", {
        chapter_id: "c3",
        paragraph_start: 5,
        paragraph_end: 105,
      }),
      ...answerEvents(),
    ]);

    // 一下都没点：还在「回复」页，「过程」没切过去。
    expect(screen.getByRole("tab", { name: "回复" })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector('li[data-step-kind="context"]')).toBeNull();
    expect(sourcesText()).toEqual(["第三章 · 雨夜 · 第 6–105 段"]);
  });

  it("一样都没读的时候整排不出现 —— 不画一个空的「参考了」", async () => {
    await runRound([...answerEvents()]);
    expect(sourcesText()).toBeNull();
  });

  it("读了、但一样都没查着 —— 整排照样不出现，那次尝试留在「过程」里", async () => {
    // 出现条件是「有没有读到手的东西」，不是「有没有调过工具」。
    await runRound([
      ...readEvents("1", "read_card", { id: "k9" }, false),
      ...answerEvents(),
    ]);
    expect(sourcesText()).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^过程 · / }));
    const tried = document.querySelector<HTMLElement>("li[data-step]");
    expect(tried?.textContent).toContain("没找到");
  });

  it("**查不到的那一次不进「参考了」，可它照旧留在「过程」里**", async () => {
    await runRound([
      ...readEvents("1", "read_card", { id: "k9" }, false),
      ...readEvents("2", "read_chapter", { chapter_id: "c3" }),
      ...answerEvents(),
    ]);

    expect(sourcesText()).toEqual(["第三章 · 雨夜"]);
    openRoundProcess();
    expect(document.querySelectorAll("li[data-step]")).toHaveLength(2);
  });

  it("同一处读两遍只说一遍，两处读到的各留各的", async () => {
    await runRound([
      ...readEvents("1", "read_chapter", { chapter_id: "c3" }),
      ...readEvents("2", "read_timeline", { at: "t3" }),
      ...readEvents("3", "read_chapter", { chapter_id: "c3" }),
      ...answerEvents(),
    ]);
    expect(sourcesText()).toEqual(["第三章 · 雨夜", "时间轴 · 在「青绫抵司」"]);
  });

  it("提议不进「参考了」—— 一条提议是这一轮的产物，不是它的出处", async () => {
    await runRound([
      ...readEvents("1", "read_chapter", { chapter_id: "c3" }),
      ...readEvents("2", "propose_text_change", {
        chapter_id: "c3",
        anchored_text: "自斟自饮",
        new_text: "他没有碰那只杯子。",
        rationale: "第三章说过他不会喝酒",
      }),
      ...answerEvents(),
    ]);
    expect(sourcesText()).toEqual(["第三章 · 雨夜"]);
  });

  it("点一个标签：切到「过程」，标出那一步", async () => {
    await runRound([
      ...readEvents("1", "read_chapter", { chapter_id: "c3" }),
      ...readEvents("2", "read_timeline", { at: "t3" }),
      ...answerEvents(),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "时间轴 · 在「青绫抵司」" }));
    expect(screen.getByRole("tab", { name: /^过程 · / })).toHaveAttribute("aria-selected", "true");
    expect(document.querySelector('[aria-current="step"]')).toHaveTextContent("读取时间点 · 青绫抵司");
  });
});

/**
 * 某一轮没回上来（D15）：那一轮「回复」里写「无响应」、服务端给的那句话和能做的事，旁边一颗「重试」；点「重试」
 * 就把这一轮的问句再发一次，新起一轮。
 *
 * 这一族钉的是**这一头的两条接线**，长相在 `CollabRound.test.tsx`：
 *
 * - 失败挂在**最后一轮**上——不是第一轮、不是对话区底下另挂一张；
 * - 「重试」走的是**同一个 `send`**：先等写入落定（`onFlushWrites` 多调一次），不是直接 `runtime.thread.append`。
 */
describe("失败交给最后一轮；「重试」走同一个 send", () => {
  const TIMEOUT = "模型那边超时了";
  const box = () => screen.getByLabelText("对这一章说点什么");
  const chats = (calls: Call[]) =>
    calls.filter((call) => call.url.includes("/agent/chat") && (call.init?.body ?? null) !== null);

  /**
   * 一轮失败时库里漏出一个没人接的 rejection：`@assistant-ui/core` 的 `ThreadRuntime.append`
   * （`node_modules/@assistant-ui/core/dist/runtime/api/thread-runtime.js:144-149`）在一个没人接的 `.catch` 里把运行的
   * 错误又抛了一遍，交回给我们的是 `void`，`send` 接不到。界面上的失败照常由 `onError` 画出来，作者看不见它；在浏览器
   * 里是控制台一条「Uncaught (in promise)」。换成断网、流里一条 `RUN_ERROR` 也一样漏。不归这一块（B2 不动
   * runtime），报给了 CONTROL。
   *
   * 这里只把**那一条**接住并数清楚，别的原样交还给 vitest：多一条、少一条都红。库哪天修好了，这里数到 0 就红——
   * 那时把这一段删掉。
   */
  function absorbRunRejection(expected = `HTTP 500: ${JSON.stringify({ detail: TIMEOUT })}`) {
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

  /** 漏出来的恰好是一条：等它到，再放空一拍看没有第二条。 */
  async function expectOneLeak(absorbed: readonly unknown[]) {
    await waitFor(() => expect(absorbed).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(absorbed).toHaveLength(1);
  }

  /** 按次数答：第 n 次对话在 `failing` 里就答 500（`classifyChatFailure` 归成不停用这一格的那一种），否则答一整轮。 */
  function answers(failing: readonly number[]): (threadId: string) => Response {
    let count = 0;
    return (threadId) => {
      count += 1;
      return failing.includes(count) ? json(500, { detail: TIMEOUT }) : oneRoundStream(threadId);
    };
  }

  it("失败挂在最后那一轮上：「请求失败」+ 服务端那句话 + 「重试」", async () => {
    const leak = absorbRunRejection();
    try {
      stubBackend({ chat: answers([2]) });
      renderThread();
      await waitFor(() => expect(box()).toBeInTheDocument());
      await send("沈砚是谁？");
      await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());
      await send("那程录事呢？");

      await waitFor(() => expect(screen.getByText("请求失败")).toBeInTheDocument());
      const failed = screen.getByText("请求失败").closest("article");
      if (failed === null) throw new Error("「请求失败」没挂在某一轮上");
      expect(failed.getAttribute("data-round-index")).toBe("1");
      expect(within(failed).getByText("那程录事呢？")).toBeInTheDocument();
      expect(within(failed).getByText(TIMEOUT)).toBeInTheDocument();
      expect(within(failed).getByRole("button", { name: "重试" })).toBeInTheDocument();
      // 只有这一处：对话区底下不再另挂一张。
      expect(screen.getAllByText(TIMEOUT)).toHaveLength(1);
      await expectOneLeak(leak.absorbed);
    } finally {
      leak.restore();
    }
  });

  it("「重试」把这一轮的问句再发一次：先等写入落定，新起一轮", async () => {
    const leak = absorbRunRejection();
    try {
      const calls = stubBackend({ chat: answers([1]) });
      const { onFlushWrites } = renderThread();
      await waitFor(() => expect(box()).toBeInTheDocument());
      await send("沈砚是谁？");
      await waitFor(() => expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument());
      expect(onFlushWrites).toHaveBeenCalledTimes(1);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "重试" }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());
      // 走的是 `send`：发之前又等了一次写入。直接 `runtime.thread.append` 的话这里还是 1。
      expect(onFlushWrites).toHaveBeenCalledTimes(2);
      expect(chats(calls)).toHaveLength(2);
      // 新起一轮：问句在屏幕上两处（失败那一轮、重试这一轮）。~~失败清掉了~~：失败那一轮照样带着它那一句「无响应」（EXP-BATCH3 单 13 · U5：
      // 下一轮一发就清掉，截断的半句看着像说完了），只是不再摆「重试」（重试的是最后一轮）；重试这一轮好好说完，底下没有那一块。
      expect(screen.getAllByText("沈砚是谁？")).toHaveLength(2);
      expect(screen.getAllByText("请求失败")).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "重试" })).not.toBeInTheDocument();
      const failedRound = screen.getByText("请求失败").closest("article");
      expect(failedRound?.textContent ?? "").not.toContain("沈砚是少年剑客。");
      await expectOneLeak(leak.absorbed);
    } finally {
      leak.restore();
    }
  });

  /**
   * 一轮的另一头：**这一轮整个结束了**就报一次 `onRoundEnd`（作者 2026-10-11：「全部都生成结束，生成完成后，自动跳转回第一条等待用户审批」）。
   * live 拿它收掉「轮播中」、跳回第一条待处理的。**流完、停掉、出错都算**（CONTROL 10-11），每一种只报一次；挂载那一刻不报。
   *
   * 这一格没有「停止」按钮（发送键回答时是禁用的，见 `Composer` 那一段），「停掉」在这里就是流断在半路——连接断了、后端停了。
   */
  describe("一轮结束时报一次（`onRoundEnd`）", () => {
    /** 开了头、流了一段字，然后断掉（不到 `RUN_FINISHED`）。 */
    function brokenStream(threadId: string): Response {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const line = (event: Record<string, unknown>) =>
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          line({ type: "RUN_STARTED", threadId, runId: "r1" });
          line({ type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" });
          line({ type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "我先看看第三章" });
          setTimeout(() => controller.error(new Error(BROKEN)), 20);
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    const BROKEN = "连接断了";
    /** 放空一拍：该报的都报了，再看有没有多报。 */
    const tick = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

    /** 第二轮换一份 id（同一个 `messageId` 的回答会并进第一轮那一条，屏幕上看不出第二轮答了）。 */
    function secondRound(threadId: string): Response {
      return sse([
        { type: "RUN_STARTED", threadId, runId: "r2" },
        { type: "TEXT_MESSAGE_START", messageId: "am2", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "am2", delta: "程录事管着库房。" },
        { type: "TEXT_MESSAGE_END", messageId: "am2" },
        { type: "RUN_FINISHED", threadId, runId: "r2" },
      ]);
    }

    it("流完：报一次；挂载那一刻不报；下一轮流完再报一次", async () => {
      let rounds = 0;
      stubBackend({ chat: (threadId) => (++rounds === 1 ? oneRoundStream(threadId) : secondRound(threadId)) });
      const onRoundEnd = vi.fn();
      renderThread({ onRoundEnd });
      await waitFor(() => expect(box()).toBeInTheDocument());
      await tick();
      expect(onRoundEnd).not.toHaveBeenCalled();

      await send("沈砚是谁？");
      await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());
      // 变异点：只认「在跑 → 停了」——这一份假流一拍到底，`isRunning` 在订阅里一次都不是真，这里一次都等不到（`answeredAfter` 那一句）。
      await waitFor(() => expect(onRoundEnd).toHaveBeenCalledTimes(1));
      await tick();
      expect(onRoundEnd).toHaveBeenCalledTimes(1);

      await send("那程录事呢？");
      await waitFor(() => expect(screen.getByText("程录事管着库房。")).toBeInTheDocument());
      await waitFor(() => expect(onRoundEnd).toHaveBeenCalledTimes(2));
    });

    it("流断在半路（停掉）：也报，只报一次", async () => {
      const leak = absorbRunRejection(BROKEN);
      try {
        stubBackend({ chat: brokenStream });
        const onRoundEnd = vi.fn();
        renderThread({ onRoundEnd });
        await waitFor(() => expect(box()).toBeInTheDocument());

        await send("沈砚是谁？");
        await waitFor(() => expect(screen.getByText("请求失败")).toBeInTheDocument());
        await waitFor(() => expect(onRoundEnd).toHaveBeenCalledTimes(1));
        // 「停了」和「这一轮没有说完」两下都会来，谁先到算谁，第二下不再报。
        await tick();
        expect(onRoundEnd).toHaveBeenCalledTimes(1);
      } finally {
        leak.restore();
      }
    });

    it("请求一上来就失败（runtime 一次都没进「在跑」）：也报一次", async () => {
      const leak = absorbRunRejection();
      try {
        stubBackend({ chat: answers([1]) });
        const onRoundEnd = vi.fn();
        renderThread({ onRoundEnd });
        await waitFor(() => expect(box()).toBeInTheDocument());

        await send("沈砚是谁？");
        await waitFor(() => expect(screen.getByText("请求失败")).toBeInTheDocument());
        /*
          变异点：`setFailure` 里不报结束**并且**结束只认「在跑 → 停了」（拿掉 `answeredAfter`），这里一次都等不到——「轮播中」就一直挂着。
          单拿掉前一样照样绿：失败那一轮 runtime 也挂一条 assistant 的回复，`answeredAfter` 先认出来了（两道是冗余的，见 `setFailure` 那一段）。
        */
        await waitFor(() => expect(onRoundEnd).toHaveBeenCalledTimes(1));
        await tick();
        expect(onRoundEnd).toHaveBeenCalledTimes(1);
        await expectOneLeak(leak.absorbed);
      } finally {
        leak.restore();
      }
    });
  });
});

/**
 * 每一轮顶上「第 N 轮 · 时间」（D16、D31）：库里的轮次用服务端给的时刻，本次发的用发送那一刻；号从这条对话的第一轮
 * 数起，库里的和本次的合在一起数。时间不在手上就只写第几轮——**不拿现在兜底**（B1 评审第 2 条）。
 */
describe("每一轮顶上的号与时间", () => {
  it("库里的接在前面、本次的接着数；库里的是服务端那一刻，本次的是发送那一刻", async () => {
    const fiveMinutesAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-old",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              toolCalls: [],
              assistantText: "上一次的回答",
              createdAt: fiveMinutesAgo,
            },
          ],
        }),
    });
    renderThread();
    // 轮次、时间各占一格（单子 order-fe-round-head-narrow），认第一段整段的字。
    await waitFor(() => expect(document.querySelector('[data-round-index="0"] [data-round-lead]')?.textContent).toBe("第 1 轮 · 5 分钟前"));

    await send("沈砚是谁？");
    await waitFor(() => expect(screen.getByText("沈砚是少年剑客。")).toBeInTheDocument());
    /*
      ~~`getByText("第 2 轮 · 刚刚")`~~：2026-10-01 起第一轮、以及焦点和上一轮不同的那一轮，号与时间中间多一格「这一轮钉在哪」
      （`data-round-focus`，`rounds.ts` 的 `showsFocusAt`）。这里库里那一轮没写焦点、本次发的这一轮带着送出去的那个焦点——
      算「和上一轮不同」，所以印。这一条问的仍是号与时间；印不印的规矩由 `rounds.test.ts` 和 `empty-book-collab.test.tsx` 问。
    */
    const head = document.querySelector('[data-round-index="1"] > div');
    expect(head?.textContent).toMatch(/^第 2 轮 · .+ · 刚刚$/);
    expect(head?.querySelector("[data-round-focus]")).not.toBeNull();
  });

  it("库里的那一轮没带时间：只写第几轮", async () => {
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-old",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              toolCalls: [],
              assistantText: "上一次的回答",
            },
          ],
        }),
    });
    renderThread();
    await waitFor(() => expect(screen.getByText("上一次问的")).toBeInTheDocument());
    expect(screen.getByText("第 1 轮")).toBeInTheDocument();
  });
});

/**
 * 快速跳转导航条的挂载与数据（B4，design §5.3、§5.4；D18、D25）。长相和键盘在 `JumpRail.test.tsx`，落点在
 * `roundTracking.test.ts`；这里只问这一格接得对不对：几轮才挂、历史开着不挂、提议状态从服务端读、版本涨了重读。
 */
describe("快速跳转导航条接进来", () => {
  /** 库里的 n 轮。`proposal` 给了就在第一轮里记一条提议（id 是它）。 */
  function storedRounds(count: number, proposal?: string) {
    return Array.from({ length: count }, (_, index) => ({
      id: `r-${index}`,
      userMessage: `第 ${index + 1} 次问的`,
      contextText: "清单",
      toolCalls:
        index === 0 && proposal !== undefined
          ? [
              {
                name: "propose_text_change",
                args: { chapter_id: "c3" },
                result: { message: "已记入清单第 1 条", item: { id: proposal, status: "pending" } },
              },
            ]
          : [],
      assistantText: `第 ${index + 1} 次的回答`,
    }));
  }

  const rail = () => screen.queryByRole("listbox", { name: "快速跳转" });

  it("两轮才挂；一轮不挂（D18）", async () => {
    stubBackend({ stored: () => json(200, { rounds: storedRounds(2) }) });
    const view = renderThread();
    await waitFor(() => expect(screen.getByText("第 2 次问的")).toBeInTheDocument());
    expect(rail()).not.toBeNull();
    expect(within(rail() as HTMLElement).getAllByRole("option")).toHaveLength(2);
    view.unmount();

    stubBackend({ stored: () => json(200, { rounds: storedRounds(1) }) });
    renderThread();
    await waitFor(() => expect(screen.getByText("第 1 次问的")).toBeInTheDocument());
    expect(rail()).toBeNull();
  });

  it("小卡上的「过程 · N 步」与那一轮页签上的同一个数：带上的材料也算一步（D61）", async () => {
    // 两处数的得是同一个数（`roundSteps`）。只数 `processSteps` 的话，没调工具、只带了清单的一轮在页签上是
    // 「过程 · 1 步」，小卡上却连「过程」都没有——点进去看得到的东西，小卡说没有。
    stubBackend({ stored: () => json(200, { rounds: storedRounds(2) }) });
    renderThread();
    await waitFor(() => expect(screen.getByText("第 2 次问的")).toBeInTheDocument());
    expect(screen.getAllByRole("tab", { name: "过程 · 1 步" })).toHaveLength(2);

    fireEvent.keyDown(rail() as HTMLElement, { key: "ArrowUp" });
    expect(screen.getByRole("button", { name: "过程 · 1 步" })).toBeInTheDocument();
  });

  it("历史开着（对话那一片藏着）不挂；「协作」折着（对话那一片卸了）也不挂", async () => {
    stubBackend({ stored: () => json(200, { rounds: storedRounds(3) }) });
    const view = renderThread({ transcriptHidden: true });
    await waitFor(() => expect(screen.getByText("第 3 次问的", { exact: true })).toBeInTheDocument());
    // 藏着也不许挂（D18）：挂着只是看不见的话，它照样在听滚动、在读提议状态。按 role 找默认跳过 `hidden`
    // 里的东西，所以这里把藏着的也算上，不然「挂着但藏起来」和「没挂」在这条测试里分不出来。
    expect(screen.queryByRole("listbox", { name: "快速跳转", hidden: true })).toBeNull();
    view.unmount();

    stubBackend({ stored: () => json(200, { rounds: storedRounds(3) }) });
    renderThread({ transcriptMounted: false });
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    expect(rail()).toBeNull();
  });

  it("琥珀点照服务端的条目状态画；`proposalVersion` 涨了就重读，作者采纳之后点跟着灭", async () => {
    const calls = stubBackend({ stored: () => json(200, { rounds: storedRounds(2, "item-9") }) });
    // 变更集与条目：由这条测试随时改那一条的状态。
    const state = { status: "pending" };
    const inner = vi.mocked(fetch);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.includes("/items")) {
          calls.push({ url, init });
          return json(200, [
            {
              id: "item-9",
              versionRootId: "item-9",
              versionNumber: 1,
              setId: "s1",
              position: 0,
              kind: "text.replace",
              target: { chapter_id: "c3", anchor: "雨停了" },
              payload: { text: "雨没有停" },
              rationale: "",
              base: { exists: true, chapter_id: "c3", text: "雨停了" },
              variantGroup: "g1",
              variantIndex: 1,
              editedByAuthor: false,
              status: state.status,
            },
          ]);
        }
        if (url.includes("/change-sets")) {
          calls.push({ url, init });
          return json(200, [
            { id: "s1", threadId: threadIdForFocus(FOCUS), roundId: "r-0", createdAt: "2026-09-15T00:00:00Z", status: "pending" },
          ]);
        }
        return inner(input, init);
      }),
    );
    const view = renderThread({ proposalVersion: 0 });
    const dot = () => within(rail() as HTMLElement).getAllByRole("option")[0].querySelector("[data-pending-dot]");
    await waitFor(() => expect(dot()).not.toBeNull());

    state.status = "adopted";
    const readsBefore = calls.filter((call) => call.url.includes("/items")).length;
    view.rerender(
      <CollabThread
        focus={FOCUS}
        threadId={threadIdForFocus(FOCUS)}
        contextText={"【正在参考】\n- 设定卡 · 沈砚"}
        includeRecap
        nowTimeId="t3"
        lookupChapterName={lookupChapterName}
        lookupTimePointTitle={lookupTimePointTitle}
        lookupCardLabel={lookupCardLabel}
        lookupBeatTitle={lookupBeatTitle}
        lookupPlanNodeDescendantCount={lookupPlanNodeDescendantCount}
        onFlushWrites={view.onFlushWrites}
        proposalVersion={1}
      />,
    );
    await waitFor(() => expect(dot()).toBeNull());
    expect(calls.filter((call) => call.url.includes("/items")).length).toBeGreaterThan(readsBefore);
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
    // 不是空白也不是报错：~~焦点照样钉在那儿~~（那个横幅 2026-09-14 删了）去配的那条路在。
    expect(screen.getByRole("button", { name: "前往设置" })).toBeInTheDocument();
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
    expect(screen.queryByRole("button", { name: "前往设置" })).not.toBeInTheDocument();
  });
});

describe("停用时有一条去得到设置的路", () => {
  /*
    ~~「去设置里配」直接打开项目设置框~~——作者 11-15「设置也做成全局页面吧」：换到设置页、落在「模型」那一类（`session.openSettingsAt("model")`）。这一格单挂、
    没有会话，问的是它要的那一下：落到「模型」、不带落到哪一节。设置页真落到模型、右边真是模型面板，在挂着整个主界面的 `disabled-notice.test.tsx` 守。
  */
  it("「前往设置」换到设置页，并落在「模型」那一类（不弹框）", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const openSettingsAt = vi.fn();
    sessionStub.current = { openSettingsAt };
    stubBackend({
      probe: () => json(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "前往设置" }));
    expect(openSettingsAt).toHaveBeenCalledWith("model", undefined);
    expect(screen.queryByRole("dialog")).toBeNull();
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
    const button = screen.getByRole("button", { name: "前往设置" });
    // 提示语不在按钮里面：按钮删掉，那句话照样在。
    expect(button).not.toContainElement(screen.getByText(MODEL_NOT_CONFIGURED_SENTENCE));
    expect(button.textContent).toBe("前往设置");
  });

  /*
    单 COPYSET（作者 11-25「都做」）：~~「去设置里配」~~ 不像常见软件的说法，同「窗口太小」那一句那颗一样叫「前往设置」；后端那句同步改成
    「……请前往设置重新选择」。停用的两种都问：屏幕上一个「去设置里配」都不许剩。
  */
  it.each([
    ["model_not_configured", STALE_MODEL_SENTENCE],
    ["model_unavailable", UNAVAILABLE_SENTENCE],
  ])("停用（%s）时那颗叫「前往设置」，屏幕上没有「去设置里配」", async (error, detail) => {
    stubBackend({ probe: () => json(503, { error, detail }) });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "前往设置" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "去设置里配" })).toBeNull();
    expect(document.body.textContent).not.toContain("去设置里配");
    expect(document.body.textContent).not.toContain("去设置里选");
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
    // ~~「以下 N 轮来自作品包里的协作记录。」~~ 作者 2026-09-16 第二轮验收点名删掉（B9-1）。
    // 反过来钉住：谁把这句话加回来，这一条就红。库里那几轮照旧要画出来（上面两句）。
    expect(screen.queryByText(/来自作品包里的协作记录/)).toBeNull();

    openRoundProcess();
    expect(screen.getByText("上一次的清单")).toBeInTheDocument();
    // 那一次搜索还在「过程」里；英文原名只在那一步的提示里（D61）。
    expect(document.querySelector('[title="search_text"]')).not.toBeNull();
  });

  it("历史没能读回来时照实说，不画成空脉络", async () => {
    stubBackend({ stored: () => json(500, { detail: "boom" }) });
    renderThread();

    await waitFor(() =>
      expect(screen.getByText("这条脉络的历史没能读回来")).toBeInTheDocument(),
    );
    // 「还没说过话」是另一句话，说错了作者会去找记录。
    expect(screen.queryByText("当前无协作记录")).not.toBeInTheDocument();
  });

  it("读不出来的那一轮明说，不画成一片空白", async () => {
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
    openRoundProcess();
    expect(screen.getByText("上一次的清单")).toBeInTheDocument();
    // 那一次搜索还在「过程」里；英文原名只在那一步的提示里（D61）。
    expect(document.querySelector('[title="search_text"]')).not.toBeNull();
  });

  it("404 才是真的还没说过话", async () => {
    stubBackend({ stored: () => json(404, { detail: "Not Found" }) });
    renderThread();
    // ~~「这条脉络还没有说过话。……」~~ 作者 2026-09-14：「太啰嗦」。
    await waitFor(() => expect(screen.getByText("当前无协作记录")).toBeInTheDocument());
  });
});

/**
 * 作者实测第 12 条：「当工具使用了 propose* 后，直接在下方渲染卡片显示变更清单」。
 *
 * 这一格问的是**这一头**：一次提议调用之后，那张卡有没有被叫出来、叫的是哪一条。
 * 卡片长什么样不在这里问——它是「变更清单」那一格的 `Item`，由创作页把两格接上
 * （`VariantAWrite` 的 `renderProposedItem`），说的话在 `ChangeListPanel.test.tsx`。
 *
 * 替身故意只印 id：这一格**该**知道的就只有一个 id。替身要是自己会画状态，
 * 「卡片是不是照着工具返回里那份快照画的」这个真正的错法就被替身盖住了。
 */
describe("提议之后，下面那张卡", () => {
  const CARD = (itemId: string) => <p>清单卡 · {itemId}</p>;

  /** 一次成功的 `propose_text_change`：后端回 `{message, item}`，`item` 是整条。 */
  const PROPOSED = JSON.stringify({
    message: "已记入清单第 1 条",
    item: {
      id: "item-9",
      setId: "set-1",
      position: 0,
      kind: "text.replace",
      target: { chapter_id: "c3", anchor: "雨停了" },
      payload: { text: "雨没有停" },
      rationale: "上一段刚说雨大",
      base: { text: "雨停了" },
      // 嵌在返回里的这一份**永远**是 `pending`（后端 `change_set.py` 的
      // `append_item` 写死的）。卡片照它画就会永远停在「待定」，所以这一层只准
      // 把 id 递上去——下面那条 `Object.keys` 的守卫在 `rounds.test.ts`。
      status: "pending",
    },
  });

  function proposalEvents(
    toolCallId: string,
    messageId: string,
    content: string,
  ): Record<string, unknown>[] {
    return [
      { type: "TOOL_CALL_START", toolCallId, toolCallName: "propose_text_change" },
      {
        type: "TOOL_CALL_ARGS",
        toolCallId,
        delta: '{"chapter_id":"c3","anchor":"雨停了","text":"雨没有停"}',
      },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "TOOL_CALL_RESULT", messageId, toolCallId, content },
    ];
  }

  /**
   * 判据 C2-1（这一头）· 活路径：这一轮刚提的那一笔，卡片当场在。
   *
   * **不点任何东西**就要看得见：卡在默认那一页「回复」里，不在「过程」页签里——画进过程，作者不切过去就
   * 一张也看不到，而作者要的正是「直接在下方」。
   */
  it("刚提的这一笔，不点任何东西就看得见那张卡", async () => {
    stubBackend({ chat: roundStream([...proposalEvents("tc9", "tm9", PROPOSED), ...answerEvents()]) });
    renderThread({ renderProposedItem: CARD });
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("把这一段改一改");

    await waitFor(() => expect(screen.getByText(/清单卡 · item-9/)).toBeInTheDocument());
    // 卡在「回复」这一页上；那一次调用在「过程」里照旧算一步（第 1 步是这一轮带上的材料，D61）。
    expect(screen.getByRole("tab", { name: "回复" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "过程 · 2 步" })).toBeInTheDocument();
  });

  /**
   * 判据 C2-2 · 读回来的那条路（`toolCalls` 兜出来的段流）：卡片同样在。
   *
   * 这一条是 `MUT_C2` 的靶子。少了 `storedToolTrace` 那一处，症状是**本次会话里
   * 卡片在、重开作品之后同一轮的卡片没了**——而屏幕上不会有任何报错。
   */
  it("重开作品之后，同一轮的卡片还在（toolCalls 兜出来的那条路）", async () => {
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-old",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              toolCalls: [
                {
                  name: "propose_text_change",
                  args: { chapter_id: "c3" },
                  result: JSON.parse(PROPOSED),
                },
              ],
              assistantText: "上一次的回答",
            },
          ],
        }),
    });
    renderThread({ renderProposedItem: CARD });

    await waitFor(() => expect(screen.getByText("上一次问的")).toBeInTheDocument());
    expect(screen.getByText(/清单卡 · item-9/)).toBeInTheDocument();
  });

  /** 判据 C2-2 · 另一条读回来的路：后端已经给了 `segments` 的那一份。 */
  it("重开作品之后，同一轮的卡片还在（后端给了 segments 的那条路）", async () => {
    stubBackend({
      stored: () =>
        json(200, {
          rounds: [
            {
              id: "r-old",
              userMessage: "上一次问的",
              contextText: "上一次的清单",
              segments: [
                {
                  kind: "tool",
                  name: "propose_text_change",
                  args: { chapter_id: "c3" },
                  result: JSON.parse(PROPOSED),
                },
                { kind: "text", text: "上一次的回答" },
              ],
            },
          ],
        }),
    });
    renderThread({ renderProposedItem: CARD });

    await waitFor(() => expect(screen.getByText("上一次问的")).toBeInTheDocument());
    expect(screen.getByText(/清单卡 · item-9/)).toBeInTheDocument();
  });

  /**
   * 没往清单里记东西的调用**不许**长出一张卡。
   *
   * 钉法照「被后端退回的那次调用」那条：同一轮跑两遍比差。要是判成了「凡是工具
   * 调用都画一张」，读一次设定卡也会在下面挂张卡——那张卡指的是一条根本不存在的
   * 条目，面板只会说「这一条已经不在清单上了」，而作者压根没提过任何东西。
   */
  it("读一次东西不会长出卡片", async () => {
    stubBackend({ chat: roundStream([...readChapterEvents(), ...answerEvents()]) });
    renderThread({ renderProposedItem: CARD });
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("看看第三章");

    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
    expect(screen.queryByText(/清单卡/)).not.toBeInTheDocument();
  });

  /**
   * 一轮里提了两笔就画两张。
   *
   * 合成一张卡等于把第二条提议吞掉，而屏幕上看不出少了什么——第一张卡看着完全正常。
   */
  it("一轮里提了两笔，两张卡各说各的", async () => {
    const second = JSON.stringify({
      message: "已记入清单第 2 条",
      item: { id: "item-10", status: "pending" },
    });
    stubBackend({
      chat: roundStream([
        ...proposalEvents("tc9", "tm9", PROPOSED),
        ...proposalEvents("tc10", "tm10", second),
        ...answerEvents(),
      ]),
    });
    renderThread({ renderProposedItem: CARD });
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("再提一笔");

    await waitFor(() => expect(screen.getByText(/清单卡 · item-9/)).toBeInTheDocument());
    expect(screen.getByText(/清单卡 · item-10/)).toBeInTheDocument();
  });

  /**
   * 不给这个回调也得照常画完整一轮 —— 历史那一格（`CollabHistory`）就是不给的。
   *
   * 那一格根本没有「采纳 / 放弃」可言（它读的是别的作品包里存下来的记录），
   * 硬把卡挂上去等于给一颗按不动的按钮。
   */
  it("不给回调时这一轮照常画完，只是没有卡", async () => {
    stubBackend({ chat: roundStream([...proposalEvents("tc9", "tm9", PROPOSED), ...answerEvents()]) });
    renderThread();
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
    await send("把这一段改一改");

    await waitFor(() => expect(screen.getByText("我看了第三章……")).toBeInTheDocument());
    expect(screen.getByRole("tab", { name: "过程 · 2 步" })).toBeInTheDocument();
    expect(screen.queryByText(/清单卡/)).not.toBeInTheDocument();
  });
});

/**
 * Enter 送出，Shift+Enter 换行。
 *
 * **这一条是调度的决定，不是作者点的名。** 作者 2026-09-10 只说了一句「把这个改成
 * 在正文底栏浮动吧，就像 codex 那样」——他要的是位置。codex 那个框按 Enter 就送，
 * 搬形状的时候顺手把键位也一起搬了；写在这里是为了下次有人问「作者什么时候要过
 * 这个」的时候，答案不用靠猜。
 *
 * 三面一起钉，因为它们是同一个判断的三面：
 *
 * - Enter 送出并清空；
 * - Shift+Enter 只换行，一个字都不发；
 * - 送不出去的时候（空框、正在回答）Enter 什么也不做——**和发送按钮 `disabled` 读
 *   的是同一个判断**。两处各写一份迟早会分家：按钮灰着、Enter 还能发。
 *
 * 外加一件在中文书稿里躲不掉的：**输入法正在拼字的那一下不算**。作者敲「沈砚」按
 * 回车是在选候选词，那一下要是当成发送，他每挑一个词就发半截话出去。
 */
describe("Enter 送出", () => {
  const chatCalls = (calls: Call[]) =>
    calls.filter(
      (call) => call.url.includes("/agent/chat") && call.init?.body != null,
    );

  /**
   * 一轮**没跑完**的对话：`RUN_STARTED` 出去了，流不关，`isRunning` 就一直是真。
   *
   * 用 `sse()` 那种一次性字符串不行——流当场就到底了，runtime 会把这一轮收尾，
   * `running` 立刻回到假，而这一条要问的正是「running 期间」。
   */
  function hangingStream(threadId: string): Response {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ type: "RUN_STARTED", threadId, runId: "r1" })}\n\n`,
          ),
        );
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  async function box() {
    renderThread();
    await waitFor(() =>
      expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument(),
    );
    return screen.getByLabelText("对这一章说点什么");
  }

  it("Enter 送出并清空，Shift+Enter 只换行", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend();
    const input = await box();

    fireEvent.change(input, { target: { value: "沈砚是谁？" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    // 按住 Shift 那一下什么都没发生：话还在框里，线上一句没出去。
    expect(chatCalls(calls)).toHaveLength(0);
    expect(input).toHaveValue("沈砚是谁？");

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chatCalls(calls)).toHaveLength(1);
    expect(input).toHaveValue("");
    expect(screen.getByText("沈砚是谁？")).toBeInTheDocument();
  });

  /**
   * 两种说法都要认（`ime.ts`）：~~只测 `isComposing`~~——Safari 选字确认那一下只剩 keyCode 229，原来那条守卫漏了它。最后补一下不带
   * 选字标记的 Enter：同一个框、同一句话照发，「不发」才不是框本来就发不出去。
   */
  it.each(COMPOSING)("输入法在拼字的那一下 Enter 不算（%s）；不带选字标记的 Enter 照发", async (_name, composing) => {
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend();
    const input = await box();

    fireEvent.change(input, { target: { value: "沈砚" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter", ...composing });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(chatCalls(calls)).toHaveLength(0);
    expect(input).toHaveValue("沈砚");

    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chatCalls(calls)).toHaveLength(1);
  });

  it("空框按 Enter 不发", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend();
    const input = await box();

    // 全是空白也算空：`submit` trim 完再判，Enter 走的是同一条。
    fireEvent.change(input, { target: { value: "   " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(chatCalls(calls)).toHaveLength(0);
  });

  it("正在回答的时候按 Enter 不发第二句", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend({ chat: hangingStream });
    const input = await box();

    fireEvent.change(input, { target: { value: "第一句" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 前提：这一轮真的还挂着。按钮换成「停止回复」就是 `running` 为真的那个读数（~~「正在回答…」~~，作者 10-15 起是停止键）。
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "停止回复" })).toBeInTheDocument(),
    );

    fireEvent.change(input, { target: { value: "第二句" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(chatCalls(calls)).toHaveLength(1);
  });
});

/**
 * 作者 2026-09-11：「底栏的模型和思考设置显示在右下角而非左下角，发送按钮改为 发送
 * (向上箭头）icon。」读成**整条靠右**：`[模型▾][思考▾][↑]`，左边空着，发送在最右。
 *
 * **钉的是 class，理由同 `VariantAWrite.test.tsx`「添加节奏那颗 ✓」那一族**：jsdom 不跑
 * Tailwind、也不排版，`justify-end` 在这里连一条规则都没有，量不出谁在左谁在右；DOM
 * 次序也分不开新旧两种摆法（下拉本来就排在按钮前面）。所以问的是「这一条带哪几个类」，
 * 外加发送按钮是不是这一条的最后一个孩子。
 *
 * 可访问名一个字不许变：「发送」是全仓十来条测试和读屏的人找它的名字。~~「正在回答…」~~：作者 2026-10-15 起一轮在跑时这一颗是「停止回复」。
 * 看得见的那个 ↑ 是 `aria-hidden` 的，名字只能从按钮自己的 `aria-label` 来。
 */
describe("没有挂点的那一支（后备）", () => {
  /**
   * **这一支是有意留的，不是还没删干净。**
   *
   * `composerSlot.tsx` 上写着：挂点是「这一页给协作输入框留的位置」，`null` 就是「这一页
   * 没有这么个位置」，那时输入框照旧画在原地。今天走这条路的是**单独挂这一格**的场合
   * ——这一族每一条 `renderThread()` 都没有外面那层 `ComposerSlotProvider`，于是每一条都
   * 在这条路上跑，可**没有一条说出来过**。
   *
   * 2026-09-21 补：那天判「输入框怎么回侧栏去了」，两种坏法的修法完全不同——挂点是 `null`
   * （该走后备，走对了），还是挂点在、portal 没过去（真坏了）。把后备这一支钉住，下次那个
   * 问题在这一层就有半个答案。
   */
  it("单独挂这一格：输入框照旧画得出来，而且不在那个常驻挂点里", async () => {
    stubBackend();
    renderThread();

    const box = await screen.findByLabelText("对这一章说点什么");
    // 画得出来——没有挂点不等于没有输入框。
    expect(box).toBeInTheDocument();
    // 而且**不是**画进了底栏那个常驻挂点：这一层压根没有那个节点。
    expect(box.closest('[data-collab-host="composer"]')).toBeNull();
    expect(document.querySelector("[data-collab-dock]")).toBeNull();
    // 后备那一支也不给「收起」：收到哪儿去是底栏那一层的事（`composerSlot.tsx` 的 `onCollapse`）。
    expect(screen.queryByRole("button", { name: "收起协作栏" })).toBeNull();
  });
});

describe("输入框底栏 · 整条靠右，发送是一颗 ↑", () => {
  /** 一轮没跑完的对话，同「Enter 送出」那一族里那一个：流不关，`running` 一直是真。 */
  function hangingStream(threadId: string): Response {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ type: "RUN_STARTED", threadId, runId: "r1" })}\n\n`,
          ),
        );
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  it("底栏整条 `justify-end`；发送按钮排在最后，不再靠 `ml-auto` 顶过去", async () => {
    stubBackend();
    renderThread();
    const send = await screen.findByRole("button", { name: "发送" });
    const bar = send.parentElement;
    if (bar === null) throw new Error("发送按钮外面没有底栏");

    const classes = bar.className.split(/\s+/);
    expect(classes).toContain("justify-end");
    expect(classes).not.toContain("justify-between");
    expect(send.className.split(/\s+/)).not.toContain("ml-auto");
    expect(bar.lastElementChild).toBe(send);
    /*
      两个下拉那个外壳（`AgentPicker` 的 `inline` 那一支）是 `flex-1`，会把这一条剩下的
      宽度全吃掉——只有这一条 `justify-end` 的话，这一条上没有空余可分，两个下拉照旧从
      左边排起，上面三句全绿、作者眼里一点没动。所以外壳那一层也要钉。2026-09-12 在
      127.0.0.1:5174 上量过加上之后的样子：创作页底栏从 x=491 起、宽 614，模型 869、
      思考 1001、发送 1073——两个下拉贴在发送左边。
    */
    expect(bar.firstElementChild?.className.split(/\s+/)).toContain("justify-end");
    // 两个下拉和发送在同一条里——挪位置不许挪出这一条。
    expect(await within(bar).findByLabelText("这本书用哪个模型")).toBeInTheDocument();
    // 思考深度 10-05 起是一颗写着那一档的按钮（点开是滑动条），可及名「思考深度：<那一档>」。
    expect(within(bar).getByRole("button", { name: /^思考深度：/ })).toBeInTheDocument();
  });

  it("按钮上看得见的只有一个 ↑，「发送」两个字只在可访问名里", async () => {
    stubBackend();
    renderThread();
    const send = await screen.findByRole("button", { name: "发送" });

    expect(send).toHaveAccessibleName("发送");
    expect(send.textContent).not.toContain("发送");
    expect(send.textContent?.trim()).toBe("↑");
    // 平时不闪：闪是「正在回答」的读数，见下一条。
    expect(send.querySelector(".animate-pulse")).toBeNull();
  });

  /*
    ~~「正在回答的时候名字换成『正在回答…』，屏幕上仍旧只是那个 ↑」（按不下去、慢慢闪）~~——作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，
    实装回答中停止功能，可以停止回复。」那一条问的「正在回答」读数现在由这颗停止键自己说。
  */
  it("正在回答的时候这一颗是「停止回复」：按得下去；按下去这一轮那一次请求被掐断、气泡底下写「已停止」、键变回发送；跑着的时候框里照旧能打字", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const calls = stubBackend({ chat: hangingStream });
    renderThread();
    const input = await screen.findByLabelText("对这一章说点什么");

    fireEvent.change(input, { target: { value: "第一句" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const stop = await screen.findByRole("button", { name: "停止回复" });
    expect(stop).toBeEnabled();
    expect(stop.querySelector('[data-icon="stop"]')).not.toBeNull();
    // 跑着的时候框里照旧能打字，打的字留着；回车发不出去（`sendable` 照旧把 `running` 算在里面）。
    fireEvent.change(input, { target: { value: "下一句" } });
    expect(input).toHaveValue("下一句");
    // 那一轮真发出去的那一次（带请求体的 `/agent/chat`；空请求体的是探测）。
    const [chat] = calls.filter((call) => call.url.includes("/agent/chat") && call.init?.body != null);
    expect(chat.init?.signal?.aborted).toBe(false);

    await act(async () => {
      fireEvent.click(stop);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 变异点：按下去只是界面上收掉、不真掐断请求（不调 `cancelRun`），这里 signal 没断、键还是停止。
    expect(chat.init?.signal?.aborted).toBe(true);
    expect(await screen.findByRole("button", { name: "发送" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "停止回复" })).toBeNull();
    expect(screen.getByText("已停止")).toBeInTheDocument();
    expect(input).toHaveValue("下一句");
  });
});

describe("AI 照作者的话采纳（decide_proposals，作者 2026-10-11）：后端正在等的那一次交上去", () => {
  /**
   * 一轮：先说一句，再调 `decide_proposals`（采纳 item-7、拒绝 item-8），参数分两段流；同一次回复里并排的 `read_card` 紧跟着流完（真模型并排
   * 调几个工具时就是这样：先流完这一次回复里所有的调用，再执行）——`decide_proposals` 还没有结果，runtime 却又更新了好几次。然后停住，
   * 等 `gate` 才给两个结果。
   */
  function heldDecisionRound(gate: Promise<void>): (threadId: string) => Response {
    return (threadId) => {
      const encoder = new TextEncoder();
      const args = JSON.stringify({
        decisions: [
          { item_id: "item-7", decision: "adopt" },
          { item_id: "item-8", decision: "reject" },
        ],
      });
      const frame = (events: Record<string, unknown>[]) =>
        encoder.encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(
            frame([
              { type: "RUN_STARTED", threadId, runId: "r1" },
              { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
              { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "好，照你的话办。" },
              { type: "TEXT_MESSAGE_END", messageId: "m1" },
              { type: "TOOL_CALL_START", toolCallId: "call-ai", toolCallName: "decide_proposals", parentMessageId: "m1" },
              { type: "TOOL_CALL_ARGS", toolCallId: "call-ai", delta: args.slice(0, 20) },
            ]),
          );
          controller.enqueue(
            frame([
              { type: "TOOL_CALL_ARGS", toolCallId: "call-ai", delta: args.slice(20) },
              { type: "TOOL_CALL_END", toolCallId: "call-ai" },
            ]),
          );
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.enqueue(frame([{ type: "TOOL_CALL_START", toolCallId: "call-read", toolCallName: "read_card", parentMessageId: "m1" }]));
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.enqueue(frame([{ type: "TOOL_CALL_ARGS", toolCallId: "call-read", delta: '{"id":"k1",' }]));
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.enqueue(
            frame([
              { type: "TOOL_CALL_ARGS", toolCallId: "call-read", delta: '"at":"now"}' },
              { type: "TOOL_CALL_END", toolCallId: "call-read" },
            ]),
          );
          await gate;
          controller.enqueue(
            frame([
              {
                type: "TOOL_CALL_RESULT",
                messageId: "t1",
                toolCallId: "call-ai",
                content: JSON.stringify({
                  results: [
                    { item_id: "item-7", title: "沈砚", outcome: "adopted", message: "已采纳「沈砚」" },
                    { item_id: "item-8", title: "青绫纸", outcome: "rejected", message: "已拒绝「青绫纸」" },
                  ],
                }),
              },
              {
                type: "TOOL_CALL_RESULT",
                messageId: "t2",
                toolCallId: "call-read",
                content: JSON.stringify({ found: true, id: "k1", title: "沈砚", text: "照这条提议改过的沈砚。" }),
              },
              { type: "RUN_FINISHED", threadId, runId: "r1" },
            ]),
          );
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
  }

  it("参数到齐、还没有结果时交一次：只交要采纳的那几条；StrictMode、之后的每一次重画、结果回来都不再交", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubBackend({ chat: heldDecisionRound(gate) });
    const onAiDecision = vi.fn();
    renderThread({ onAiDecision }, (node) => <StrictMode>{node}</StrictMode>);
    await send("可以，就这个");
    await waitFor(() => expect(onAiDecision).toHaveBeenCalled());
    // 等并排的 `read_card` 流完（这几拍 `decide_proposals` 一直在等、runtime 一直在更新）。
    await act(async () => new Promise((resolve) => setTimeout(resolve, 80)));
    // 变异点：拿掉「同一次只交一次」那一道（`aiDecided`），这里是好几次（read_card 流过来的每一拍 runtime 更新各一次）。
    expect(onAiDecision.mock.calls.map((call) => call.slice(0, 3))).toEqual([[threadIdForFocus(FOCUS), "call-ai", ["item-7"]]]);
    // 递出去的「这一次调用还在不在等」（HAND30）：结果到之前是真——听的那一头报回去后端没收下（还没登记在等），据它再报……
    const stillWaiting = onAiDecision.mock.calls[0][3] as () => boolean;
    expect(stillWaiting()).toBe(true);
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    // ……结果到了就是假：后端已经回了，再报也是没收下，不再报。
    expect(stillWaiting()).toBe(false);
    // 结果回来了，「过程」那一步照它写出逐条结局。
    openRoundProcess();
    await waitFor(() => expect(screen.getByText(/照你的话采纳了「沈砚」/)).toBeInTheDocument());
    expect(screen.getByText(/照你的话拒绝了「青绫纸」/)).toBeInTheDocument();
    expect(onAiDecision).toHaveBeenCalledTimes(1);
  });
});
