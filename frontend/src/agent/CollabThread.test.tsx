import { act, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CollabThread } from "./CollabThread";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";
import type { AgentFocus } from "./focus";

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
