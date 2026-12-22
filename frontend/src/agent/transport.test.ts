import { describe, expect, it, vi } from "vitest";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";
import type { ChatFailure } from "./errors";
import type { AgentFocus } from "./focus";
import { pickAgent } from "../settings/store";
import {
  AGENT_CHAT_URL,
  loadStoredThread,
  makeChatFetch,
  NavelStarAgent,
  probeModel,
  type RunParams,
} from "./transport";

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };

const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";

/** 一段能被 AG-UI 客户端读完的最小 SSE 流：开始，结束。 */
function sseResponse(runId = "r1", threadId = "chapter:c1"): Response {
  const events = [
    { type: "RUN_STARTED", threadId, runId },
    { type: "RUN_FINISHED", threadId, runId },
  ];
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function runOnce(params: RunParams, capture: RequestInit[]): Promise<void> {
  const agent = new NavelStarAgent({
    url: AGENT_CHAT_URL,
    threadId: params.threadId,
    params,
    fetch: async (_url, init) => {
      capture.push(init);
      return sseResponse();
    },
  });
  agent.addMessage({ id: "m1", role: "user", content: "沈砚是谁？" });
  await agent.runAgent();
}

describe("请求真正带出去的东西", () => {
  it("开场上下文清单走 forwardedProps.contextText —— 唯一一条通道", async () => {
    // 走错通道不报错：清单既不进模型也不落库，界面上还照样显示已送出。所以这
    // 一条要在真跑一轮之后从请求体里读出来，不能只看我们「打算」放哪。
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: "t3",
        contextText: "【正在参考】\n- 设定卡 · 沈砚", includeRecap: true, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null }
      },
      capture,
    );

    expect(capture).toHaveLength(1);
    const body = JSON.parse(String(capture[0].body));
    expect(body.forwardedProps.contextText).toBe("【正在参考】\n- 设定卡 · 沈砚");
  });

  it("第 6 批收官后不再在 forwardedProps 里带过渡字段 canDecide（全部 69 类由后端直接采纳）", async () => {
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: "t3",
        contextText: "", includeRecap: false, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null }
      },
      capture,
    );
    expect("canDecide" in JSON.parse(String(capture[0].body)).forwardedProps).toBe(false);
  });

  it("这一轮开场带全文的那几档守则走 forwardedProps.ruleScopes；没给就整格不带（作者 10-21 使用意见第 8 条）", async () => {
    // 后端照它判写那一类内容的工具返回里要不要再附守则全文：带错通道不报错，只是该附的附不上、不该附的重复附。断言落在请求体上。
    const once = { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null };
    const capture: RequestInit[] = [];
    await runOnce({ threadId: "chapter:c1", focus: FOCUS, nowTimeId: "t3", contextText: "", includeRecap: true, ruleScopes: ["setting"], once }, capture);
    await runOnce({ threadId: "chapter:c1", focus: FOCUS, nowTimeId: "t3", contextText: "", includeRecap: true, ruleScopes: [], once }, capture);
    await runOnce({ threadId: "chapter:c1", focus: FOCUS, nowTimeId: "t3", contextText: "", includeRecap: true, once }, capture);
    const sent = capture.map((init) => JSON.parse(String(init.body)).forwardedProps);
    expect(sent[0].ruleScopes).toEqual(["setting"]);
    expect(sent[1].ruleScopes).toEqual([]);
    expect("ruleScopes" in sent[2]).toBe(false);
  });

  it("「在此基础上继续修改」那一轮，基于哪一条走 forwardedProps.derivedFromItemId", async () => {
    // 和 contextText 同一条理由：走错通道不报错——这一轮照样有回答、照样落库，只是
    // 新出的那几条提议身上没有「由哪一版改出」，两版并排那一套从此全线哑掉，而屏幕
    // 上看不出任何异样。所以断言落在真发出去的请求体上。
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: null,
        contextText: "", includeRecap: true,
        once: { derivedFromItemId: "item-1", direction: null, forcedSkillIds: [], quote: null }
      },
      capture,
    );
    expect(JSON.parse(String(capture[0].body)).forwardedProps.derivedFromItemId).toBe("item-1");
  });

  it("@ 点名的几样走 forwardedProps.mentions（只交合同那五格）；没点名整格不带（作者 11-21，单子 order-mention-link）", async () => {
    const capture: RequestInit[] = [];
    const base = { threadId: "chapter:c1", focus: FOCUS, nowTimeId: null, contextText: "", includeRecap: true };
    const once = { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null };
    const named = { kind: "concept" as const, targetId: "k4", label: "北衙", start: 2, end: 5 };
    // 多一格框里才用的（key 之类）也不带出去。
    await runOnce({ ...base, once: { ...once, mentions: [{ ...named, key: "m1" } as typeof named] } }, capture);
    await runOnce({ ...base, once: { ...once, mentions: [] } }, capture);
    await runOnce({ ...base, once }, capture);
    const sent = capture.map((init) => JSON.parse(String(init.body)).forwardedProps);
    expect(sent[0].mentions).toEqual([named]);
    expect("mentions" in sent[1]).toBe(false);
    expect("mentions" in sent[2]).toBe(false);
  });

  it("作者点了一个方向：那一条的 id 走 forwardedProps.chosenDirectionId", async () => {
    // 同 `derivedFromItemId`：走错通道不报错——这一轮照样有回答，只是模型不知道作者
    // 选了哪个方向，于是它自己挑一个写，而屏幕上看不出差别。
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: null,
        contextText: "", includeRecap: true,
        once: { derivedFromItemId: null, direction: { kind: "offered", id: "d2" }, forcedSkillIds: [], quote: null },
      },
      capture,
    );
    expect(JSON.parse(String(capture[0].body)).forwardedProps.chosenDirectionId).toBe("d2");
  });

  it("「其他：我自己说」：带 customDirection: true，不带 chosenDirectionId", async () => {
    // 作者 2026-09-28；两边的约定 CONTROL 定。漏了这一格不报错——这一轮照样有回答，只是后端不知道作者没选那几个方向，模型可能
    // 又给一轮方向。
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: null,
        contextText: "", includeRecap: true,
        once: { derivedFromItemId: null, direction: { kind: "custom" }, forcedSkillIds: [], quote: null },
      },
      capture,
    );
    const forwarded = JSON.parse(String(capture[0].body)).forwardedProps;
    expect(forwarded.customDirection).toBe(true);
    expect(forwarded).not.toHaveProperty("chosenDirectionId");
  });

  it("没选方向的那一轮整格不带", async () => {
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: null,
        contextText: "", includeRecap: true,
        once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null },
      },
      capture,
    );
    expect(JSON.parse(String(capture[0].body)).forwardedProps).not.toHaveProperty(
      "chosenDirectionId",
    );
    expect(JSON.parse(String(capture[0].body)).forwardedProps).not.toHaveProperty("customDirection");
  });

  it("普通的一轮整格不带，不是带一个 null", async () => {
    /*
      这一条守的是**服务端那一侧的判法**：`backend/agent.py` 的 `_derived_from_item_id`
      按「键在不在」判，键在而值不是非空字符串就抛错 → 整轮 400。所以带 `null` 不等于
      没带，是把每一轮普通对话都打死。

      断言写成 `not.toHaveProperty`，不写成 `toBeNull`：后者在「带了一个 null」时是绿的，
      而那正是要防的那一种。
    */
    const capture: RequestInit[] = [];
    await runOnce(
      {
        threadId: "chapter:c1",
        focus: FOCUS,
        nowTimeId: null,
        contextText: "", includeRecap: true,
        once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null }
      },
      capture,
    );
    expect(JSON.parse(String(capture[0].body)).forwardedProps).not.toHaveProperty(
      "derivedFromItemId",
    );
  });

  it("作者在「上下文」里点名的技能走 forwardedProps.forcedSkillIds；没点名整格不带", async () => {
    // 作者 10-10「本轮直接带上的技能」。后端按「键在不在」判；空数组也当没点名，所以干脆不带。
    const capture: RequestInit[] = [];
    const base = { threadId: "chapter:c1", focus: FOCUS, nowTimeId: null, contextText: "", includeRecap: true };
    await runOnce({ ...base, once: { derivedFromItemId: null, direction: null, forcedSkillIds: ["卷纲规划", "review"], quote: null } }, capture);
    await runOnce({ ...base, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null } }, capture);
    const [picked, none] = capture.map((init) => JSON.parse(String(init.body)).forwardedProps);
    expect(picked.forcedSkillIds).toEqual(["卷纲规划", "review"]);
    expect(none).not.toHaveProperty("forcedSkillIds");
  });

  it("焦点与脉络与此刻都在 header 上，焦点是那个稳定的写法", async () => {
    const capture: RequestInit[] = [];
    await runOnce(
      { threadId: "chapter:c1", focus: FOCUS, nowTimeId: "t3", contextText: "", includeRecap: true, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null } },
      capture,
    );
    const headers = capture[0].headers as Record<string, string>;
    expect(headers["x-agent-thread-id"]).toBe("chapter:c1");
    expect(headers["x-agent-focus"]).toBe('{"id":"c1","kind":"chapter"}');
    expect(headers["x-agent-now-time-id"]).toBe("t3");
  });

  it("此刻是「初始」时不带那个头", async () => {
    const capture: RequestInit[] = [];
    await runOnce(
      { threadId: "chapter:c1", focus: FOCUS, nowTimeId: null, contextText: "", includeRecap: true, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null } },
      capture,
    );
    expect(capture[0].headers as Record<string, string>).not.toHaveProperty(
      "x-agent-now-time-id",
    );
  });

  it("就算上游声明了前端工具，也不会送出去", async () => {
    // 服务端会把请求体里的 tools 清空，模型只看得见服务端那五个只读工具；送了
    // 不报错，只是永远不会被调用。
    //
    // 这一条**必须让 input.tools 非空**才有意义：`prepareRunAgentInput` 默认就
    // 给空数组，拿默认值去断言「是空的」，删掉清空逻辑照样绿——那是一个不会红
    // 的检查。实测过：第一版就是那样写的，删掉 `tools: []` 一条都没红。
    const capture: RequestInit[] = [];
    const params: RunParams = {
      threadId: "chapter:c1",
      focus: FOCUS,
      nowTimeId: null,
      contextText: "", includeRecap: true, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null }
    };
    const agent = new NavelStarAgent({
      url: AGENT_CHAT_URL,
      threadId: params.threadId,
      params,
      fetch: async (_url, init) => {
        capture.push(init);
        return sseResponse();
      },
    });
    agent.addMessage({ id: "m1", role: "user", content: "q" });
    await agent.runAgent({
      tools: [{ name: "前端工具", description: "不该被送出去", parameters: {} }],
    });
    expect(JSON.parse(String(capture[0].body)).tools).toEqual([]);
  });

  it("换了此刻之后发的那一轮用新的此刻，不是构造时那个", async () => {
    // params 是活的引用，正是为了这件事。抄一份快照的话，作者改了此刻再问一句，
    // 工具答的还是旧的那一刻——而两边都不会报错。
    const capture: RequestInit[] = [];
    const params: RunParams = {
      threadId: "chapter:c1",
      focus: FOCUS,
      nowTimeId: "t1",
      contextText: "旧清单", includeRecap: true, once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null }
    };
    const agent = new NavelStarAgent({
      url: AGENT_CHAT_URL,
      threadId: params.threadId,
      params,
      fetch: async (_url, init) => {
        capture.push(init);
        return sseResponse();
      },
    });
    agent.addMessage({ id: "m1", role: "user", content: "一" });
    await agent.runAgent();

    params.nowTimeId = "t9";
    params.contextText = "新清单";
    agent.addMessage({ id: "m2", role: "user", content: "二" });
    await agent.runAgent();

    expect(capture).toHaveLength(2);
    expect((capture[0].headers as Record<string, string>)["x-agent-now-time-id"]).toBe("t1");
    expect((capture[1].headers as Record<string, string>)["x-agent-now-time-id"]).toBe("t9");
    expect(JSON.parse(String(capture[1].body)).forwardedProps.contextText).toBe("新清单");
  });
});

