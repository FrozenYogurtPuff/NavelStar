import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CollabThread, type PendingAsk } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { indexStatus } from "../settings/indexStatus.fixture";
import { organizerStatus } from "../settings/organizerStatus.fixture";

/**
 * 对话气泡顶上的引用块（作者 10-11：「在卡片上附理由重新修改后……UI上没有显示是针对哪一个卡片的修改……请在输入中可以加上引用回复之类的
 * Blockquotes，类似：｜ 卡片：星见 巡 / 还是个二次元社恐笨蛋宅女……点击引用块时可以跳转到上文内容」；选方向同样标明引用的是哪一块）。
 *
 * 挂的是 `CollabThread`（同 `main.tsx` 包一层 `StrictMode`），网络换成桩：
 * - 库里读回来的轮：引用块字逐字、在作者那句话上面；点了滚到那张卡 / 那一块方向、闪一下（那一轮在「过程」页签上也切回「回复」）；
 *   指向的东西不在了就只是一行字、点不动；
 * - 刷新之后方向块上「选了哪个」照存下的标（最近那一轮说了算）；
 * - 方向块点下去交出去的引用指着这一块；拟好的那句话带着引用出到线上、本次这一轮的气泡上同样画；底下输入框发的不带。
 *
 * 卡那一路、方向那一路从点下去到请求体的整条链在 `variants/bubble-quote-send.test.tsx`（`VariantA` 真组合）。
 */

const FOCUS: AgentFocus = { kind: "chapter", id: "c3" };
const THREAD = threadIdForFocus(FOCUS);

