import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModeChange } from "../api/aiMode";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { modelChangesBeforeRounds, modelChangeText, type PickedModel } from "./modelChanges";
import type { RoundModelInfo } from "./roundUsage";

/*
  换模型、换思维链强度那一行（作者 10-27：「现在切换模型，切换思维链强度的时候，也要加这种分隔符」；单子 order-fe-model-change-line）。按相邻两轮作者选的比，
  不比实际回话的；画在后一轮上面、换档那一行下面。字一律写死（不从函数里拼），走真后端的在 e2e `model-change-line.spec.ts`。
*/

afterEach(() => {
  vi.unstubAllGlobals();
});

const picked = (model: string | null, effort: string | null, profileName: string | null = "桩"): PickedModel => ({ profileName, model, reasoningEffort: effort });
const info = (model: string | null, effort: string | null, extra: Partial<RoundModelInfo> = {}): RoundModelInfo => ({
  profileName: "桩",
  model,
  reasoningEffort: effort,
  sentEfforts: effort === null ? [] : [effort],
  responded: model === null ? [] : [{ name: model, requests: 1 }],
  ...extra,
});

describe("比的那个函数", () => {
  it("一样 → 不画", () => {
    expect(modelChangeText(picked("gemini-4-argon", "medium"), picked("gemini-4-argon", "medium"))).toBeNull();
  });

  it("换模型 → 「模型从「A」换到「B」」", () => {
    expect(modelChangeText(picked("gemini-4-argon", "medium"), picked("claude-opus-5-5", "medium"))).toBe("模型从「gemini-4-argon」换到「claude-opus-5-5」");
  });

  it("换强度 → 「思维链强度从「mid」换到「high」」（档位用底栏那五个词）", () => {
    expect(modelChangeText(picked("gemini-4-argon", "medium"), picked("gemini-4-argon", "high"))).toBe("思维链强度从「mid」换到「high」");
  });

  it("两样都换 → 一行，中间一个逗号", () => {
    expect(modelChangeText(picked("gemini-4-argon", "medium"), picked("claude-opus-5-5", "xhigh"))).toBe(
      "模型从「gemini-4-argon」换到「claude-opus-5-5」，思维链强度从「mid」换到「xhigh」",
    );
  });

  it("一边是 null → 那一样不比；两样都比不了 → 不画", () => {
    expect(modelChangeText(picked(null, "medium"), picked("claude-opus-5-5", "high"))).toBe("思维链强度从「mid」换到「high」");
    expect(modelChangeText(picked("gemini-4-argon", null), picked("claude-opus-5-5", "high"))).toBe("模型从「gemini-4-argon」换到「claude-opus-5-5」");
    expect(modelChangeText(picked(null, null), picked("claude-opus-5-5", "high"))).toBeNull();
  });

  it("档案换了、模型名一样 → 画，模型那一格带档案名", () => {
    expect(modelChangeText(picked("gemini-4-argon", "medium", "桩"), picked("gemini-4-argon", "medium", "中转"))).toBe(
      "模型从「桩 · gemini-4-argon」换到「中转 · gemini-4-argon」",
    );
  });

  it("选的没变、实际回话的变了 → 不画（抬头上「选的 X · 实际 Y」已经写了）", () => {
    const rounds = [
      { model: info("gemini-4-argon", "medium", { responded: [{ name: "gemini-4-argon", requests: 1 }] }) },
      { model: info("gemini-4-argon", "medium", { responded: [{ name: "served-x", requests: 2 }], sentEfforts: ["low"] }) },
    ];
    expect(modelChangesBeforeRounds(rounds).size).toBe(0);
  });
});

