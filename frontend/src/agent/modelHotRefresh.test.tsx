import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { indexStatus } from "../settings/indexStatus.fixture";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import { ModelPanel } from "../settings/ModelPanel";
import { CollabThread } from "./CollabThread";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";
import { threadIdForFocus, type AgentFocus } from "./focus";

/**
 * D-2b：**配好模型之后，对话面板要热刷新。**
 *
 * 作者报的原话是「配好模型之后，没有热刷新，前端界面仍然显示对话暂时停用还没配
 * 模型」。根因和 A4（`settings/hotRefresh.test.tsx` 治的那个）是**同一个病根**：
 * 「这本书现在能不能说话」这个判断和它依据的那份设置之间没有通道。从前
 * `CollabThread` 把 `probeModel()` 和读历史合在一条 `useEffect(…, [threadId])` 里
 * ——**一条脉络只探一次**，作者在设置里把模型配好之后，没有任何东西让它再探一遍，
 * 于是 `probe.kind` 一直停在 `not_configured`，「对话暂时停用」就一直挂着。
 *
 * 修的路子照 A4 那条走：两个组件读的是 `settings/store.ts` **同一份**，那一份变了
 * （`ModelPanel` 保存后 `reloadModelSettings()`），这一格就知道自己手上的探测结果
 * 过期了。**没有第二套通知机制**——第二个 describe 是那句话的守卫。
 *
 * 所以这个文件把 `ModelPanel` 和 `CollabThread` **渲染进同一棵树**，走一遍作者的
 * 操作，然后去看那句「对话暂时停用」还在不在。这一点是全部重量所在：
 *
 * - 只渲染 `CollabThread` 断言「store 变了它就重探」，那是在测实现，不是测那件事。
 * - 只渲染 `ModelPanel` 断言「保存后面板自己更新了」，它从前就是对的。
 *
 * 证伪口径跟着定死：把 `CollabThread` 那条订阅退回成 `useEffect(…, [threadId])`
 * 只探一次，**下面第一条必须红**。不红就说明它测的不是同步，是别的什么。
 */

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const BASE_URL = "https://api.example.com/v1";
const NEW_MODEL = "qwen2.5-32b-instruct";
/** 后端 `agent.py` 现在还在说的那句。前端**不转发**它，见 `errors.ts`。 */
const STALE_MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";

const PROFILE_ID = "p1";
const PROVIDER = "本机";