describe("失败在 fetch 这一层就被认出来", () => {
  it("未知的 409 落到通用失败，保留服务端说明且响应照样往下走", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => jsonResponse(409, { detail: "服务端拒绝了这次协作请求" }),
    );
    const response = await wrapped(AGENT_CHAT_URL, {});
    expect(response.status).toBe(409);
    expect(seen).toEqual([
      {
        kind: "other",
        message: "服务端拒绝了这次协作请求",
        remedy: null,
        disablesChat: false,
      },
    ]);
  });

  it("422 认成协作历史读不动", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => jsonResponse(422, { detail: HISTORY_SENTENCE }),
    );
    await wrapped(AGENT_CHAT_URL, {});
    expect(seen[0].kind).toBe("history_unreadable");
    expect(seen[0].message).toBe(HISTORY_SENTENCE);
  });

  it("成功的那一次不报任何失败", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => sseResponse(),
    );
    await wrapped(AGENT_CHAT_URL, {});
    expect(seen).toEqual([]);
  });

  it("连不上时先报一声再把错抛回去", async () => {
    const seen: ChatFailure[] = [];
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => {
        throw new TypeError("Failed to fetch");
      },
    );
    await expect(wrapped(AGENT_CHAT_URL, {})).rejects.toThrow("Failed to fetch");
    expect(seen[0].kind).toBe("unreachable");
  });

  // EXP-BATCH3 单 13 · U7：后端还没开流（响应头还没回）作者就按了停止——请求是被 abort 的，不是连不上：一句失败都不报，错照旧抛回去（这一轮只是「已停止」）。
  it("还没开流就被停掉（signal 已经 abort）：不报「连不上本机后端」，错照旧抛回去", async () => {
    const seen: ChatFailure[] = [];
    const controller = new AbortController();
    const wrapped = makeChatFetch(
      (failure) => seen.push(failure),
      async () => {
        controller.abort();
        throw new DOMException("The operation was aborted.", "AbortError");
      },
    );
    await expect(wrapped(AGENT_CHAT_URL, { signal: controller.signal })).rejects.toThrow("aborted");
    expect(seen).toEqual([]);
  });
});