describe("每一轮上面画不画", () => {
  it("A·mid → A·high → B·high：第二轮上面是强度那一行，第三轮上面是模型那一行，第一轮上面没有", () => {
    const placed = modelChangesBeforeRounds([
      { model: info("gemini-4-argon", "medium") },
      { model: info("gemini-4-argon", "high") },
      { model: info("claude-opus-5-5", "high") },
    ]);
    expect([...placed.entries()]).toEqual([
      [1, "思维链强度从「mid」换到「high」"],
      [2, "模型从「gemini-4-argon」换到「claude-opus-5-5」"],
    ]);
  });

  it("中间夹一轮老轮次（没有记录）：跟再前面那一条有记录的比；老轮次自己上面不画", () => {
    const archived: RoundModelInfo = { profileName: null, model: null, reasoningEffort: null, sentEfforts: [], responded: [{ name: "served-x", requests: 1 }] };
    const placed = modelChangesBeforeRounds([{ model: info("gemini-4-argon", "medium") }, { model: archived }, { model: null }, { model: info("claude-opus-5-5", "medium") }]);
    expect([...placed.entries()]).toEqual([[3, "模型从「gemini-4-argon」换到「claude-opus-5-5」"]]);
  });
});

// ---------------------------------------------------------------------------
// 画在对话里
// ---------------------------------------------------------------------------

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const THREAD = threadIdForFocus(FOCUS);

const MODEL_SETTINGS = {
  models: [{ qualified: "p1:chat-big", profileId: "p1", providerName: "桩", model: "chat-big" }],
  model: "p1:chat-big",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: null,
  profiles: [
    {
      id: "p1", name: "桩", baseUrl: "http://127.0.0.1:9/v1", apiKey: { configured: false, hint: null },
      enabledModels: ["chat-big"], availableModels: ["chat-big"], keyless: true, enabled: true, protocol: "openai",
    },
  ],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const T = (minute: number) => `2026-10-27T10:${String(minute).padStart(2, "0")}:00+00:00`;

/** 库里那条对话：三轮（10:00 A·mid、10:05 A·high、10:10 B·high），带着给的那几次换档。 */
function stubThread(modeChanges: ModeChange[]) {
  const said = (id: string, minute: number, model: string, effort: string) => ({
    id,
    userMessage: `第 ${id} 句`,
    contextText: "",
    segments: [{ kind: "text", text: `回 ${id}` }],
    assistantText: `回 ${id}`,
    createdAt: T(minute),
    mode: "review",
    model: { source: "request", profileName: "桩", model, reasoningEffort: effort, sentEfforts: [effort], responded: [{ name: model, requests: 1 }] },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.endsWith("/handoffs")) return json(200, []);
      if (url.includes("/agent/threads/")) {
        return json(200, {
          threadId: THREAD,
          focus: FOCUS,
          rounds: [said("r1", 0, "gemini-4-argon", "medium"), said("r2", 5, "gemini-4-argon", "high"), said("r3", 10, "claude-opus-5-5", "high")],
          modeChanges,
        });
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
}

function renderThread() {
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
    />,
  );
}

/** 屏幕上从上到下：每一轮 `round:<下标>`，换档那一行 `mode`，换模型那一行 `model:<字>`。 */
const order = () =>
  [...document.querySelectorAll("[data-round-index], [data-mode-change], [data-model-change]")].map((node) =>
    node.hasAttribute("data-model-change")
      ? `model:${node.textContent}`
      : node.hasAttribute("data-mode-change")
        ? "mode"
        : `round:${node.getAttribute("data-round-index")}`,
  );

describe("画在对话里", () => {
  it("A·mid → A·high → B·high：强度那一行在第一、二轮之间，模型那一行在第二、三轮之间，都在后一轮上面", async () => {
    stubThread([]);
    renderThread();
    await waitFor(() => expect(document.querySelectorAll("[data-round-index]")).toHaveLength(3));
    expect(order()).toEqual([
      "round:0",
      "model:思维链强度从「mid」换到「high」",
      "round:1",
      "model:模型从「gemini-4-argon」换到「claude-opus-5-5」",
      "round:2",
    ]);
  });

  it("同一处两轮之间既换了档又换了模型：换档那一行在上，换模型那一行紧挨着这一轮", async () => {
    stubThread([{ at: T(7), from: "review", to: "continuous" }]);
    renderThread();
    await waitFor(() => expect(document.querySelectorAll("[data-round-index]")).toHaveLength(3));
    expect(order()).toEqual([
      "round:0",
      "model:思维链强度从「mid」换到「high」",
      "round:1",
      "mode",
      "model:模型从「gemini-4-argon」换到「claude-opus-5-5」",
      "round:2",
    ]);
  });
});
