import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPicker } from "./AgentPicker";
import { EFFORT_APPLIES_NOTE } from "./panel";

type Call = { url: string; init: RequestInit | undefined };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 五个拉回来的，两个勾了的。**这两份必须不一样**，否则「列的是哪一份」这件事在
 * 断言里根本分不出来——测试会在实现改错之后照样绿。
 */
const AVAILABLE = ["gpt-4o", "gpt-4o-mini", "o3", "o4-mini", "gpt-4.1"];
const ENABLED = ["gpt-4o-mini", "o3"];

const STORED = {
  baseUrl: "https://api.example.com/v1",
  apiKey: { configured: true, hint: "…cdef" },
  enabledModels: ENABLED,
  availableModels: AVAILABLE,
  model: "gpt-4o-mini",
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
};

function stubBackend(overrides: Partial<typeof STORED> = {}, agent?: () => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      if (url.endsWith("/settings/agent")) {
        return (agent ?? (() => json(200, { saved: true })))();
      }
      if (url.endsWith("/settings/model")) return json(200, { ...STORED, ...overrides });
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

/** 最后一次 `PUT /settings/agent` 的请求体。 */
function lastAgentBody(calls: Call[]): { model: unknown; reasoningEffort: unknown } | null {
  const puts = calls.filter((call) => call.url.endsWith("/settings/agent"));
  const last = puts[puts.length - 1];
  return last === undefined ? null : JSON.parse(String(last.init?.body));
}

async function renderPicker(overrides: Partial<typeof STORED> = {}, agent?: () => Response) {
  const calls = stubBackend(overrides, agent);
  render(<AgentPicker />);
  await waitFor(() => expect(screen.getByLabelText("这本书用哪个模型")).toBeInTheDocument());
  return calls;
}

function modelOptions(): string[] {
  const select = screen.getByLabelText("这本书用哪个模型") as HTMLSelectElement;
  return [...select.options].map((option) => option.value);
}

describe("选择器列的是启用池", () => {
  it("五个拉回来的里只列勾上的那两个", async () => {
    /*
      `availableModels` 是上一次从服务商拉回来的全部——可能上百个，也可能包含这本
      书根本用不了的。作者在设置里勾选过的那些才是他愿意用的。列错一个，选中之后
      下一轮直接 503，而作者是照着这个下拉选的。
    */
    await renderPicker();

    expect(modelOptions()).toEqual(["", ...ENABLED]);
    for (const name of AVAILABLE.filter((name) => !ENABLED.includes(name))) {
      expect(modelOptions()).not.toContain(name);
    }
  });

  it("落库的模型不在启用池里时，照实列出来并标明——不替作者换一个", async () => {
    // 「顺手挑一个能用的」会让这本书在作者毫不知情的情况下换掉模型，而他下一次打开
    // 只会发现风格变了却找不到原因。
    const calls = await renderPicker({ model: "local-llama" });

    expect(screen.getByLabelText("这本书用哪个模型")).toHaveValue("local-llama");
    expect(screen.getByText("local-llama（本机未启用）")).toBeInTheDocument();
    // 光是画出来，一个字都没往回写。
    expect(calls.filter((call) => call.url.endsWith("/settings/agent"))).toHaveLength(0);
  });
});

describe("effort", () => {
  it("界面上只有三档加「不指定」", async () => {
    await renderPicker();
    const select = screen.getByLabelText("思考深度") as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(["", "low", "medium", "high"]);
  });

  it("选「不指定」发出去的是 null，不是 \"none\"", async () => {
    /*
      后端两者都收，含义不同：`null` 是「别传 reasoning_effort」，`"none"` 是
      「传一个叫 none 的档位」。发成字符串，作者选的「不指定」就变成了一个档位。
    */
    const calls = await renderPicker();

    fireEvent.change(screen.getByLabelText("思考深度"), { target: { value: "" } });

    await waitFor(() => expect(lastAgentBody(calls)?.reasoningEffort).toBeNull());
    expect(String(calls.at(-1)?.init?.body)).not.toContain("none");
  });

  it("落库是 none 时显示成「不指定」", async () => {
    await renderPicker({ reasoningEffort: "none" });
    expect(screen.getByLabelText("思考深度")).toHaveValue("");
  });

  /*
    那句说明必须是**常驻**的，不是选完之后才出现的。原本 design 8.5 承诺的是
    「试出来不支持之后把控件标成『此模型不支持』」——那条被删了（后端那份记忆没有
    读路交到前端，而且判据是文本匹配，一次误判就把那个档位永久静默禁掉）。
    换成事先说明白之后，「事先」就是它全部的价值：等作者选完再说，跟原来那条一样晚。

    所以判据是「跟当前选了什么无关，四种状态下都在」，不是「渲染过一次」。
    把它改成有条件渲染（比如只在选了某一档时才出），这四条里至少一条必红。
  */
  it.each([
    ["选了中档", { reasoningEffort: "medium" }],
    ["落库是 none", { reasoningEffort: "none" }],
    ["用的是普通模型", { model: "gpt-4o" }],
    ["两个都还没选", { model: null, reasoningEffort: null }],
  ])("那句「只有推理模型认」的说明常驻：%s", async (_name, stored) => {
    await renderPicker(stored as Partial<typeof STORED>);
    expect(screen.getByText(EFFORT_APPLIES_NOTE)).toBeInTheDocument();
  });
});

describe("一次 PUT 里两个字段都在", () => {
  it("只换 effort 也会把当前模型一起发出去", async () => {
    // 后端 `write_agent()` 是整段重写 `{"agent": {...}}`，不是打补丁——少发一个
    // 字段就等于把它清成 null。
    const calls = await renderPicker();

    fireEvent.change(screen.getByLabelText("思考深度"), { target: { value: "high" } });

    await waitFor(() =>
      expect(lastAgentBody(calls)).toEqual({ model: "gpt-4o-mini", reasoningEffort: "high" }),
    );
  });

  it("只换模型也会把当前 effort 一起发出去", async () => {
    const calls = await renderPicker();

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: "o3" } });

    await waitFor(() =>
      expect(lastAgentBody(calls)).toEqual({ model: "o3", reasoningEffort: "medium" }),
    );
  });
});

describe("换模型不动作品", () => {
  it("PUT 之后一次 /work 都不拉", async () => {
    /*
      设置不是作品内容（design 8.3）：这四条路都不返回 `revision`，也不推进
      `work.revision`。保存之后去拉一次 `/work`，等于告诉整个应用「作品变了」，
      而作者一个字都没写——已经在编辑器里的改动会被一次无谓的刷新盖掉。
    */
    const calls = await renderPicker();

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: "o3" } });
    await waitFor(() => expect(lastAgentBody(calls)).not.toBeNull());

    expect(calls.map((call) => call.url).filter((url) => /\/work(\?|$)/.test(url))).toEqual([]);
  });
});

describe("没存进去", () => {
  it("界面退回原来那个模型，别让作者以为已经换了", async () => {
    await renderPicker({}, () => json(500, { error: "boom", detail: "写不进去" }));

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: "o3" } });

    await waitFor(() => expect(screen.getByText(/没能换/)).toBeInTheDocument());
    expect(screen.getByLabelText("这本书用哪个模型")).toHaveValue("gpt-4o-mini");
  });
});