type Stored = {
  baseUrl: string;
  keyConfigured: boolean;
  enabledModels: string[];
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 一个**有记忆**的后端：`PUT` 进去的东西，下一次 `GET /settings/model` 读得回来，
 * 而且**下一次探测的答复也跟着变**。
 *
 * 用固定响应桩不行，理由和 A4 那份一字不差：那种桩下「保存之后后端的说法变了」
 * 这件事根本没发生过，屏幕上那句「对话暂时停用」之所以消失只可能是别的原因——
 * 测试会绿，作者的 bug 一个字没修。
 *
 * 「算不算配好了」这里定成 **Base URL 非空 + key 配过 + 启用池非空**。这不是在
 * 复刻后端 `settings.py:configured_model()` 的那条规则（那条归后端，前端一个字都
 * 不该知道），只是给这个桩一条说得清的界线：这个文件问的是**探测的答复变了之后
 * 界面跟不跟**，不是「什么才算配好」。
 */
function statefulBackend(initial?: Partial<Stored>) {
  const state: Stored = {
    baseUrl: "",
    keyConfigured: false,
    enabledModels: [],
    ...initial,
  };
  /** 每一次探测记一笔。轮询会让这本账自己涨。 */
  const probes: number[] = [];

  const configured = () =>
    state.baseUrl !== "" && state.keyConfigured && state.enabledModels.length > 0;

  /**
   * 一档就够——这个文件问的是「探测的答复变了之后对话面跟不跟」，档案之间的事在
   * `settings/profiles.test.tsx` 里。`models` 是后端摊平的那张表（限定名 =
   * `档案 id + ":" + 模型名`），`model` 存的也是限定名。
   */
  const modelSettings = () => {
    const stored = state.enabledModels[0] ?? null;
    return {
      models: state.enabledModels.map((model) => ({
        qualified: `${PROFILE_ID}:${model}`,
        profileId: PROFILE_ID,
        providerName: PROVIDER,
        model,
      })),
      model: stored === null ? null : `${PROFILE_ID}:${stored}`,
      modelStatus:
        stored === null
          ? { usable: false, reason: "这本书还没有选择模型" }
          : { usable: true, reason: null },
      embeddingModel: null,
      embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
      organizerModel: null,
      organizerReasoningEffort: null,
      organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
      reasoningEffort: "medium",
      configPath: "/Users/an/.config/navelstar/settings.json",
      profiles: [
        {
          id: PROFILE_ID,
          name: PROVIDER,
          baseUrl: state.baseUrl,
          apiKey: { configured: state.keyConfigured, hint: state.keyConfigured ? "…cdef" : null },
          enabledModels: state.enabledModels,
          availableModels: [],
          keyless: false,
          enabled: true,
          protocol: "openai",
        },
      ],
    };
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null
        ? null
        : JSON.parse(String(init.body));

      if (url.includes("/settings/provider") && method === "PUT") {
        // 写哪一档是必填的（后端 `ProviderSettingsBody` 现在要 `profileId`）。
        if (body.profileId !== PROFILE_ID) {
          return json(422, { detail: "profileId 是必填的" });
        }
        state.baseUrl = body.baseUrl;
        state.enabledModels = body.enabledModels;
        // 三态：`null` = 没碰那个框，磁盘上那把留着；`""` = 清掉；非空 = 覆盖。
        if (typeof body.apiKey === "string") state.keyConfigured = body.apiKey !== "";
        return json(200, { saved: true });
      }
      if (url.includes("/settings/model")) {
        return json(200, modelSettings());
      }
      // 「模型」面板最下面那一段挂上去就读一次索引状态。这个文件问的是「保存后
      // 右下角那个下拉跟不跟得上」，索引这条路只要不挡道就行。
      if (url.endsWith("/search/index")) return json(200, indexStatus());
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/agent/threads/")) {
        // 这条脉络还没说过话。历史那一路不是这个文件问的事。
        return json(404, { detail: "Not Found" });
      }
      if (url.includes("/agent/chat")) {
        probes.push(Date.now());
        /*
          `probeModel()` 发的是**空请求体**的 POST（见 `transport.ts`）。后端的顺序
          是先查模型再读 body，所以配好了才轮得到那句「请求体不能为空」——这个桩照
          着同一条顺序答。
        */
        return configured()
          ? json(400, { detail: "request body must be non-empty JSON" })
          : json(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );

  return { state, probes };
}

/** 两个组件，一棵树——**这是这个文件存在的理由**，别拆开渲染。 */
function renderBoth() {
  return render(
    <div>
      <ModelPanel />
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
      />
    </div>,
  );
}

/**
 * 作者在面板里从零配好一个模型：点开那一档、按「编辑档案」，填地址、key、模型名，然后保存。
 * （2026-10-04 起打开设置谁都没选，地址和 key 只在「编辑」里填得进。）
 */
async function configureAModel() {
  fireEvent.click(await screen.findByRole("radio", { name: PROVIDER }));
  fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
  fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: BASE_URL } });
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-live-abcdef" } });
  fireEvent.change(screen.getByLabelText("手动添加模型名"), { target: { value: NEW_MODEL } });
  fireEvent.click(screen.getByRole("button", { name: /添加/ }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
}

describe("D-2b 配好模型之后，对话面板当场活过来", () => {
  it("停用着的那一格，在面板里保存好模型之后自己恢复——不重挂、不整页刷新", async () => {
    statefulBackend();
    renderBoth();

    // 起点：后端说没配，这一格停用。
    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.getByText(MODEL_NOT_CONFIGURED_SENTENCE)).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();

    /*
      「不重挂」得是可断言的，不能只靠「我没写 rerender」。这个节点是~~
      `FocusBanner` 里那个写着章名的 `<span>`~~（横幅作者 2026-09-14 删了）这一格最外
      那一层 `data-testid="collab-thread"`：重挂（换 `key`、上层换 `key` 把整棵
      子树扔掉重建）会换掉这个 DOM 节点，重渲染不会。最后再比一次同一个引用。
    */
    const thread = screen.getByTestId("collab-thread");

    await configureAModel();
    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());

    // 这就是作者报的那件事：**这一句必须自己消失**。
    await waitFor(() => expect(screen.queryByText("对话暂时停用")).toBeNull());
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument();
    expect(screen.queryByText(MODEL_NOT_CONFIGURED_SENTENCE)).toBeNull();

    // 同一个节点，没被换掉：中间没有重挂，也没有整页刷新。
    expect(screen.getByTestId("collab-thread")).toBe(thread);
  });

  it("恢复之后「去设置里配」那个入口也跟着走了", async () => {
    // 停用态是一整套：提示语、输入框、那个按钮。只让提示语消失、按钮留在那儿，
    // 作者面前就是一个「已经配好了，却还挂着一条去配的路」的界面。
    statefulBackend();
    renderBoth();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "去设置里配" })).toBeInTheDocument(),
    );

    await configureAModel();
    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());

    await waitFor(() => expect(screen.queryByRole("button", { name: "去设置里配" })).toBeNull());
  });
});

