import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import type { StoppedLanding } from "../session";
import { STOP_RETRY_MS } from "./autoStop";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";

/**
 * 点了「停止」以后让后端收手、把后端写了的那一份接进来（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop；`autoStop.ts`）。
 *
 * 挂的是真的 `CollabThread`（真 runtime、真 `send`、真的停止那几颗），网络换成桩（同 `auto-mode.test.tsx`）：`/agent/chat` 一轮回一段流或者一段不关的流，
 * `auto-step` 攥在桩手里（问「替身还在路上」），`auto-step/stop`、`…/settled` 照用例给的回。接书那只手（`onLandAfterStop`，会话里是
 * `session.landAfterStop`）换成记账的桩：问的是「这一格叫没叫它、带着什么叫」，接书本身在 `session.landRemote.test.tsx` 和 e2e `auto-stop.spec.ts`。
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

type Call = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const frame = (events: Record<string, unknown>[]) =>
  new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

function wholeRound(threadId: string, n: number): Response {
  return new Response(
    frame([
      { type: "RUN_STARTED", threadId, runId: `r${n}` },
      { type: "TEXT_MESSAGE_START", messageId: `m${n}`, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: `m${n}`, delta: `第 ${n} 轮回完了。` },
      { type: "TEXT_MESSAGE_END", messageId: `m${n}` },
      { type: "RUN_FINISHED", threadId, runId: `r${n}` },
    ]),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

/** 一轮没跑完：吐了半句、流不关；请求被掐掉（停止回复）时流跟着断。 */
function hangingRound(threadId: string, n: number, signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        frame([
          { type: "RUN_STARTED", threadId, runId: `r${n}` },
          { type: "TEXT_MESSAGE_START", messageId: `m${n}`, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: `m${n}`, delta: "正在想…" },
        ]),
      );
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

type Backend = {
  /** 第几轮（0 起）回一段不关的流。 */
  hangAt?: number;
  /** 替身那一次攥在桩手里，直到被掐掉（停下）。 */
  holdStep?: { signal: AbortSignal | null };
  /** 替身那一次当场回这一个 `next`（`decisions`、`dropped` 都是空的）；不给 = 攥着（`holdStep`）。 */
  stepNext?: Record<string, unknown>;
  /** `auto-step/stop` 回什么（按先后，用完了照最后一个）；`"throw"` 是连不上。 */
  stops?: readonly (Response | "throw")[];
  /** `…/runs/{runId}/settled` 回什么（按先后，同上）。 */
  settles?: readonly (Response | "throw")[];
  /** `GET /agent/threads/{id}` 回什么；不给 = 404（新对话）。 */
  stored?: () => Response;
};

function stub(options: Backend = {}): Call[] {
  const calls: Call[] = [];
  const stops = [...(options.stops ?? [])];
  const settles = [...(options.settles ?? [])];
  const next = (queue: (Response | "throw")[]): Response | "throw" => {
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    if (answer === undefined) throw new Error("桩里没有给这一条的回包");
    return answer instanceof Response ? answer.clone() : answer;
  };
  let rounds = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.endsWith("/auto-step/stop")) {
        const answer = next(stops);
        if (answer === "throw") throw new TypeError("Failed to fetch");
        return answer;
      }
      if (url.endsWith("/settled")) {
        const answer = next(settles);
        if (answer === "throw") throw new TypeError("Failed to fetch");
        return answer;
      }
      if (url.endsWith("/auto-step")) {
        if (options.stepNext !== undefined) {
          const asked = JSON.parse(raw ?? "{}") as { runId: string; step: number };
          return json(200, { runId: asked.runId, step: asked.step, decisions: [], dropped: [], next: options.stepNext });
        }
        const held = options.holdStep;
        const signal = init?.signal ?? null;
        if (held !== undefined) held.signal = signal;
        // 替身还在想：不回话，直到这一次被掐掉。
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      if (url.endsWith("/meta")) return json(404, { detail: "Not Found" });
      if (url.includes("/agent/threads/")) return (options.stored ?? (() => json(404, { detail: "Not Found" })))();
      if (url.endsWith("/history") && method === "POST") {
        return json(200, { id: "h1", createdAt: "2026-11-05T00:00:00Z", label: "全自动模式开始前", packageTitle: "巡夜录", source: "before-auto" });
      }
      if (url.includes("/agent/chat")) {
        if (raw === null) return json(400, { detail: "request body must be non-empty JSON" });
        const threadId = (init?.headers as Record<string, string>)["x-agent-thread-id"];
        const n = rounds;
        rounds += 1;
        return n === options.hangAt ? hangingRound(threadId, n, init?.signal) : wholeRound(threadId, n);
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

const stopsSent = (calls: readonly Call[]) => calls.filter((call) => call.url.endsWith("/auto-step/stop"));
const settledAsked = (calls: readonly Call[]) => calls.filter((call) => call.url.endsWith("/settled"));
const stepsAsked = (calls: readonly Call[]) => calls.filter((call) => call.url.endsWith("/auto-step"));
const chats = (calls: readonly Call[]) => calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null);

type Landing = { adopted: readonly string[]; how: StoppedLanding };

function mount(land: (adopted: readonly string[], how: StoppedLanding) => unknown) {
  return render(
    <CollabThread
      focus={FOCUS}
      threadId={THREAD}
      contextText=""
      includeRecap
      nowTimeId={null}
      lookupChapterName={() => null}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => undefined}
      onLandAfterStop={land}
    />,
  );
}