const MODEL_SETTINGS = {
  models: [{ qualified: "p:m", profileId: "p", providerName: "测试", model: "m" }],
  model: "p:m",
  modelStatus: { usable: true, reason: null },
  embeddingModel: null,
  embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: "medium",
  configPath: "/tmp/settings.json",
  profiles: [
    {
      id: "p",
      name: "测试",
      baseUrl: "https://api.example.com/v1",
      apiKey: { configured: true, hint: "…abcd" },
      enabledModels: ["m"],
      availableModels: ["m"],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
};

const text = (said: string) => ({ kind: "text", text: said });
const directions = (callId: string, titles: [string, string]) => ({
  kind: "tool",
  name: "offer_directions",
  args: { directions: titles.map((title, index) => ({ id: `d${index + 1}`, title, note: "" })) },
  result: { message: "已提供方向" },
  callId,
});

/**
 * 库里的这条对话：一轮提了一张卡（item-a）、一轮给了方向（call-dir）、又一轮给了方向（call-dir-2），后面几轮各引用一处——最后一轮
 * 引用的那张卡（item-gone）这条对话里已经没有了（那一轮被删了）。
 */
const STORED = {
  threadId: THREAD,
  focus: FOCUS,
  rounds: [
    {
      id: "r-card",
      userMessage: "把沈砚写得冷一点",
      segments: [
        text("先读一下。"),
        { kind: "tool", name: "read_card", args: { title_or_id: "沈砚" }, result: { found: true, text: "少年剑客" }, callId: "call-read" },
        { kind: "tool", name: "propose_card", args: {}, result: { message: "已记入清单第 1 条", item: { id: "item-a" } }, callId: "call-card" },
        text("提了一条。"),
      ],
    },
    { id: "r-dir", userMessage: "这一段怎么改", segments: [text("这两个方向你挑一个："), directions("call-dir", ["收在动作上", "保留心理"])] },
    {
      id: "r-quote-card",
      userMessage: "还是个二次元社恐笨蛋宅女",
      segments: [text("好。")],
      quote: { kind: "card", targetId: "item-a", label: "星见 巡", choice: null },
    },
    {
      id: "r-quote-d1",
      userMessage: "按「收在动作上」这个方向写",
      segments: [text("写好了。")],
      quote: { kind: "direction", targetId: "call-dir", label: "收在动作上 / 保留心理", choice: "d1" },
    },
    {
      id: "r-quote-d2",
      userMessage: "按「保留心理」这个方向写",
      segments: [text("又写了一版。")],
      quote: { kind: "direction", targetId: "call-dir", label: "收在动作上 / 保留心理", choice: "d2" },
    },
    { id: "r-dir-2", userMessage: "结尾呢", segments: [text("结尾两个方向："), directions("call-dir-2", ["明写", "暗写"])] },
    {
      id: "r-quote-own",
      userMessage: "让两个人都不说话",
      segments: [text("照这个写。")],
      quote: { kind: "direction", targetId: "call-dir-2", label: "明写 / 暗写", choice: null },
    },
    {
      id: "r-gone",
      userMessage: "再改一版",
      segments: [text("好。")],
      quote: { kind: "card", targetId: "item-gone", label: "删掉的那张", choice: null },
    },
  ],
};

type Call = { url: string; init: RequestInit | undefined };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function stub(stored: unknown = STORED): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      if (url.endsWith("/search/index")) return json(200, indexStatus());
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.includes("/agent/threads/")) return json(200, stored);
      if (url.includes("/agent/chat")) {
        if (init?.body === undefined || init.body === null) return json(400, { detail: "request body must be non-empty JSON" });
        const threadId = (init.headers as Record<string, string>)["x-agent-thread-id"];
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId: "r-live" },
            { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "收到。" },
            { type: "TEXT_MESSAGE_END", messageId: "m" },
            { type: "RUN_FINISHED", threadId, runId: "r-live" },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

/** 真出到线上的那几轮的 `forwardedProps`（空请求体那一发是探测，不算）。 */
const forwarded = (calls: Call[]) =>
  calls
    .filter((call) => call.url.includes("/agent/chat") && (call.init?.body ?? null) !== null)
    .map((call) => (JSON.parse(String(call.init?.body)) as { forwardedProps: Record<string, unknown> }).forwardedProps);

/**
 * 挂在一个会滚的框里（`overflowY: auto`，同 `CollabRound.test.tsx` 的 `mountInPane`）：jsdom 不排版，位置由 `getBoundingClientRect` 桩给——
 * 框顶在 100，提议卡在 400，方向块按出现的先后在 900、1400。滚动写的是框的 `scrollTop`，闪一下走 `animate`。
 */
function mount(overrides: Partial<Parameters<typeof CollabThread>[0]> = {}) {
  const animated: HTMLElement[] = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: vi.fn(function (this: HTMLElement) {
      animated.push(this);
    }),
  });
  const at = (top: number) => ({ top, bottom: top, y: top, left: 0, right: 0, x: 0, width: 0, height: 0 }) as DOMRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.testid === "pane") return at(100);
    if (this.dataset.proposedItemId !== undefined) return at(400);
    if (this.dataset.directionsCall !== undefined) {
      const blocks = [...document.querySelectorAll<HTMLElement>("[data-directions-call]")];
      return at(900 + 500 * blocks.indexOf(this));
    }
    return at(0);
  };
  const picked = vi.fn();
  render(
    <StrictMode>
      <div data-testid="pane" style={{ overflowY: "auto" }}>
        <CollabThread
          focus={FOCUS}
          threadId={THREAD}
          contextText=""
          includeRecap={false}
          nowTimeId="t3"
          lookupChapterName={() => "青绫纸"}
          lookupTimePointTitle={() => null}
          lookupCardLabel={() => null}
          lookupBeatTitle={() => null}
          lookupPlanNodeDescendantCount={() => null}
          onFlushWrites={() => undefined}
          renderProposedItem={(itemId) => <p>清单卡 · {itemId}</p>}
          onPickDirection={picked}
          {...overrides}
        />
      </div>
    </StrictMode>,
  );
  const pane = screen.getByTestId("pane");
  let scrollTop = 0;
  const writes: number[] = [];
  Object.defineProperty(pane, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
      writes.push(value);
    },
  });
  return { animated, writes, picked };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect");
});

