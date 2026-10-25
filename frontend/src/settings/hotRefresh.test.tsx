import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPicker } from "./AgentPicker";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import { ModelPanel } from "./ModelPanel";

/**
 * A4：**面板里勾上的模型，不刷新页面就出现在选择器里。**
 *
 * 作者报的原话是「设置里加的模型，右下角那个下拉看不见，得整页刷新」。根因不是
 * 时序、不是缓存，是**同一份状态存在两个副本且中间没有通道**：`AgentPicker` 从前
 * 在 `useEffect(…, [])` 里读一次就再不读，`ModelPanel` 保存后重新读，但只读进它
 * 自己的 `useState`。两个组件挂在树上互不相邻的两处，谁也看不见谁。
 *
 * 所以这个文件把**两个组件渲染进同一棵树**，走一遍作者的操作，然后去看选择器里的
 * 选项。这一点是这条测试的全部重量所在：
 *
 * - 只渲染 `ModelPanel` 断言「保存后面板自己的列表更新了」，证明不了任何东西——
 *   它从前就是对的，作者报的 bug 也从来不在面板上。
 * - 只渲染 `AgentPicker` 断言「它订阅了 store」，那是在测实现，不是测那件事。
 *
 * 证伪的口径也就跟着定死了：把共同来源退回成两次各自的 fetch，**下面第一条必须
 * 红**。不红就说明它测的不是同步，是别的什么。
 */

const BASE_URL = "https://api.example.com/v1";
const NEW_MODEL = "qwen2.5-32b-instruct";

const PROFILE_ID = "profile-1";
const PROVIDER = "OpenAI 正式";
/** 限定名：发出去的就是它。 */
const Q = (model: string) => `${PROFILE_ID}:${model}`;
/** 屏幕上那几个字。 */
const SHOWN = (model: string) => `${PROVIDER} · ${model}`;

/**
 * 这个文件只需要**一档**——它问的是「面板和选择器之间通不通消息」，档案之间的事
 * 在 `profiles.test.tsx` 里。所以这里的 `state` 是摊平的一档，`view()` 再把它投影
 * 成后端真正回的那个形状（`profiles[]` 加一张摊平的 `models` 表）。
 */