function landings(): { seen: Landing[]; land: (adopted: readonly string[], how: StoppedLanding) => Promise<boolean> } {
  const seen: Landing[] = [];
  return {
    seen,
    land: (adopted, how) => {
      seen.push({ adopted: [...adopted], how });
      return Promise.resolve(true);
    },
  };
}

const modeTrigger = () => screen.getByRole("button", { name: /^AI 模式：/ });
const box = () => screen.getByLabelText("对这一章说点什么");
const endLine = () => document.querySelector("[data-auto-end]");

/** 下拉选「全自动模式」、写目标、按发送。 */
async function start(goal: string) {
  await waitFor(() => expect(modeTrigger()).toBeInTheDocument());
  fireEvent.click(modeTrigger());
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^全自动模式/ }));
  fireEvent.change(box(), { target: { value: goal } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 同上，再等到替身那一次攥在桩手里（第 0 步那一轮回完了、在问替身）。 */
async function startAndHold(goal: string, held: { signal: AbortSignal | null }) {
  await start(goal);
  await waitFor(() => expect(held.signal).not.toBeNull());
}

async function clickStop() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "停止回复" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("全自动停下：告诉后端、一律接一次书", () => {
  it("替身那一次还在路上时点停止：掐掉它，发 stop（带这一次的 runId），stop 回 adopted 是空的也照样接一次书（停在回包路上那一下）", async () => {
    const held: { signal: AbortSignal | null } = { signal: null };
    const calls = stub({ holdStep: held, stops: [json(200, { stopped: true, adopted: [] })] });
    const { seen, land } = landings();
    mount(land);
    await startAndHold("把南市那一章去掉", held);

    await clickStop();
    expect(endLine()?.textContent).toBe("你停下了全自动模式");
    expect(held.signal?.aborted).toBe(true);
    const runId = (stepsAsked(calls)[0]?.body as { runId: string }).runId;
    expect(runId).toMatch(/^auto-/);
    await waitFor(() => expect(stopsSent(calls)).toHaveLength(1));
    expect(stopsSent(calls)[0]?.method).toBe("POST");
    expect(stopsSent(calls)[0]?.body).toEqual({ runId });
    expect(stopsSent(calls)[0]?.url).toContain(`/agent/threads/${encodeURIComponent(THREAD)}/auto-step/stop`);
    // 回包已经发出去、前端掐断时还没收到的那一步不在 adopted 里（合同 stop.adopted）：只看 adopted 空不空就漏了它。
    await waitFor(() => expect(seen).toEqual([{ adopted: [], how: { always: true, ahead: true } }]));
  });

  it("stop 回了停下之前写进去的那几条：照它先记成已采纳、再接书", async () => {
    const held: { signal: AbortSignal | null } = { signal: null };
    stub({ holdStep: held, stops: [json(200, { stopped: true, adopted: ["item-1", "item-2"] })] });
    const { seen, land } = landings();
    mount(land);
    await startAndHold("把南市、火班这两章去掉", held);

    await clickStop();
    await waitFor(() => expect(seen).toEqual([{ adopted: ["item-1", "item-2"], how: { always: true, ahead: true } }]));
  });

  it("stop 没回来（连不上、出错）：过一会儿再问一次，还是不回就照样接一次书兜底，不许什么都不做", async () => {
    const held: { signal: AbortSignal | null } = { signal: null };
    const calls = stub({ holdStep: held, stops: ["throw", json(503, { detail: "后端在重启" })] });
    const { seen, land } = landings();
    mount(land);
    await startAndHold("把南市那一章去掉", held);

    await clickStop();
    await waitFor(() => expect(stopsSent(calls)).toHaveLength(1));
    // 头一次没回来，还没到再问那一下：书还没接（不是当场就接，后端那一步可能还在写）。
    expect(seen).toEqual([]);
    await waitFor(() => expect(seen).toEqual([{ adopted: [], how: { always: true, ahead: false } }]), { timeout: STOP_RETRY_MS + 5_000 });
    expect(stopsSent(calls)).toHaveLength(2);
    expect(stopsSent(calls)[1]?.body).toEqual(stopsSent(calls)[0]?.body);
  });

  it("替身说停（不是作者停的）：不发 stop、不另接书", async () => {
    const calls = stub({ stepNext: { kind: "stop", reason: "写完了" } });
    const { seen, land } = landings();
    mount(land);
    await start("写下去");
    await waitFor(() => expect(endLine()?.textContent).toBe("全自动模式完成：写完了"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(stopsSent(calls)).toEqual([]);
    expect(seen).toEqual([]);
  });

  it("后端回「作者停了」那一种（author_stopped：停下以后同一个 runId 又来问的那一下）：照作者停下收，底下「你停下了全自动模式」；后端已经知道了，不再发 stop", async () => {
    const calls = stub({ stepNext: { kind: "author_stopped", reason: "点了停止" } });
    const { seen, land } = landings();
    mount(land);
    await start("写下去");
    await waitFor(() => expect(endLine()?.textContent).toBe("你停下了全自动模式"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(stepsAsked(calls)).toHaveLength(1);
    expect(stopsSent(calls)).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("聊天停下：等这一轮在后端收完再接", () => {
  it("点「停止回复」：按这一轮发出去时带的 runId 问 settled，后端说这一轮 AI 采纳了的那几条照「先记成已采纳、再接书」接", async () => {
    const calls = stub({ hangAt: 0, settles: [json(200, { runId: "x", settled: true, adopted: ["item-9"] })] });
    const { seen, land } = landings();
    mount(land);
    await waitFor(() => expect(box()).toBeEnabled());
    fireEvent.change(box(), { target: { value: "可以，删掉吧" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeEnabled());

    await clickStop();
    const runId = (chats(calls)[0]?.body as { runId: string }).runId;
    expect(runId).toBeTruthy();
    await waitFor(() => expect(settledAsked(calls)).toHaveLength(1));
    expect(settledAsked(calls)[0]?.url).toContain(`/agent/threads/${encodeURIComponent(THREAD)}/runs/${encodeURIComponent(runId)}/settled`);
    expect(settledAsked(calls)[0]?.method).toBe("GET");
    await waitFor(() => expect(seen).toEqual([{ adopted: ["item-9"], how: { always: false, ahead: true } }]));
    // 不是全自动：没有 stop。
    expect(stopsSent(calls)).toEqual([]);
  });

  it("这一轮 AI 一条都没采纳（settled 回 []）：不接书", async () => {
    const calls = stub({ hangAt: 0, settles: [json(200, { runId: "x", settled: true, adopted: [] })] });
    const { seen, land } = landings();
    mount(land);
    await waitFor(() => expect(box()).toBeEnabled());
    fireEvent.change(box(), { target: { value: "接着写" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeEnabled());
    await clickStop();
    await waitFor(() => expect(settledAsked(calls)).toHaveLength(1));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(seen).toEqual([]);
  });
});

/** 读回来的一轮：`ended` 是停没停，带一次 `decide_proposals`（结果里 `adopted` 那几条采纳成了）。 */
function storedRound(id: string, ended: "stopped" | null, adopted: readonly string[]) {
  return {
    id,
    createdAt: "2026-11-05T10:00:00Z",
    focus: { kind: "chapter", id: "c1" },
    userMessage: "可以，删掉吧",
    contextText: "",
    segments: [
      { kind: "text", text: "好，照你的话办。" },
      {
        kind: "tool",
        name: "decide_proposals",
        callId: `call-${id}`,
        args: { decisions: adopted.map((itemId) => ({ item_id: itemId, decision: "adopt" })) },
        result: { results: adopted.map((itemId) => ({ item_id: itemId, title: null, outcome: "adopted", message: "采纳了" })) },
      },
    ],
    toolCalls: [],
    assistantText: "好，照你的话办。",
    assistantTextUnavailable: false,
    forcedSkills: [],
    quote: null,
    ended,
    usage: null,
    model: null,
    writer: null,
    auto: null,
    autoSteps: [],
    mode: null,
  };
}

describe("重新挂上这条对话", () => {
  it("读回来的那几轮里停下了的那一轮、AI 采纳成了的：不当历史，接一次书（只接书、不记成已采纳）；没停下的那几轮照旧是历史", async () => {
    stub({
      stored: () =>
        json(200, {
          threadId: THREAD,
          rounds: [storedRound("round-1", null, ["item-old"]), storedRound("round-2", "stopped", ["item-late"])],
          modeChanges: [],
        }),
    });
    const { seen, land } = landings();
    mount(land);
    await waitFor(() => expect(seen).toEqual([{ adopted: ["item-late"], how: { always: false, ahead: false } }]));
  });

  it("读回来的那几轮都没停下：不接书", async () => {
    stub({ stored: () => json(200, { threadId: THREAD, rounds: [storedRound("round-1", null, ["item-old"])], modeChanges: [] }) });
    const { seen, land } = landings();
    mount(land);
    await waitFor(() => expect(document.querySelector('article[data-round-index="0"]')).not.toBeNull());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(seen).toEqual([]);
  });
});