/** 第几轮那张卡（`data-round-index` 从 0 数）。 */
const round = (index: number) => document.querySelector<HTMLElement>(`[data-round-index="${index}"]`) as HTMLElement;
const quotes = () => [...document.querySelectorAll<HTMLElement>("[data-round-quote]")];
const quoteIn = (index: number) => round(index).querySelector<HTMLElement>("[data-round-quote]");
const block = (callId: string) => document.querySelector<HTMLElement>(`[data-directions-call="${callId}"]`) as HTMLElement;

async function loaded() {
  await waitFor(() => expect(quotes()).toHaveLength(5));
}

describe("气泡上的引用块 · 库里读回来的轮", () => {
  it("引用块的字逐字（卡片：… / 方向：…），在作者那句话上面；没引用的轮没有这一块", async () => {
    stub();
    mount();
    await loaded();

    expect(quotes().map((one) => one.textContent)).toEqual([
      "卡片：星见 巡",
      "方向：收在动作上 / 保留心理",
      "方向：收在动作上 / 保留心理",
      "方向：明写 / 暗写",
      "卡片：删掉的那张",
    ]);
    // 引用块和作者那句话在同一个气泡里，引用在上。
    const bubble = quoteIn(2)?.parentElement as HTMLElement;
    expect(bubble.textContent).toBe("卡片：星见 巡还是个二次元社恐笨蛋宅女");
    expect(within(bubble).getByText("还是个二次元社恐笨蛋宅女").previousElementSibling).toBe(quoteIn(2));
    for (const index of [0, 1, 5]) expect(quoteIn(index)).toBeNull();
  });

  it("点卡的引用块：那张卡那一轮从「过程」切回「回复」，滚到那张卡、闪一下；侧栏别处不动", async () => {
    stub();
    const { animated, writes } = mount();
    await loaded();
    // 那张卡所在那一轮先切到「过程」：卡不在屏幕上，点引用块要把它切回来。
    fireEvent.click(within(round(0)).getByRole("tab", { name: /^过程 · / }));
    expect(within(round(0)).queryByText("清单卡 · item-a")).toBeNull();

    fireEvent.click(within(round(2)).getByRole("button", { name: "卡片：星见 巡" }));

    await waitFor(() => expect(animated.map((one) => one.dataset.proposedItemId)).toEqual(["item-a"]));
    expect(within(round(0)).getByRole("tab", { name: "回复" })).toHaveAttribute("aria-selected", "true");
    expect(animated[0]?.contains(within(round(0)).getByText("清单卡 · item-a"))).toBe(true);
    // 落点：卡顶 400 − 框顶 100 − 留白 80。
    expect(writes[0]).toBe(220);
  });

  it("点方向的引用块：滚到那一块方向、闪一下；两条引用同一块的都落在它上面", async () => {
    stub();
    const { animated, writes } = mount();
    await loaded();

    fireEvent.click(within(round(4)).getByRole("button", { name: "方向：收在动作上 / 保留心理" }));
    await waitFor(() => expect(animated.map((one) => one.dataset.directionsCall)).toEqual(["call-dir"]));
    expect(writes[0]).toBe(900 - 100 - 80);

    fireEvent.click(within(round(6)).getByRole("button", { name: "方向：明写 / 暗写" }));
    await waitFor(() => expect(animated.map((one) => one.dataset.directionsCall)).toEqual(["call-dir", "call-dir-2"]));
    expect(animated[1]).toBe(block("call-dir-2"));
  });

  it("指向的东西已经不在了：引用块照显示，不是按钮，点了什么都不动、不报错", async () => {
    stub();
    const { animated, writes } = mount();
    await loaded();

    const gone = quoteIn(7) as HTMLElement;
    expect(gone.textContent).toBe("卡片：删掉的那张");
    expect(gone.tagName).not.toBe("BUTTON");
    expect(within(round(7)).queryByRole("button", { name: /删掉的那张/ })).toBeNull();
    fireEvent.click(gone);
    await act(async () => undefined);
    expect(animated).toEqual([]);
    expect(writes).toEqual([]);
  });

  it("刷新之后方向块上的记号照存下的标：最近那一轮选的那一个（改选过，跟后一轮走）；「其他」那一块写那句话", async () => {
    stub();
    mount();
    await loaded();

    const first = within(block("call-dir"));
    expect(first.getByRole("button", { name: /^保留心理/ })).toHaveAttribute("aria-pressed", "true");
    expect(first.getByRole("button", { name: /^保留心理/ })).toHaveTextContent("已按这个方向");
    expect(first.getByRole("button", { name: /^收在动作上/ })).toHaveAttribute("aria-pressed", "false");

    const second = within(block("call-dir-2"));
    expect(second.getByRole("button", { name: "你选了：其他——让两个人都不说话" })).toHaveAttribute("aria-pressed", "true");
    for (const title of ["明写", "暗写"]) {
      expect(second.getByRole("button", { name: title })).toHaveAttribute("aria-pressed", "false");
    }
  });
});