type Stored = {
  baseUrl: string;
  apiKey: { configured: boolean; hint: string | null };
  enabledModels: string[];
  availableModels: string[];
  keyless: boolean;
  enabled: boolean;
  model: string | null;
  reasoningEffort: string | null;
  configPath: string | null;
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 一个**有记忆**的后端：`PUT` 进去的东西，下一次 `GET` 读得回来。
 *
 * 用固定响应桩不行。那种桩下 `GET /settings/model` 永远回同一份，「保存后重新读
 * 到了新的启用池」这件事根本没发生过，而选择器里之所以出现新模型，只可能是因为
 * 它压根没读——测试会绿，作者的 bug 一个字没修。
 */
function statefulBackend(initial?: Partial<Stored>) {
  const state: Stored = {
    baseUrl: BASE_URL,
    apiKey: { configured: true, hint: "…cdef" },
    enabledModels: ["gpt-4o-mini"],
    availableModels: ["gpt-4o-mini", "gpt-4o"],
    keyless: false,
    enabled: true,
    model: Q("gpt-4o-mini"),
    reasoningEffort: "medium",
    configPath: "/Users/an/.config/navelstar/settings.json",
    ...initial,
  };
  const reads: string[] = [];

  /*
    照 `settings.py` 的 `_model_status()` 抄。**按 id 前缀认，不切冒号**：模型名
    自己就可以带冒号（作者本机的 `qwen3-embedding:0.6b`）。
  */
  const statusOf = (stored: string | null) => {
    if (stored === null) return { usable: false, reason: "这本书还没有选择模型" };
    if (!stored.startsWith(`${PROFILE_ID}:`)) {
      return { usable: false, reason: `模型“${stored}”所在的档案已删除` };
    }
    const model = stored.slice(PROFILE_ID.length + 1);
    if (!state.enabled) {
      return { usable: false, reason: `模型“${model}”所在的档案“${PROVIDER}”已停用` };
    }
    if (!state.enabledModels.includes(model)) {
      return { usable: false, reason: `模型“${model}”在档案“${PROVIDER}”中未启用` };
    }
    return { usable: true, reason: null };
  };

  const view = () => ({
    models: (state.enabled ? state.enabledModels : []).map((model) => ({
      qualified: Q(model),
      profileId: PROFILE_ID,
      providerName: PROVIDER,
      model,
    })),
    model: state.model,
    modelStatus: statusOf(state.model),
    embeddingModel: null,
    embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    reasoningEffort: state.reasoningEffort,
    configPath: state.configPath,
    profiles: [
      {
        id: PROFILE_ID,
        name: PROVIDER,
        baseUrl: state.baseUrl,
        apiKey: state.apiKey,
        enabledModels: state.enabledModels,
        availableModels: state.availableModels,
        keyless: state.keyless,
        enabled: state.enabled,
        protocol: "openai",
      },
    ],
  });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined ? null : JSON.parse(String(init.body));

      if (url.endsWith("/settings/model")) {
        reads.push(new Date().toISOString());
        return json(view());
      }
      if (url.endsWith("/settings/provider/models")) {
        return json({ models: state.availableModels });
      }
      // 面板最下面那一段挂上去就读一次索引状态。这个文件问的是「保存后重新读设置」，
      // 索引这条路只要不挡道就行，给一份正常的。
      if (url.endsWith("/search/index")) return json(indexStatus());
      if (url.endsWith("/organizer/status")) return json(organizerStatus());
      if (url.endsWith("/settings/provider") && method === "PUT") {
        // 写哪一档是必填的（`ProviderSettingsBody` 是 StrictRequest）。
        if (body.profileId !== PROFILE_ID) {
          return new Response(JSON.stringify({ detail: "profileId 是必填的" }), { status: 422 });
        }
        state.baseUrl = body.baseUrl;
        state.enabledModels = body.enabledModels;
        state.keyless = body.keyless === true;
        return json({ saved: true });
      }
      if (url.endsWith("/settings/agent") && method === "PUT") {
        state.model = body.model;
        state.reasoningEffort = body.reasoningEffort;
        return json({ saved: true });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );

  return { state, reads };
}

/** 两个组件，一棵树——**这是这个文件存在的理由**，别拆开渲染。 */
function renderBoth() {
  return render(
    <div>
      <ModelPanel />
      <AgentPicker />
    </div>,
  );
}

const modelSelect = () => screen.getByLabelText("这本书用哪个模型");

/** 选择器当前列出来的选项文本。 */
const options = () =>
  within(modelSelect())
    .getAllByRole("option")
    .map((option) => option.textContent);

describe("A4 面板里勾上的模型，不刷新页面就出现在选择器里", () => {
  it("手填一个模型 → 保存 → 选择器里立刻有它", async () => {
    statefulBackend();
    renderBoth();

    // 起点：选择器只列着那一个已启用的模型。屏幕上是「档案名 · 模型名」。
    await waitFor(() => expect(options()).toEqual(["未指定模型", SHOWN("gpt-4o-mini")]));

    // 作者在面板里点开那一档（2026-10-04 起打开设置谁都没选，模型那一块要点一行才出来），
    // 加一个模型并保存。**中间没有任何一次重新挂载、没有整页刷新。**
    fireEvent.click(screen.getByRole("radio", { name: PROVIDER }));
    fireEvent.change(screen.getByLabelText("手动添加模型名"), { target: { value: NEW_MODEL } });
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));
    expect(await screen.findByLabelText(NEW_MODEL)).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    await waitFor(() => expect(options()).toContain(SHOWN(NEW_MODEL)));
  });

  it("面板里取消勾选并保存 → 选择器里那一项也跟着没了", async () => {
    // 反过来那一半同样是漏：只往里加的话，一个「加进来就再也去不掉」的实现
    // （比如在选择器里另存一份并集）照样绿，而作者取消勾选之后仍然选得中它，
    // 下一轮对话直接 503。
    statefulBackend({ enabledModels: ["gpt-4o-mini", "gpt-4o"] });
    renderBoth();

    // 整串比，不是子串比：`gpt-4o` 是 `gpt-4o-mini` 的前缀，子串比这一条永远绿。
    await waitFor(() => expect(options()).toContain(SHOWN("gpt-4o")));

    // 点开那一档（「看」里模型那一块就能改），取消勾选。
    fireEvent.click(screen.getByRole("radio", { name: PROVIDER }));
    fireEvent.click(screen.getByLabelText("gpt-4o"));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    await waitFor(() => expect(options()).not.toContain(SHOWN("gpt-4o")));
  });

  it("选择器里选中的那个不在启用池里时，照实列出来，标的是后端那句话", async () => {
    /*
      这本书钉在 `gpt-4o` 上，而这台机器上没启用它。**不替作者换一个**：那种
      「顺手挑一个能用的」会让这本书在他毫不知情的情况下换掉模型。热刷新之后这条
      仍然成立——新读回来的那一份不该把这个兜底冲掉。

      那句话原样来自 `modelStatus.reason`。用不了有四种原因，只有后端分得清是哪
      一种、而且点得出是哪一档；这一侧写死一句「本机未启用」就会在「那一档停用了」
      「那一档删掉了」这两种情形下说错话。
    */
    const REASON = `模型“gpt-4o”在档案“${PROVIDER}”中未启用`;
    statefulBackend({ model: Q("gpt-4o"), enabledModels: ["gpt-4o-mini"] });
    renderBoth();

    await waitFor(() => expect(options()).toContain(REASON));
    expect(modelSelect()).toHaveValue(Q("gpt-4o"));
  });

  it("在选择器里换模型，不会把面板里还没保存的草稿冲掉", async () => {
    /*
      共用一份状态之后新出现的那条路：选择器存一次 agent，如果它顺手把大家共用的
      那一份也重读一遍，面板的草稿就会被「重新读到一份新的就重来」那条规则清空——
      作者正在输入框里敲的 Base URL 会在他手底下变回旧值。

      所以 `AgentPicker` 存完 agent **不重读**：它改的是这本书的选择，服务商那一半
      一个字没动。
    */
    // 启用池里得有**两个**，否则「换模型」换的是它本来就选着的那一个，一次
    // `PUT /settings/agent` 都不会发，这一条就退化成什么都没问。
    statefulBackend({ enabledModels: ["gpt-4o-mini", "gpt-4o"] });
    renderBoth();

    // 点开那一档、按「编辑档案」：草稿只在「编辑」里敲得进去。
    fireEvent.click(await screen.findByRole("radio", { name: PROVIDER }));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue(BASE_URL));
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toBeEnabled());

    const draft = "https://api.other.com/v1";
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value: draft } });
    fireEvent.change(modelSelect(), { target: { value: Q("gpt-4o") } });

    await waitFor(() => expect(modelSelect()).toHaveValue(Q("gpt-4o")));
    expect(screen.getByLabelText("Base URL")).toHaveValue(draft);
  });
});

