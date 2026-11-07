import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { organizerStatus } from "../settings/organizerStatus.fixture";

/*
  两个探针（真实现照跑）：
  - 对话那一层（`PinnedThread`）每画一次都拼一次全部轮（`mergeRounds`）：数它被调了几次 = 那一层画了几次。
  - 每一轮画一次就印一次它抬头上的时间（`relativeTime(round.createdAt, …)`）：记下这一拍印了哪几轮的时间 = 画了哪几轮。库里读回来的那几轮各有自己的 `createdAt`。
*/
const seen = vi.hoisted(() => ({ merges: 0, times: [] as string[] }));
vi.mock("./rounds", async (importOriginal) => {
  const real = await importOriginal<typeof import("./rounds")>();
  return {
    ...real,
    mergeRounds: (...args: Parameters<typeof real.mergeRounds>) => {
      seen.merges += 1;
      return real.mergeRounds(...args);
    },
  };
});
vi.mock("./collabOutcome", async (importOriginal) => {
  const real = await importOriginal<typeof import("./collabOutcome")>();
  return {
    ...real,
    relativeTime: (iso: string, now: Date) => {
      seen.times.push(iso);
      return real.relativeTime(iso, now);
    },
  };
});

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

/** 库里那条对话：`count` 轮，每轮一个时间、一段 markdown 回答（同 exp 那条长对话的样子，只是短一点）。 */
const STORED_TIMES = Array.from({ length: 6 }, (_, at) => `2026-11-0${at + 1}T08:00:00.000Z`);
const STORED = {
  rounds: STORED_TIMES.map((createdAt, at) => ({
    id: `srv-${at}`,
    userMessage: `第 ${at + 1} 轮的问题`,
    assistantText: `## 第${at}节\n\n- **要点${at}**：说明文字，带一点 \`代码\` 和 *强调*。\n\n| 列一 | 列二 |\n|---|---|\n| 甲${at} | 乙${at} |\n`,
    toolCalls: [],
    ended: null,
    createdAt,
  })),
};

/** 一段一段流进来的回答：`push` 再流一段，`finish` 收尾。 */
function streaming(threadId: string) {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
      started.enqueue(
        encoder.encode(
          frames([
            { type: "RUN_STARTED", threadId, runId: "r-stream" },
            { type: "TEXT_MESSAGE_START", messageId: "am-stream", role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: "am-stream", delta: "先流进来一段，" },
          ]),
        ),
      );
    },
  });
  return {
    response: new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
    push: (delta: string) => controller?.enqueue(encoder.encode(frames([{ type: "TEXT_MESSAGE_CONTENT", messageId: "am-stream", delta }]))),
    finish: () => {
      controller?.enqueue(
        encoder.encode(
          frames([
            { type: "TEXT_MESSAGE_END", messageId: "am-stream" },
            { type: "RUN_FINISHED", threadId, runId: "r-stream" },
          ]),
        ),
      );
      controller?.close();
    },
  };
}

function stub(chat: (threadId: string) => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.includes("/agent/threads/")) return json(200, STORED);
      if (url.includes("/agent/runs/")) return json(200, { runId: "x", settled: true, adopted: [] });
      if (url.includes("/agent/chat")) {
        if (init?.body === undefined || init.body === null) return json(400, { detail: "request body must be non-empty JSON" });
        return chat((init.headers as Record<string, string>)["x-agent-thread-id"]);
      }
      return json(404, { detail: `没有预料到的请求：${url}` });
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function thread() {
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
    />
  );
}

const box = () => screen.getByLabelText("对这一章说点什么") as HTMLTextAreaElement;
const storedDrawn = () => seen.times.filter((iso) => STORED_TIMES.includes(iso));

/**
 * 长对话不卡（EXP-BATCH3 单 14 · U3，exp `review-collab-ui.md` 第 3 节）：输入框里的字不住在画全部轮的那一层（`chatDrafts.ts`），每一轮照 props memo
 * （`CollabRound`）。~~每打一个字、每流进一段，全部轮重画~~——exp 在 153 轮、每轮 5.4k 字的对话上量到每个字约 1 秒，流一段回答页面卡 18 秒。
 */
describe("长对话：打字不画对话、流进一段只画那一轮（EXP-BATCH3 单 14 · U3）", () => {
  it("在框里打字：对话那一层一次都不重画，库里那几轮一轮都不重画；框里是打的字", async () => {
    stub((threadId) => streaming(threadId).response);
    render(thread());
    await waitFor(() => expect(screen.getByText("第 6 轮的问题")).toBeInTheDocument());
    // 先确认探针接着：开对话那一下画过这几轮、拼过轮。
    expect(storedDrawn().length).toBeGreaterThanOrEqual(STORED_TIMES.length);
    expect(seen.merges).toBeGreaterThan(0);
    seen.merges = 0;
    seen.times.length = 0;
    fireEvent.change(box(), { target: { value: "雨" } });
    fireEvent.change(box(), { target: { value: "雨夜" } });
    fireEvent.change(box(), { target: { value: "雨夜灯笼" } });
    expect(box().value).toBe("雨夜灯笼");
    expect(seen.merges).toBe(0);
    expect(storedDrawn()).toEqual([]);
  });

  it("流进一段回答：库里那几轮一轮都不重画（只画正在流的那一轮）", async () => {
    let stream: ReturnType<typeof streaming> | null = null;
    stub((threadId) => {
      stream = streaming(threadId);
      return stream.response;
    });
    render(thread());
    await waitFor(() => expect(screen.getByText("第 6 轮的问题")).toBeInTheDocument());
    fireEvent.change(box(), { target: { value: "说一段长的" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByText(/先流进来一段/)).toBeInTheDocument());
    seen.merges = 0;
    seen.times.length = 0;
    await act(async () => {
      (stream as ReturnType<typeof streaming> | null)?.push("再流进来一段。");
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(screen.getByText(/再流进来一段/)).toBeInTheDocument());
    // 那一层是重画了的（流进来的字要画上去）——探针看得见这一拍。
    expect(seen.merges).toBeGreaterThan(0);
    expect(storedDrawn()).toEqual([]);
    await act(async () => {
      (stream as ReturnType<typeof streaming> | null)?.finish();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  });
});
