import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import {
  AUTO_PLACEHOLDER,
  AUTO_RUNNING_TITLE,
  AUTO_SNAPSHOT_FAILED,
  AUTO_STEP_UNKNOWN,
  cleanMaxSteps,
  isAutoRunning,
  maxStepsOf,
  tallyLine,
} from "./autoMode";
import type { AiModeState } from "../api/aiMode";
import { CollabThread } from "./CollabThread";
import { RUN_ERROR_SENTENCES } from "./errors";
import { threadIdForFocus, type AgentFocus } from "./focus";

/**
 * 自动模式（作者 10-21，单子 order-fe-auto-mode）协作栏那一格的圈子：选「全自动模式」和步数、say → say → stop、到最大步数就停、跑着时作者点得到什么、
 * 中断、开跑前快照、替身出错、刷新以后的「AI 自动」气泡。10-26 起~~左下角那颗「自动模式」开关~~换成三个模式那个下拉里的「全自动模式」（单子 order-fe-ai-modes
 * 第 2 条）：停了下拉回到开跑前那一档；跑着时下拉灰着。
 *
 * 挂的是真的 `CollabThread`（真 runtime、真 `send`），网络换成桩：`/agent/chat` 每一轮回一段流（或者一段不关的流，问「跑着的时候」），
 * `auto-step` 按先后回桩里那几份，`POST /history` 回快照（或者失败）。拍板那只手不在这一层（`onAutoDecisions` 不传），在
 * `variants/auto-mode-decide.test.tsx`。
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

/** 一整轮：说一句话就收尾。第 `n` 轮说「第 n 轮回完了。」。 */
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

/** 替身那一步回什么：`{decisions, next}`（`runId` / `step` 照请求回），或者一个状态码加一份 JSON。 */
type StepAnswer =
  | { next: Record<string, unknown>; decisions?: unknown[]; dropped?: unknown[] }
  | { status: number; body: unknown };

type Backend = {
  /** 第几轮（0 起）回一段不关的流。 */
  hangAt?: number;
  steps?: StepAnswer[];
  /** `POST /history` 回什么；不给 = 存上了。 */
  history?: () => Response;
  /** `GET /agent/threads/{id}` 回什么；不给 = 404（新对话）。 */
  stored?: () => Response;
  /**
   * 替身那一次攥在桩手里：桩把那一次的 `signal` 和放开它的那一下写进来。掐掉（abort）就照 `fetch` 那样以 AbortError 落空；放开就照 `steps`
   * 回话。
   */
  holdStep?: { signal: AbortSignal | null; release: (() => void) | null };
};

