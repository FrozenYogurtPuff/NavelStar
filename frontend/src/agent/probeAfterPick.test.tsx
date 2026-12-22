import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";

/**
 * 在协作框底下换成能用的模型之后，「对话暂时停用」当场消失（作者 10-05）。
 *
 * 作者原话：「当我将对话使用的模型provider在设置中disable后，回到对话界面文本框会显示对话暂时停用。但是当我切换下侧
 * 选择新的正常可用的模型后，这个暂时停用的显示不会马上消失，需要再切换转移焦点才能消失。」
 *
 * 停用那一格由 `CollabThread` 那次 `probeModel()` 决定，探测只在「共用的那份设置变了」时重来。选择器换模型发的是
 * `PUT /settings/agent`，**写完不重读共用那一份**（有意的，见 `settings/hotRefresh.test.tsx`「在选择器里换模型，不会把面板
 * 里还没保存的草稿冲掉」），于是探测不知道该重来，提示要等别的事碰巧刷新它。
 *
 * **每一条都不碰焦点**：不 `focus`、不 `blur`、不点别处——作者报的正是「要转移焦点才消失」。
 */

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };

const OFF = "pa";
const ON = "pb";
const OFF_MODEL = `${OFF}:gpt-off`;
const ON_MODEL = `${ON}:gpt-on`;
const OFF_REASON = "模型“gpt-off”所在的档案“停用的档”已停用";
const NOT_CONFIGURED = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/**
 * 一个有记忆的后端，两档：`pa` 停用、`pb` 启用。这本书一开始钉在停用那一档的模型上。
 *
 * 探测照后端的顺序答：钉着的模型在一档启用了的档案里、而且那一档勾着它 → 配好了（空请求体那一句 400，同
 * `modelHotRefresh.test.tsx` 的桩）；钉着的在停用的档上 → `503 model_unavailable` 带那一句；一个都没钉 → `503 model_not_configured`。
 */
