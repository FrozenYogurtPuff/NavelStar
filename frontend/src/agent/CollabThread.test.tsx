import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollabThread } from "./CollabThread";
import type { AgentFocus } from "./focus";

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";
const MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";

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
};

function stubBackend(options: BackendOptions = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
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

function renderThread(overrides: Partial<Parameters<typeof CollabThread>[0]> = {}) {
  const onFlushWrites = vi.fn();
  const result = render(
    <CollabThread
      focus={FOCUS}
      focusLabel="第三章 · 雨夜"
      contextText={"【正在参考】\n- 设定卡 · 沈砚"}
      nowTimeId="t3"
      onFlushWrites={onFlushWrites}
      {...overrides}
    />,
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

    fireEvent.click(screen.getByRole("button", { name: /展开本轮依据/ }));

    expect(screen.getByText("本轮上下文清单")).toBeInTheDocument();
    expect(screen.getByText(/设定卡 · 沈砚/)).toBeInTheDocument();
    expect(screen.getByText("read_setting_card")).toBeInTheDocument();
    // 两处：回答里一处，工具返回里一处。工具返回没画出来的话这里是 1。
    expect(screen.getAllByText(/少年剑客/)).toHaveLength(2);
  });
});

describe("没配模型时优雅停用", () => {
  it("停用对话区并把服务端那句话原样说出来", async () => {
    stubBackend({
      probe: () => json(503, { error: "model_not_configured", detail: MODEL_SENTENCE }),
    });
    renderThread();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.getByText(MODEL_SENTENCE)).toBeInTheDocument();
    // 不是空白也不是报错：焦点照样钉在那儿。
    expect(screen.getByText("第三章 · 雨夜")).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).not.toBeInTheDocument();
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