describe("气泡上的引用块 · 发出去的那一轮", () => {
  it("方向块点下去交出去的引用指着这一块：点方向、「其他：我自己说」各一次", async () => {
    stub();
    const { picked } = mount();
    await loaded();
    const quote = { kind: "direction", targetId: "call-dir", label: "收在动作上 / 保留心理" };

    fireEvent.click(within(block("call-dir")).getByRole("button", { name: /^收在动作上/ }));
    expect(picked).toHaveBeenLastCalledWith({ kind: "offered", id: "d1" }, "按「收在动作上」这个方向写", quote);

    fireEvent.click(within(block("call-dir")).getByRole("button", { name: "其他：我自己说" }));
    fireEvent.change(within(block("call-dir")).getByLabelText("其他：我自己说"), { target: { value: "两个人都别说话" } });
    fireEvent.click(within(block("call-dir")).getByRole("button", { name: "发送" }));
    expect(picked).toHaveBeenLastCalledWith({ kind: "custom" }, "两个人都别说话", quote);
  });

  it("拟好的那句话带着引用出到线上（forwardedProps.quote 三格），这一轮的气泡上画引用块；接着从底下输入框发的不带", async () => {
    const calls = stub();
    const ask: PendingAsk = {
      id: 1,
      threadId: THREAD,
      text: "还是个二次元社恐笨蛋宅女",
      derivedFromItemId: "item-a",
      direction: null,
      quote: { kind: "card", targetId: "item-a", label: "星见 巡" },
    };
    mount({ pendingAsk: ask });

    await waitFor(() => expect(forwarded(calls)).toHaveLength(1));
    expect(forwarded(calls)[0]?.quote).toEqual({ kind: "card", targetId: "item-a", label: "星见 巡" });
    // 作者那句话原样，引用不拼进去。
    const body = JSON.parse(String(calls.filter((call) => call.init?.body != null).at(-1)?.init?.body)) as {
      messages: { role: string; content: unknown }[];
    };
    expect(body.messages.filter((one) => one.role === "user").at(-1)?.content).toBe("还是个二次元社恐笨蛋宅女");
    // 本次这一轮（排在库里那 8 轮后面）：引用块在，点得动（那张卡在第 1 轮里）。
    await waitFor(() => expect(quoteIn(8)?.textContent).toBe("卡片：星见 巡"));
    expect(quoteIn(8)?.tagName).toBe("BUTTON");

    fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "接着说说别的" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(forwarded(calls)).toHaveLength(2));
    expect(forwarded(calls)[1]).not.toHaveProperty("quote");
    await waitFor(() => expect(round(9)).not.toBeNull());
    expect(quoteIn(9)).toBeNull();
  });
});