describe("D-2b 反向：没配好就还是要停用", () => {
  it("一直没配的时候，这一格从头到尾都是停用的", async () => {
    /*
      **防假红。** 上面那两条要绿，最省事的错误做法是把停用逻辑拆了——比如设置
      一变就无条件清掉 `probe`。那样作者在一台没配模型的机器上会看到一个能输入、
      一发就 503 的输入框。这一条钉住的就是「别为了让上面绿把这里拆了」。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    // 设置读回来之后（面板上档案那一行出现了就是读到了；2026-10-04 起谁都没选时没有 key 那一栏）再看一次。
    await waitFor(() => expect(screen.getByRole("radio", { name: PROVIDER })).toBeInTheDocument());
    expect(screen.getByText("对话暂时停用")).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();
  });

  it("保存了、但一个模型都没启用 —— 重探过了，还是停用", async () => {
    /*
      这一条比上一条更咬人：**store 确实换了一份新快照，这一格也确实重探了**，
      而后端仍然说没配。分得清「设置变了」和「现在能说话了」的实现才绿得了；
      把「设置变了」直接当成「配好了」的实现，这里红。
    */
    const { probes } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    // 点开那一档、按「编辑档案」（2026-10-04 起地址和 key 只在「编辑」里填得进）。
    fireEvent.click(await screen.findByRole("radio", { name: PROVIDER }));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toBeEnabled());
    const before = probes.length;

    // 只填地址和 key，一个模型都不勾。
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: BASE_URL } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-live-abcdef" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    // 真的重探了：那条通道是通的，不是这一条恰好没走到。
    await waitFor(() => expect(probes.length).toBeGreaterThan(before));

    expect(screen.getByText("对话暂时停用")).toBeInTheDocument();
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();
  });
});