describe("A4 `AgentPicker` 里没有轮询 / 定时器 / focus 重读", () => {
  /*
    这三样都是「看起来也能修好」的东西，而它们修的都不是这个漏：漏是「同一份状态
    有两个副本且不通消息」，补一次定时重读只是把两份不一致的时间窗缩短——影子擦掉
    了，漏还在。何况每一样都自带代价：轮询在作者不看设置的时候也一直发请求；
    `focus` 重读会在他切回窗口的那一刻把正在编辑的草稿冲掉。
  */
  it("挂上之后不排定时器、不装 focus/visibilitychange 监听", async () => {
    statefulBackend();

    const addEventListener = vi.spyOn(window, "addEventListener");
    const docListener = vi.spyOn(document, "addEventListener");
    render(<AgentPicker />);
    await waitFor(() => expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument());

    // **装在 `waitFor` 之后**：RTL 的 `waitFor` 自己要用 `setInterval`，先装上
    // 会把它那一次也算进来，红得莫名其妙。
    const interval = vi.spyOn(globalThis, "setInterval");
    const timeout = vi.spyOn(globalThis, "setTimeout");

    const listened = [...addEventListener.mock.calls, ...docListener.mock.calls].map(
      (call) => String(call[0]),
    );
    expect(listened).not.toContain("focus");
    expect(listened).not.toContain("visibilitychange");
    expect(listened).not.toContain("pageshow");

    expect(interval).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();

    addEventListener.mockRestore();
    docListener.mockRestore();
    interval.mockRestore();
    timeout.mockRestore();
  });

  it("只挂着不动它，就不会再发第二次读", async () => {
    // 轮询最直接的形状：什么都不做，读请求自己涨。这一条不用等很久也能拦住它——
    // 一个 100ms 的轮询在下面这几百毫秒里会发好几次。
    const { reads } = statefulBackend();
    render(<AgentPicker />);
    await waitFor(() => expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument());

    const after = reads.length;
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(reads).toHaveLength(after);
  });

  it("两个组件挂在一棵树上，也只读一次", async () => {
    // 共用那一份的另一半好处：从前是各读各的，两个组件就是两次请求。
    const { reads } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument());
    // 点一行是纯前端的，不该多出一次读。
    fireEvent.click(await screen.findByRole("radio", { name: PROVIDER }));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue(BASE_URL));

    expect(reads).toHaveLength(1);
  });
});