function twoProfiles(options: { failAgentWrite?: boolean } = {}) {
  const state = { model: OFF_MODEL as string | null, reasoningEffort: "medium" as string | null };
  const probes: string[] = [];
  const profiles = [
    { id: OFF, name: "停用的档", baseUrl: "https://off.example.com/v1", apiKey: { configured: true, hint: "…aaaa" },
      enabledModels: ["gpt-off"], availableModels: ["gpt-off"], keyless: false, enabled: false, protocol: "openai" },
    { id: ON, name: "能用的档", baseUrl: "https://on.example.com/v1", apiKey: { configured: true, hint: "…bbbb" },
      enabledModels: ["gpt-on"], availableModels: ["gpt-on"], keyless: false, enabled: true, protocol: "openai" },
  ];
  const usable = (model: string | null) =>
    model !== null &&
    profiles.some((one) => one.enabled && model === `${one.id}:${one.enabledModels[0]}`);
  const view = () => ({
    models: profiles
      .filter((one) => one.enabled)
      .flatMap((one) => one.enabledModels.map((model) => ({ qualified: `${one.id}:${model}`, profileId: one.id, providerName: one.name, model }))),
    model: state.model,
    modelStatus:
      state.model === null
        ? { usable: false, reason: "这本书还没有选择模型" }
        : usable(state.model)
          ? { usable: true, reason: null }
          : { usable: false, reason: OFF_REASON },
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    writerModel: null,
    writerReasoningEffort: null,
    writerModelStatus: { usable: true, reason: null },
    reasoningEffort: state.reasoningEffort,
    configPath: "/Users/an/.config/navelstar/settings.json",
    profiles,
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/settings/model")) return json(200, view());
      if (url.endsWith("/settings/agent") && method === "PUT") {
        if (options.failAgentWrite) return json(500, { detail: "写不进去" });
        const body = JSON.parse(String(init?.body)) as { model: string | null; reasoningEffort: string | null };
        state.model = body.model;
        state.reasoningEffort = body.reasoningEffort;
        return json(200, { saved: true });
      }
      if (url.includes("/agent/threads/")) return json(404, { detail: "Not Found" });
      if (url.includes("/agent/model-status")) {
        // 探模型配没配（BACKUP2：只读的 GET；~~空请求体的 POST /agent/chat~~）。
        probes.push(state.model ?? "(none)");
        if (state.model === null) return json(503, { error: "model_not_configured", detail: NOT_CONFIGURED });
        if (!usable(state.model)) return json(503, { error: "model_unavailable", detail: OFF_REASON });
        return json(200, { configured: true });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return { state, probes };
}

function renderThread() {
  return render(
    <CollabThread
      focus={FOCUS}
      threadId={threadIdForFocus(FOCUS)}
      includeRecap
      contextText={"【正在参考】\n- 设定卡 · 沈砚"}
      nowTimeId={null}
      lookupChapterName={() => null}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => {}}
    />,
  );
}

const thread = () => screen.getByTestId("collab-thread");
const picker = () => screen.getByLabelText("这本书用哪个模型");

/** 起点：钉在停用那一档上，协作框停用、探测说「不可用」。 */
async function disabledAtStart() {
  await waitFor(() => expect(thread()).toHaveAttribute("data-model-probe", "unavailable"));
  expect(screen.getByText("对话暂时停用")).toBeInTheDocument();
  // 告示里那一句（选择器里那个孤儿项也写着同一句，那是它的标签，不算）。
  expect(screen.getByText(OFF_REASON, { selector: "p" })).toBeInTheDocument();
  expect(picker()).toHaveValue(OFF_MODEL);
}

describe("协作框底下换模型之后，停用那一格当场跟上", () => {
  /**
   * 证伪：「选择器写完不让探测重来」——红在等 `configured` 那一句（停在 `unavailable`，提示还挂着）。
   */
  it("换成能用的模型：不动焦点，「对话暂时停用」消失、探测变成 configured", async () => {
    const { state, probes } = twoProfiles();
    renderThread();
    await disabledAtStart();
    const before = probes.length;

    fireEvent.change(picker(), { target: { value: ON_MODEL } });

    await waitFor(() => expect(state.model).toBe(ON_MODEL));
    await waitFor(() => expect(thread()).toHaveAttribute("data-model-probe", "configured"));
    expect(screen.queryByText("对话暂时停用")).toBeNull();
    // 探测真的重来了一次，问的是写进去之后那一个——不是别的什么碰巧刷新了它。
    expect(probes.slice(before)).toContain(ON_MODEL);
    expect(document.activeElement).toBe(document.body);
  });

  it("反向：换成同样不能用的（未指定模型），提示还在，说的是那一种的话", async () => {
    const { state, probes } = twoProfiles();
    renderThread();
    await disabledAtStart();
    const before = probes.length;

    fireEvent.change(picker(), { target: { value: "" } });

    await waitFor(() => expect(state.model).toBeNull());
    // 探测重来了，答的是「没配模型」：停用照旧，只是换了一种说法。
    await waitFor(() => expect(thread()).toHaveAttribute("data-model-probe", "not_configured"));
    expect(probes.slice(before)).toContain("(none)");
    expect(screen.getByText("对话暂时停用")).toBeInTheDocument();
  });

  it("写失败：提示照旧、探测不说能用，选择器退回原来那一个", async () => {
    const { state } = twoProfiles({ failAgentWrite: true });
    renderThread();
    await disabledAtStart();

    fireEvent.change(picker(), { target: { value: ON_MODEL } });

    await waitFor(() => expect(screen.getByText(/没能换：/)).toBeInTheDocument());
    expect(state.model).toBe(OFF_MODEL);
    expect(picker()).toHaveValue(OFF_MODEL);
    expect(thread()).toHaveAttribute("data-model-probe", "unavailable");
    expect(screen.getByText("对话暂时停用")).toBeInTheDocument();
  });
});