describe("D-2b 没有第二套通知机制", () => {
  /*
    轮询、定时器、`focus` 重读、从设置面板往回穿一个回调——四样都「看起来也能修
    好」，而它们修的都不是这个漏。漏是「探测结果和它依据的那份设置之间没有通道」，
    补一次定时重探只是把两者不一致的时间窗缩短：影子擦掉了，漏还在。何况每一样都
    自带代价——`probeModel` 是一次真的 POST，轮询等于在作者不看这一格的时候一直往
    后端打；`focus` 重读会在他切回窗口那一刻多打一发。
  */
  it("挂上之后不排 setInterval、不装 focus/visibilitychange 监听", async () => {
    statefulBackend();

    const onWindow = vi.spyOn(window, "addEventListener");
    const onDocument = vi.spyOn(document, "addEventListener");
    renderBoth();
    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());

    // **装在 `waitFor` 之后**：RTL 的 `waitFor` 自己要用 `setInterval`，先装上会把
    // 它那一次也算进来，红得莫名其妙。
    const interval = vi.spyOn(globalThis, "setInterval");

    const listened = [...onWindow.mock.calls, ...onDocument.mock.calls].map((call) =>
      String(call[0]),
    );
    expect(listened).not.toContain("focus");
    expect(listened).not.toContain("visibilitychange");
    expect(listened).not.toContain("pageshow");
    expect(interval).not.toHaveBeenCalled();

    onWindow.mockRestore();
    onDocument.mockRestore();
    interval.mockRestore();
  });

  it("只挂着不动它，探测不会自己再发一发", async () => {
    // 轮询最直接的形状：什么都不做，请求自己涨。一个 100ms 的轮询在下面这
    // 300 毫秒里会打好几发。
    const { probes } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    // 设置读回来了：档案那一行出现。（2026-10-04 起谁都没选时没有 Base URL 那一格。）
    await waitFor(() => expect(screen.getByRole("radio", { name: PROVIDER })).toBeInTheDocument());
    const settled = probes.length;

    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(probes).toHaveLength(settled);
  });
});

describe("第四波 B：两个下拉搬进输入框底栏之后，两支都还在", () => {
  /*
    作者实测第四波：「模型和思维强度可以整合到文本框底栏上方…但是不需要这么复杂」。
    搬完之后这两格从**三元外面**（两支共用一份）变成了**两支各留一份**，而这一步最
    容易做没的是停用那一支——搬的人眼里只有输入框，而停用态里根本没有输入框。

    所以两条一起写：一条钉「搬进去了」，一条钉「另一支没被搬没」。**「在屏幕上」不
    够**：把 `<AgentPicker />` 留在三元外面，第一条照样绿，而作者要的「就在发送按钮
    旁边」一点没发生。第一条问的是**它在不在那个白盒子里**——和「对这一章说点什么」
    同一个盒子。
  */
  it("能说话的时候，两个下拉就在输入框那个盒子里", async () => {
    statefulBackend({ baseUrl: BASE_URL, keyConfigured: true, enabledModels: [NEW_MODEL] });
    renderBoth();

    const box = await waitFor(() => {
      const composer = screen.getByLabelText("对这一章说点什么").closest("div");
      if (composer === null) throw new Error("输入框外面没有盒子");
      return composer;
    });

    // 不是 `screen.getByLabelText`：范围收在那个盒子里，问的就是「在不在里面」。
    expect(within(box).getByLabelText("这本书用哪个模型")).toBeInTheDocument();
    // 思考深度 10-05 起是一颗写着那一档的按钮（点开是滑动条），可及名「思考深度：<那一档>」。
    expect(within(box).getByRole("button", { name: /^思考深度：/ })).toBeInTheDocument();
  });

  it("对话停用的时候，那两个下拉仍旧在", async () => {
    /*
      **这一条是这次改动里最容易被做没的一件。** 停用态是作者唯一一条「我现在就要
      换一个能用的模型」的路：把两个下拉搬进输入框，而停用态没有输入框，两格就跟着
      一起消失了——屏幕上只剩一句「对话暂时停用」和一个跳去设置的按钮，而他手上那
      本书钉着的那个模型在哪、能不能换，一个字都看不到。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByText("对话暂时停用")).toBeInTheDocument());
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();

    expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument();
    // 思考深度 10-05 起是一颗写着那一档的按钮（点开是滑动条），可及名「思考深度：<那一档>」。
    expect(screen.getByRole("button", { name: /^思考深度：/ })).toBeInTheDocument();
  });
});