describe("模型配没配 —— 零副作用探测", () => {
  it("只读的 GET /agent/model-status，只在明确的 503 上判「没配」", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(503, {
        error: "model_not_configured",
        detail: "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL",
      }),
    );
    const probe = await probeModel(fetchMock as unknown as typeof fetch);
    // 「还没配模型」这一句由前端说，不转发后端那句已经过时的 detail
    // （它指的是设置面板落地之前的那两个环境变量）——见 `errors.ts`。
    expect(probe).toEqual({ kind: "not_configured", message: MODEL_NOT_CONFIGURED_SENTENCE });
    // 探测走只读的 GET（BACKUP2 第 2 条）：~~空的 POST /agent/chat~~ 那条标着打点，打开书就多一份「当天第一次改动前」。
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/agent/model-status");
    expect(init.method ?? "GET").toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("配了模型回 200，那算「配了」；老后端没有这条路回 404，也当配了", async () => {
    for (const answer of [jsonResponse(200, { configured: true }), jsonResponse(404, { detail: "Not Found" })]) {
      const probe = await probeModel((async () => answer) as typeof fetch);
      expect(probe).toEqual({ kind: "configured" });
    }
  });

  it("配了、但这本书那个本机没启用 → unavailable，不是 not_configured", async () => {
    const probe = await probeModel(
      (async () =>
        jsonResponse(503, {
          error: "model_unavailable",
          detail: "这本书指定的模型本机没有，请前往设置重新选择",
        })) as typeof fetch,
    );
    expect(probe).toEqual({
      kind: "unavailable",
      message: "这本书指定的模型本机没有，请前往设置重新选择",
    });
  });

  it("503 但不在那两个错误码里的不算「没配」", async () => {
    const probe = await probeModel(
      (async () => jsonResponse(503, { detail: "upstream busy" })) as typeof fetch,
    );
    expect(probe).toEqual({ kind: "configured" });
  });

  it("写入排队冲突也是 503，那不是模型的事", async () => {
    /*
      `backend/app.py:361` 的 `write_busy_handler` 返回 `503 {"error":"write_busy"}`。
      判据要是「状态码是不是 503」，一次正好撞上的写入冲突就会把整格对话停掉，并
      告诉作者「去配模型」——而他的模型一点问题都没有，配了也不会好。所以判据是
      **错误码白名单**，只认 `model_not_configured` 和 `model_unavailable`。
    */
    const probe = await probeModel(
      (async () =>
        jsonResponse(503, { error: "write_busy", detail: "另一处正在写入，请稍后再试" })) as typeof fetch,
    );
    expect(probe).toEqual({ kind: "configured" });
  });

  it("连不上和没配模型是两回事", async () => {
    const probe = await probeModel(
      (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    );
    expect(probe).toEqual({ kind: "unreachable" });
  });
});

describe("读回这条脉络已经发生过的轮次", () => {
  it("200 就照形状解析", async () => {
    const stored = await loadStoredThread(
      "chapter:c1",
      (async () =>
        jsonResponse(200, {
          rounds: [{ userMessage: "沈砚是谁？", assistantText: "他是……", toolCalls: [] }],
        })) as typeof fetch,
    );
    expect(stored.kind).toBe("ok");
    if (stored.kind !== "ok") return;
    expect(stored.rounds[0].question).toBe("沈砚是谁？");
  });

  it("404 是「这条脉络还没有过一轮」，可以安心画成空的", async () => {
    const stored = await loadStoredThread(
      "chapter:c1",
      (async () => jsonResponse(404, { detail: "Not Found" })) as typeof fetch,
    );
    expect(stored).toEqual({ kind: "absent" });
  });

  it("422 原样带出那句话，不当成空脉络", async () => {
    const stored = await loadStoredThread(
      "chapter:c1",
      (async () => jsonResponse(422, { detail: HISTORY_SENTENCE })) as typeof fetch,
    );
    expect(stored).toEqual({ kind: "unreadable", message: HISTORY_SENTENCE });
  });

  it("读失败是 unsupported，不是空脉络", async () => {
    // 一次 500 与「这条脉络还没说过话」在屏幕上必须不一样：后者是事实，前者是
    // 一次失败，而画成前者的话作者看到的是「我上次说的话没了」。
    const stored = await loadStoredThread(
      "chapter:c1",
      (async () => jsonResponse(500, { detail: "boom" })) as typeof fetch,
    );
    expect(stored).toEqual({ kind: "unsupported" });
  });

  it("连不上时也是 unsupported，不是空脉络", async () => {
    const stored = await loadStoredThread(
      "chapter:c1",
      (async () => {
        throw new TypeError("Failed to fetch");
      }) as typeof fetch,
    );
    expect(stored).toEqual({ kind: "unsupported" });
  });
});

/**
 * 这一轮用哪个模型、想多久随这一轮走（`forwardedProps.agentChoice`，作者 2026-10-15：「偶现切换模型不生效，或看似生效实则还在用之前
 * 模型」）：发出去这一刻选择器上的那一个，在 `requestInit` 里现读——不是建 agent 那一刻抄下来的。
 */
describe("agentChoice：发出去这一刻选着的模型", () => {
  const PARAMS: RunParams = {
    threadId: "chapter:c1",
    focus: FOCUS,
    nowTimeId: "t3",
    contextText: "",
    includeRecap: true,
    once: { derivedFromItemId: null, direction: null, forcedSkillIds: [], quote: null },
  };

  it("设置还没读回来、作者没选过：整格不带（后端照旧读设置）", async () => {
    const capture: RequestInit[] = [];
    await runOnce(PARAMS, capture);
    expect("agentChoice" in JSON.parse(String(capture[0].body)).forwardedProps).toBe(false);
  });

  it("同一个 agent 连发两轮，中间作者换了模型和思考深度：每一轮带的是它发出去那一刻选着的", async () => {
    const capture: RequestInit[] = [];
    const agent = new NavelStarAgent({
      url: AGENT_CHAT_URL,
      threadId: PARAMS.threadId,
      params: PARAMS,
      fetch: async (_url, init) => {
        capture.push(init);
        return sseResponse();
      },
    });
    pickAgent({ model: "p1:model-a", reasoningEffort: "medium" });
    agent.addMessage({ id: "m1", role: "user", content: "第一句" });
    await agent.runAgent();
    pickAgent({ model: "p1:model-b", reasoningEffort: "high" });
    agent.addMessage({ id: "m2", role: "user", content: "第二句" });
    await agent.runAgent();
    // 变异点：`agentChoice` 在建 agent 时抄一份 / 从共用那份快照里取，第二轮带的还是 model-a。
    expect(capture.map((one) => JSON.parse(String(one.body)).forwardedProps.agentChoice)).toEqual([
      { model: "p1:model-a", reasoningEffort: "medium" },
      { model: "p1:model-b", reasoningEffort: "high" },
    ]);
  });
});