function stub(options: Backend = {}): Call[] {
  const calls: Call[] = [];
  const steps = [...(options.steps ?? [])];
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
      if (url.endsWith("/auto-step")) {
        const asked = JSON.parse(raw ?? "{}") as { runId: string; step: number };
        const held = options.holdStep;
        if (held !== undefined) {
          const signal = init?.signal ?? null;
          held.signal = signal;
          await new Promise<void>((resolve, reject) => {
            held.release = resolve;
            signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
          });
        }
        const answer = steps.shift() ?? { next: { kind: "stop", reason: "桩里没有了" } };
        if ("status" in answer) return json(answer.status, answer.body);
        return json(200, { runId: asked.runId, step: asked.step, decisions: answer.decisions ?? [], dropped: answer.dropped ?? [], next: answer.next });
      }
      if (url.includes("/agent/threads/")) return (options.stored ?? (() => json(404, { detail: "Not Found" })))();
      if (url.endsWith("/history") && method === "POST") {
        return (options.history ?? (() => json(200, { id: "h1", createdAt: "2026-10-22T00:00:00Z", label: "全自动模式开始前", packageTitle: "巡夜录", source: "before-auto" })))();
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

const chats = (calls: readonly Call[]) => calls.filter((call) => call.url.includes("/agent/chat") && call.body !== null);
const stepsAsked = (calls: readonly Call[]) => calls.filter((call) => call.url.endsWith("/auto-step"));
const autoOf = (call: Call) => (call.body?.forwardedProps as Record<string, unknown> | undefined)?.auto;

/** 挂这一格。`threadId` 换一个就是换了一条对话（`CollabThread` 按它做 key，这一格卸掉、另挂一份）。`aiMode`：书里存的那一档（缺省「允许修改·复核」）。 */
function thread(threadId = THREAD, aiMode?: AiModeState) {
  return (
    <CollabThread
      focus={FOCUS}
      threadId={threadId}
      aiMode={aiMode}
      contextText=""
      includeRecap
      nowTimeId={null}
      lookupChapterName={() => null}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => undefined}
    />
  );
}

function mount(aiMode?: AiModeState) {
  return render(thread(THREAD, aiMode));
}

/** 左下角那个下拉（三个模式，~~「自动模式」开关~~）。 */
const modeTrigger = () => screen.getByRole("button", { name: /^AI 模式：/ });
/** 打开下拉，选第一层那一项（「只读锁定」「允许修改」「全自动模式」，按开头的字认：一项的可及名连着下面那一行小字）。 */
function pickMode(name: "只读锁定" | "允许修改" | "全自动模式") {
  fireEvent.click(modeTrigger());
  fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^${name}`) }));
}
const box = () => screen.getByLabelText("对这一章说点什么");
const stepsBox = () => screen.getByRole("textbox", { name: "最大步数" });

/** 下拉选「全自动模式」、填步数（空着 = 不限）、写目标、按发送。 */
async function start(goal: string, maxSteps = "") {
  await waitFor(() => expect(modeTrigger()).toBeInTheDocument());
  pickMode("全自动模式");
  fireEvent.change(stepsBox(), { target: { value: maxSteps } });
  fireEvent.change(box(), { target: { value: goal } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const endLine = () => document.querySelector("[data-auto-end]");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("选全自动模式和步数", () => {
  it("平时是书里那一档；选了全自动模式才有「最大步数」（占位「不限」）、输入框换占位；换回别的档框就没了", async () => {
    stub();
    mount();
    await waitFor(() => expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "review"));
    expect(screen.queryByRole("textbox", { name: "最大步数" })).toBeNull();
    expect(box()).toHaveAttribute("placeholder", "对这一章说点什么…");

    pickMode("全自动模式");
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "auto");
    expect(modeTrigger()).toHaveTextContent("全自动模式");
    expect(stepsBox()).toHaveAttribute("placeholder", "不限");
    expect(stepsBox()).toHaveValue("");
    expect(box()).toHaveAttribute("placeholder", AUTO_PLACEHOLDER);
    // 下拉在底栏最左（左下角）：底栏分两格，第一格是它那一组（`mr-auto`），第二格是原来那一整条（两个下拉、发送）。
    const cluster = screen.getByRole("button", { name: "发送" }).parentElement;
    const foot = cluster?.parentElement;
    expect(foot?.hasAttribute("data-composer-foot")).toBe(true);
    expect(foot?.firstElementChild?.contains(modeTrigger())).toBe(true);
    expect(foot?.firstElementChild?.className.split(/\s+/)).toContain("mr-auto");
    expect(foot?.lastElementChild).toBe(cluster);
    // ~~右边那颗「只读锁定」按钮~~：并进了这个下拉。
    expect(screen.queryByRole("button", { name: "只读锁定" })).toBeNull();

    pickMode("允许修改");
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "review");
    expect(screen.queryByRole("textbox", { name: "最大步数" })).toBeNull();
  });

  it("「最大步数」只收正整数：字母、符号、小数点、打头的 0 都去掉；空着 = 不限", async () => {
    stub();
    mount();
    await waitFor(() => expect(modeTrigger()).toBeInTheDocument());
    pickMode("全自动模式");
    for (const [typed, kept] of [
      ["3", "3"],
      ["a1b2", "12"],
      ["-5", "5"],
      ["2.5", "25"],
      ["0", ""],
      ["007", "7"],
      ["", ""],
    ] as const) {
      fireEvent.change(stepsBox(), { target: { value: typed } });
      expect(stepsBox(), `打「${typed}」`).toHaveValue(kept);
    }
    expect(maxStepsOf("")).toBeNull();
    expect(maxStepsOf("12")).toBe(12);
    expect(cleanMaxSteps("1e3")).toBe("13");
  });
});

describe("圈子", () => {
  it("say → say → stop：第 0 步是作者自己的话（不带 auto），之后每一步 forwardedProps.auto.step 递增、runId 同一个；停在替身说的为什么，下拉回到开跑前那一档", async () => {
    const calls = stub({
      steps: [
        { next: { kind: "say", text: "第一步：先写巷口那人", chosenDirectionId: null } },
        { next: { kind: "say", text: "第二步：再收一收", chosenDirectionId: null } },
        { next: { kind: "stop", reason: "第一章补完了" } },
      ],
    });
    mount();
    await start("把第一章写完");

    await waitFor(() => expect(endLine()?.textContent).toBe("全自动模式完成：第一章补完了"));
    const sent = chats(calls);
    expect(sent.map((call) => (call.body?.messages as { content: string }[]).at(-1)?.content)).toEqual([
      "把第一章写完",
      "第一步：先写巷口那人",
      "第二步：再收一收",
    ]);
    expect(autoOf(sent[0])).toBeUndefined();
    const first = autoOf(sent[1]) as { runId: string; step: number };
    expect(first.step).toBe(1);
    expect(first.runId).toMatch(/^auto-/);
    expect(autoOf(sent[2])).toEqual({ runId: first.runId, step: 2 });
    // 替身那一边：每一轮收尾后问一次，step 从 1 起递增，同一个 runId、同一个目标，不限步数是 null。
    expect(stepsAsked(calls).map((call) => call.body)).toEqual([1, 2, 3].map((step) => ({
      goal: "把第一章写完",
      runId: first.runId,
      step,
      maxSteps: null,
      agentChoice: expect.anything() as unknown,
    })));
    // 气泡：第 0 步是作者的，之后两个「AI 自动」。
    const bubbles = [...document.querySelectorAll("[data-auto-bubble]")];
    expect(bubbles.map((one) => one.querySelector("[data-auto-head]")?.textContent)).toEqual(["AI 自动 · 第 1 步", "AI 自动 · 第 2 步"]);
    expect(document.querySelector('article[data-round-index="0"] [data-auto-bubble]')).toBeNull();
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "review");
    expect(isAutoRunning()).toBe(false);
  });

  it("到了最大步数就停：最大 2 步，只问替身两次（step 1、2），不问第 3 步；底下「到了最大步数（2 步）」", async () => {
    const say = (text: string) => ({ next: { kind: "say", text, chosenDirectionId: null } });
    const calls = stub({ steps: [say("一"), say("二"), say("三"), say("四")] });
    mount();
    await start("写下去", "2");

    await waitFor(() => expect(endLine()?.textContent).toBe("到了最大步数（2 步）"));
    // 放空几拍：真停了，不是还没走到。
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(stepsAsked(calls).map((call) => call.body?.step)).toEqual([1, 2]);
    expect(stepsAsked(calls)[0]?.body?.maxSteps).toBe(2);
    expect(chats(calls)).toHaveLength(3);
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "review");
  });

  it("替身点了 AI 上一轮给的方向：那一轮带 chosenDirectionId，同点方向那一路", async () => {
    const calls = stub({ steps: [{ next: { kind: "say", text: "按「先写巷口那人」这个方向写", chosenDirectionId: "d1" } }] });
    mount();
    await start("把第一章写完", "1");
    await waitFor(() => expect(endLine()?.textContent).toBe("到了最大步数（1 步）"));
    const props = chats(calls)[1]?.body?.forwardedProps as Record<string, unknown>;
    expect(props.chosenDirectionId).toBe("d1");
    expect(props.customDirection).toBeUndefined();
  });
});

describe("跑着的时候", () => {
  it("输入框、「最大步数」、下拉灰掉、悬停那一句，发不出去；停止能点：那一轮照停止回复停，不再问替身；下拉回到开跑前那一档（书里存的是连贯修改）", async () => {
    const calls = stub({ hangAt: 1, steps: [{ next: { kind: "say", text: "第一步", chosenDirectionId: null } }] });
    mount({ mode: "continuous", editMode: "continuous", updatedAt: null });
    await waitFor(() => expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "continuous"));
    await start("写下去");
    // 第 1 步那一轮挂着。
    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeEnabled());

    expect(box()).toBeDisabled();
    expect(box()).toHaveAttribute("title", AUTO_RUNNING_TITLE);
    expect(stepsBox()).toBeDisabled();
    expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
    expect(modeTrigger()).toBeDisabled();
    expect(modeTrigger()).toHaveAttribute("title", AUTO_RUNNING_TITLE);
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "auto");
    expect(isAutoRunning()).toBe(true);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止回复" }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(endLine()?.textContent).toBe("你停下了全自动模式");
    // 那一轮照「停止回复」那一套停：气泡底下「已停止」。
    await waitFor(() => expect(within(document.querySelector('article[data-round-index="1"]') as HTMLElement).getByText("已停止")).toBeInTheDocument());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(stepsAsked(calls)).toHaveLength(1);
    expect(chats(calls)).toHaveLength(2);
    // 停了：下拉回到开跑前那一档（全自动模式不存进书里，书里那一档跑的时候没动），亮回来。
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "continuous");
    expect(modeTrigger()).toHaveTextContent("允许修改·连贯");
    expect(modeTrigger()).toBeEnabled();
    expect(box()).toBeEnabled();
    expect(isAutoRunning()).toBe(false);
  });

  it("点停止也是中断：底下「你停下了全自动模式」，不再问替身", async () => {
    const calls = stub({ hangAt: 1, steps: [{ next: { kind: "say", text: "第一步", chosenDirectionId: null } }] });
    mount();
    await start("写下去");
    await waitFor(() => expect(chats(calls)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "停止回复" })).toBeEnabled());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止回复" }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(endLine()?.textContent).toBe("你停下了全自动模式");
    expect(stepsAsked(calls)).toHaveLength(1);
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "review");
  });
});

describe("卸掉这一格", () => {
  it("替身那一次还在路上时换了一条对话（这一格卸掉）：那一次请求被掐，不再发下一轮，「跑着」放开", async () => {
    const held: { signal: AbortSignal | null; release: (() => void) | null } = { signal: null, release: null };
    const calls = stub({ holdStep: held, steps: [{ next: { kind: "say", text: "第一步：不该发出去", chosenDirectionId: null } }] });
    const view = mount();
    await start("写下去");
    await waitFor(() => expect(held.signal).not.toBeNull());
    expect(held.signal?.aborted).toBe(false);
    expect(isAutoRunning()).toBe(true);

    await act(async () => {
      view.rerender(thread(`${THREAD}~another`));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(held.signal?.aborted).toBe(true);
    expect(isAutoRunning()).toBe(false);

    // 就算那一次没被掐住、回了话，圈子也不许接着发：放开它，放空几拍，没有一轮带着替身那句话出去。
    await act(async () => {
      held.release?.();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    const said = chats(calls).map((call) => (call.body?.messages as { content: string }[]).at(-1)?.content);
    expect(said).toEqual(["写下去"]);
  });
});

describe("开跑前、出错", () => {
  it("快照没存上：不开跑（一轮都不发），框上挂那一句，字留在框里，下拉照旧停在全自动模式", async () => {
    const calls = stub({ history: () => json(500, { error: "storage_busy", detail: "数据库正忙" }) });
    mount();
    await start("写下去");
    await waitFor(() => expect(screen.getByText(AUTO_SNAPSHOT_FAILED)).toBeInTheDocument());
    expect(calls.filter((call) => call.url.endsWith("/history") && call.method === "POST").map((call) => call.body)).toEqual([{ source: "before-auto" }]);
    expect(chats(calls)).toHaveLength(0);
    expect(box()).toHaveValue("写下去");
    expect(modeTrigger()).toHaveAttribute("data-mode-trigger", "auto");
    expect(isAutoRunning()).toBe(false);
  });

  it("替身那一次出错（502 auto_step_failed）：认得出的 code 照「出错说人话」那一句，认不出说「替身这一步没走成」，原文进「详情」", async () => {
    const calls = stub({
      steps: [{ status: 502, body: { error: "auto_step_failed", code: "provider_rate_limit", message: "后端那一句", detail: "error=RateLimit status=429" } }],
    });
    mount();
    await start("写下去");
    await waitFor(() => expect(endLine()?.textContent).toContain(`全自动模式出错停下：${RUN_ERROR_SENTENCES.provider_rate_limit}`));
    expect(endLine()?.querySelector("[data-failure-detail] pre")?.textContent).toBe("error=RateLimit status=429");
    expect(chats(calls)).toHaveLength(1);
    cleanup();

    stub({ steps: [{ status: 502, body: { error: "auto_step_failed", code: null, message: null, detail: "Exceeded maximum output retries (0)" } }] });
    mount();
    await start("写下去");
    await waitFor(() => expect(endLine()?.firstChild?.textContent).toBe(`全自动模式出错停下：${AUTO_STEP_UNKNOWN}`));
    expect(endLine()?.querySelector("[data-failure-detail] pre")?.textContent).toBe("Exceeded maximum output retries (0)");
  });
});

describe("刷新以后", () => {
  it("读回来的 auto 那一格：气泡照样是「AI 自动 · 第 N 步」，那一行照 autoSteps 算；作者自己那一轮照旧", async () => {
    const step1 = {
      runId: "auto-7f3a",
      step: 1,
      goal: "把第一章写完",
      decisions: [{ itemId: "i1", decision: "adopt" }, { itemId: "i2", decision: "reject" }],
      dropped: [{ itemId: "i3", why: "『第3章「青绫纸」』已经由作者锁定（定版），只能读，不能改；别再对它提议。" }],
      next: { kind: "say", text: "第一步", chosenDirectionId: null },
      error: null,
      createdAt: "2026-10-21T13:52:21Z",
    };
    const round = (id: string, userMessage: string, auto: unknown, autoSteps: unknown[]) => ({
      id,
      createdAt: "2026-10-21T13:52:20Z",
      userMessage,
      contextText: "",
      assistantText: "好。",
      segments: [{ kind: "text", text: "好。" }],
      toolCalls: [],
      focus: { kind: "chapter", chapterId: "c1" },
      auto,
      autoSteps,
    });
    stub({
      stored: () =>
        json(200, {
          threadId: THREAD,
          rounds: [round("s0", "把第一章写完", null, [step1]), round("s1", "第一步", { runId: "auto-7f3a", step: 1 }, [])],
        }),
    });
    mount();
    await waitFor(() => expect(document.querySelectorAll("[data-auto-bubble]")).toHaveLength(1));
    const bubble = document.querySelector('article[data-round-index="1"] [data-auto-bubble]');
    expect(bubble?.querySelector("[data-auto-head]")?.textContent).toBe("AI 自动 · 第 1 步");
    expect(bubble?.querySelector("[data-auto-tally]")?.textContent).toBe("采纳了 1 条、放弃了 1 条；1 条锁着，没动");
    expect(document.querySelector('article[data-round-index="0"] [data-auto-bubble]')).toBeNull();
  });

  it("改名以前存下的那一步（作者 10-25 改名「只读锁定」）：后端记的是旧名那一句，刷新以后照样算只读锁定那一类", async () => {
    const step1 = {
      runId: "auto-old1",
      step: 1,
      goal: "把第一章写完",
      decisions: [],
      // 一条是改名以前那一句、一条是改名以后那一句、一条是逐条锁着的那一句。
      dropped: [
        { itemId: "i1", why: "全局锁定中" },
        { itemId: "i2", why: "只读锁定中" },
        { itemId: "i3", why: "『第3章「青绫纸」』已经由作者锁定（定版），只能读，不能改；别再对它提议。" },
      ],
      next: { kind: "say", text: "第一步", chosenDirectionId: null },
      error: null,
      createdAt: "2026-10-21T13:52:21Z",
    };
    const round = (id: string, userMessage: string, auto: unknown, autoSteps: unknown[]) => ({
      id,
      createdAt: "2026-10-21T13:52:20Z",
      userMessage,
      contextText: "",
      assistantText: "好。",
      segments: [{ kind: "text", text: "好。" }],
      toolCalls: [],
      focus: { kind: "chapter", chapterId: "c1" },
      auto,
      autoSteps,
    });
    stub({
      stored: () =>
        json(200, {
          threadId: THREAD,
          rounds: [round("s0", "把第一章写完", null, [step1]), round("s1", "第一步", { runId: "auto-old1", step: 1 }, [])],
        }),
    });
    mount();
    await waitFor(() => expect(document.querySelectorAll("[data-auto-bubble]")).toHaveLength(1));
    const bubble = document.querySelector('article[data-round-index="1"] [data-auto-bubble]');
    // 只认新开头的话，旧的那一条掉进「N 条没动」：这一句就成了「1 条锁着，没动；只读锁定中，1 条没动；1 条没动」。
    expect(bubble?.querySelector("[data-auto-tally]")?.textContent).toBe("1 条锁着，没动；只读锁定中，2 条没动");
  });

  it("那一行的说法", () => {
    expect(tallyLine({ adopted: 2, rejected: 1, locked: 0, globalLocked: 0, other: 0 })).toBe("采纳了 2 条、放弃了 1 条");
    expect(tallyLine({ adopted: 0, rejected: 0, locked: 1, globalLocked: 0, other: 0 })).toBe("1 条锁着，没动");
    expect(tallyLine({ adopted: 1, rejected: 0, locked: 0, globalLocked: 2, other: 0 })).toBe("采纳了 1 条；只读锁定中，2 条没动");
    expect(tallyLine({ adopted: 0, rejected: 0, locked: 0, globalLocked: 0, other: 0 })).toBeNull();
  });
});
