import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AgentPicker } from "./AgentPicker";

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

const PROFILE_ID = "profile-1";
const PROVIDER = "OpenAI 正式";

/** 限定名：发出去的就是这个。**这一侧永不去切它**——模型名自己也可以带冒号。 */
const Q = (model: string) => `${PROFILE_ID}:${model}`;
/** 屏幕上那几个字：后端已经把两个字段分好送来了。 */
const SHOWN = (model: string) => `${PROVIDER} · ${model}`;

const STORED = {
  // 后端摊平的那张表：所有**已启用档案**的启用池，顺序由后端定。
  models: ENABLED.map((model) => ({
    qualified: Q(model),
    profileId: PROFILE_ID,
    providerName: PROVIDER,
    model,
  })),
  model: Q("gpt-4o-mini"),
  modelStatus: { usable: true, reason: null as string | null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  // 显式写宽：旧设置里这一格可能是 `null`（不指定）或 `"none"`，读的时候各当一档（`effortChoice`）。
  reasoningEffort: "medium" as string | null,
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [
    {
      id: PROFILE_ID,
      name: PROVIDER,
      baseUrl: "https://api.example.com/v1",
      apiKey: { configured: true, hint: "…cdef" },
      enabledModels: ENABLED,
      // 上一次从服务商拉回来的全部。**这个下拉一个字都不许读它。**
      availableModels: AVAILABLE,
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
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

/** 每一项**发出去的那个值**。 */
function modelOptions(): string[] {
  const select = screen.getByLabelText("这本书用哪个模型") as HTMLSelectElement;
  return [...select.options].map((option) => option.value);
}

/** 每一项**屏幕上那几个字**。和上面那份分开看：两者不是同一件事。 */
function modelLabels(): string[] {
  const select = screen.getByLabelText("这本书用哪个模型") as HTMLSelectElement;
  return [...select.options].map((option) => option.textContent ?? "");
}

describe("选择器列的是启用池", () => {
  it("五个拉回来的里只列勾上的那两个", async () => {
    /*
      `availableModels` 是上一次从服务商拉回来的全部——可能上百个，也可能包含这本
      书根本用不了的。作者在设置里勾选过的那些才是他愿意用的。列错一个，选中之后
      下一轮直接 503，而作者是照着这个下拉选的。
    */
    await renderPicker();

    expect(modelOptions()).toEqual(["", ...ENABLED.map(Q)]);
    // 逐项整串比，不是子串比：`gpt-4o` 是 `gpt-4o-mini` 的前缀，子串比会永远红。
    for (const name of AVAILABLE.filter((name) => !ENABLED.includes(name))) {
      expect(modelOptions()).not.toContain(Q(name));
      expect(modelLabels()).not.toContain(SHOWN(name));
    }
  });

  it("**发出去的是限定名，屏幕上写的是「档案名 · 模型名」**", async () => {
    /*
      两件事分开：`value` 是身份（档案改名了它也不变），标签是作者看的那几个字。
      拿标签当身份发出去，作者一给档案改名，每一本书里选的模型就都指不着了；拿限定名
      当标签画出来，屏幕上就是一串 `profile-1:` 前缀。

      **两个字段后端都送来了，这一侧不切那个字符串**：模型名自己就可以带冒号
      （作者本机的 `qwen3-embedding:0.6b`），切一次屏幕上就少半截。
    */
    await renderPicker();

    expect(modelLabels()).toEqual(["未指定模型", ...ENABLED.map(SHOWN)]);
    expect(modelLabels().join("\n")).not.toContain(PROFILE_ID);
    expect(modelOptions()).toEqual(["", ...ENABLED.map(Q)]);
  });

  it("选的就是眼前这一个：不发 PUT /settings/agent；换一个照发（NOWRITE）", async () => {
    const calls = await renderPicker();
    const select = screen.getByLabelText("这本书用哪个模型");
    fireEvent.change(select, { target: { value: Q("gpt-4o-mini") } });
    await Promise.resolve();
    expect(calls.filter((call) => call.url.endsWith("/settings/agent"))).toHaveLength(0);
    fireEvent.change(select, { target: { value: Q("o3") } });
    await waitFor(() => expect(lastAgentBody(calls)).toEqual({ model: Q("o3"), reasoningEffort: "medium" }));
  });

  it("落库的模型现在用不了时，标的是**后端那句话**——不替作者换一个", async () => {
    /*
      「顺手挑一个能用的」会让这本书在作者毫不知情的情况下换掉模型，而他下一次打开
      只会发现风格变了却找不到原因。

      那句话原样来自 `modelStatus.reason`：用不了有四种原因（那一档停用了 / 那一档
      删掉了 / 模型在那一档里没勾 / 裸名在几个启用档案里都有），只有后端分得清是哪
      一种，而且四句都点名是哪一档。改成前端写死一句「模型不可用」，这一条必须红。
    */
    const REASON = `模型“gpt-4o-mini”所在的档案“${PROVIDER}”已停用`;
    const calls = await renderPicker({
      models: [],
      modelStatus: { usable: false, reason: REASON },
    });

    expect(screen.getByLabelText("这本书用哪个模型")).toHaveValue(Q("gpt-4o-mini"));
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(screen.queryByText("模型不可用")).toBeNull();
    // 光是画出来，一个字都没往回写。
    expect(calls.filter((call) => call.url.endsWith("/settings/agent"))).toHaveLength(0);
  });

  it("后端说用不了却没给理由时，退到把存着的那个字符串原样显示", async () => {
    // 仍然是数据，不是这一侧编的一句话。下拉显示成空白是最坏的那一种：作者看不出
    // 这本书钉在哪个模型上，一碰下拉就等于换掉了它。
    await renderPicker({
      models: [],
      modelStatus: { usable: false, reason: null },
    });

    expect(screen.getByText(Q("gpt-4o-mini"))).toBeInTheDocument();
  });
});

/**
 * 思考深度：五档滑动条（作者 10-05：「将对话的思维强度列表改为：low, mid, high, xhigh, max。不用列表，用一个滑动条的方式显示，
 * 点击下拉框后出现，通过滑动显示对应的思维强度进行选择」）。
 *
 * ~~界面上只有三档加「不指定」；选「不指定」发 null；落库是 none 时显示「不指定」~~——五档之后没有「不指定」也没有 `none`。
 */
describe("思考深度 · 五档滑动条", () => {
  const trigger = (label: string) => screen.getByRole("button", { name: `思考深度：${label}` });
  const slider = () => screen.getByRole("slider", { name: "思考深度" });
  const agentPuts = (calls: Call[]) => calls.filter((call) => call.url.endsWith("/settings/agent"));
  /** 等一拍：写入是排着队发的，点完当场数会数到一个还没发出去的 0。 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("平时是一颗写着那一档的按钮；点开是一条五档的滑动条，五个词都在，停在现在那一档", async () => {
    await renderPicker();
    expect(screen.queryByRole("slider")).toBeNull();

    fireEvent.click(trigger("mid"));

    expect(slider()).toHaveAttribute("min", "0");
    expect(slider()).toHaveAttribute("max", "4");
    expect(slider()).toHaveValue("1");
    expect(slider()).toHaveAttribute("aria-valuetext", "mid");
    const popover = document.querySelector("[data-effort-popover]") as HTMLElement;
    for (const word of ["low", "mid", "high", "xhigh", "max"]) {
      expect(popover.textContent).toContain(word);
    }
    // 焦点落在滑块上：键盘的人点开就能左右键挪。
    expect(document.activeElement).toBe(slider());
  });

  it("拖着走只动显示的那一档，松手才保存：滑到 xhigh 松手 → PUT 里是 xhigh", async () => {
    const calls = await renderPicker();
    fireEvent.click(trigger("mid"));

    // 拖动中（`input`）：旁边那一档跟着变，一个请求都不发。
    fireEvent.input(slider(), { target: { value: "3" } });
    expect(slider()).toHaveAttribute("aria-valuetext", "xhigh");
    expect(document.querySelector("[data-effort-current]")?.textContent).toBe("xhigh");
    await settle();
    expect(agentPuts(calls)).toHaveLength(0);

    // 松手（`change`）。
    fireEvent.change(slider(), { target: { value: "3" } });
    await waitFor(() => expect(lastAgentBody(calls)).toEqual({ model: Q("gpt-4o-mini"), reasoningEffort: "xhigh" }));
    expect(trigger("xhigh")).toBeInTheDocument();
  });

  /**
   * 证伪：「mid 发 mid」（把屏幕上的字当值发出去）——红在请求体那一句。
   */
  it("屏幕上的 mid 发出去是 medium", async () => {
    const calls = await renderPicker({ reasoningEffort: "high" });
    fireEvent.click(trigger("high"));

    fireEvent.change(slider(), { target: { value: "1" } });

    await waitFor(() => expect(lastAgentBody(calls)).toEqual({ model: Q("gpt-4o-mini"), reasoningEffort: "medium" }));
    expect(String(agentPuts(calls).at(-1)?.init?.body)).not.toContain('"mid"');
    expect(trigger("mid")).toBeInTheDocument();
  });

  /**
   * 证伪：「旧 null 显示空白」——红在第一句（找不到「思考深度：mid」那颗按钮）。
   */
  it("旧设置：存着 null 显示 mid、存着 none 显示 low；光是显示，一个字不往回写", async () => {
    const calls = await renderPicker({ reasoningEffort: null });
    expect(trigger("mid")).toBeInTheDocument();
    fireEvent.click(trigger("mid"));
    expect(slider()).toHaveAttribute("aria-valuetext", "mid");
    await settle();
    expect(agentPuts(calls)).toHaveLength(0);
  });

  it("存着 none 显示 low", async () => {
    const calls = await renderPicker({ reasoningEffort: "none" });
    expect(trigger("low")).toBeInTheDocument();
    await settle();
    expect(agentPuts(calls)).toHaveLength(0);
  });

  /**
   * 证伪：「Esc 也保存」——红在请求数那一句。
   */
  it("Esc 关掉、不发请求，焦点回到那颗按钮", async () => {
    const calls = await renderPicker();
    fireEvent.click(trigger("mid"));
    fireEvent.input(slider(), { target: { value: "4" } });

    fireEvent.keyDown(slider(), { key: "Escape" });

    expect(screen.queryByRole("slider")).toBeNull();
    expect(document.activeElement).toBe(trigger("mid"));
    await settle();
    expect(agentPuts(calls)).toHaveLength(0);
  });

  it("点外面关掉、不发请求", async () => {
    const calls = await renderPicker();
    fireEvent.click(trigger("mid"));

    fireEvent.pointerDown(document.body);

    expect(screen.queryByRole("slider")).toBeNull();
    await settle();
    expect(agentPuts(calls)).toHaveLength(0);
  });

  it("保存失败：退回原来那一档，说后端那句原因", async () => {
    const calls = await renderPicker({}, () => json(500, { detail: "写不进去" }));
    fireEvent.click(trigger("mid"));

    fireEvent.change(slider(), { target: { value: "4" } });

    await waitFor(() => expect(screen.getByText("没能换：写不进去")).toBeInTheDocument());
    expect(lastAgentBody(calls)).toEqual({ model: Q("gpt-4o-mini"), reasoningEffort: "max" });
    expect(trigger("mid")).toBeInTheDocument();
    expect(slider()).toHaveAttribute("aria-valuetext", "mid");
  });

  it("键盘接连挪两格：存下的是最后那一档，被盖掉的那一笔不会晚到压回去", async () => {
    const calls = await renderPicker();
    fireEvent.click(trigger("mid"));

    fireEvent.change(slider(), { target: { value: "2" } });
    fireEvent.change(slider(), { target: { value: "3" } });

    await waitFor(() => expect(trigger("xhigh")).toBeInTheDocument());
    await waitFor(() => expect(lastAgentBody(calls)?.reasoningEffort).toBe("xhigh"));
    await settle();
    // 发出去的最后一笔就是最后选的那一档；前一笔要么根本没发（被盖掉时还没排到），要么发在它前面。
    const sent = agentPuts(calls).map((call) => (JSON.parse(String(call.init?.body)) as { reasoningEffort: string }).reasoningEffort);
    expect(sent.at(-1)).toBe("xhigh");
    expect(sent.filter((one) => one === "xhigh")).toHaveLength(1);
  });

  /**
   * 排着队发：第一笔回来得晚，第二笔也得等它回来才发——后端最后存下的才是作者最后选的那一档。
   * 证伪：不排队（两笔一起发），第二笔先落盘、晚到的第一笔压回去，红在最后那一句。
   */
  it("第一笔回来得晚：第二笔等它回来才发，后端最后存下的是最后选的那一档", async () => {
    const applied: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        calls.push({ url, init });
        if (url.endsWith("/settings/agent")) {
          const body = JSON.parse(String(init?.body)) as { reasoningEffort: string };
          if (first) {
            first = false;
            await held;
          }
          // 后端照到达的先后写盘：最后写的那一个就是磁盘上的。
          applied.push(body.reasoningEffort);
          return json(200, { saved: true });
        }
        if (url.endsWith("/settings/model")) return json(200, STORED);
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );
    render(<AgentPicker />);
    fireEvent.click(await screen.findByRole("button", { name: "思考深度：mid" }));

    fireEvent.change(slider(), { target: { value: "2" } });
    await waitFor(() => expect(calls.filter((call) => call.url.endsWith("/settings/agent"))).toHaveLength(1));
    fireEvent.change(slider(), { target: { value: "4" } });
    await settle();
    release();

    await waitFor(() => expect(applied).toHaveLength(2));
    expect(applied).toEqual(["high", "max"]);
    expect(trigger("max")).toBeInTheDocument();
  });

  it("先存成一档、再存一档失败：退回的是存成的那一档，不是打开时的那一档", async () => {
    let fail = false;
    const calls = await renderPicker({}, () => (fail ? json(500, { detail: "写不进去" }) : json(200, { saved: true })));
    fireEvent.click(trigger("mid"));

    fireEvent.change(slider(), { target: { value: "2" } });
    await waitFor(() => expect(lastAgentBody(calls)?.reasoningEffort).toBe("high"));
    await waitFor(() => expect(screen.queryByText("保存中…")).toBeNull());

    fail = true;
    fireEvent.change(slider(), { target: { value: "4" } });
    await waitFor(() => expect(screen.getByText("没能换：写不进去")).toBeInTheDocument());
    expect(trigger("high")).toBeInTheDocument();
  });
});

describe("一次 PUT 里两个字段都在", () => {
  it("只换 effort 也会把当前模型一起发出去", async () => {
    // 后端 `write_agent()` 是整段重写 `{"agent": {...}}`，不是打补丁——少发一个
    // 字段就等于把它清成 null。
    const calls = await renderPicker();

    fireEvent.click(screen.getByRole("button", { name: "思考深度：mid" }));
    fireEvent.change(screen.getByRole("slider", { name: "思考深度" }), { target: { value: "2" } });

    await waitFor(() =>
      expect(lastAgentBody(calls)).toEqual({ model: Q("gpt-4o-mini"), reasoningEffort: "high" }),
    );
  });

  it("只换模型也会把当前 effort 一起发出去", async () => {
    const calls = await renderPicker();

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: Q("o3") } });

    await waitFor(() =>
      expect(lastAgentBody(calls)).toEqual({ model: Q("o3"), reasoningEffort: "medium" }),
    );
  });

  /**
   * 五档之后（10-05）：作者没碰滑动条，换模型就别借这一下改掉思考深度那一格——旧的 `null` 照旧发 `null`（屏幕上显示 mid）。
   * 证伪：换模型时发显示的那一档（`medium`），这一条红在请求体上。
   */
  it("只换模型、存着旧的 null：effort 照旧发 null，不借这一下改盘", async () => {
    const calls = await renderPicker({ reasoningEffort: null });

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: Q("o3") } });

    await waitFor(() => expect(lastAgentBody(calls)).toEqual({ model: Q("o3"), reasoningEffort: null }));
  });

  it("只换模型、存着旧的 none：发它读出来的那一档 low——后端已经不收 none，原样发回去整笔 422", async () => {
    const calls = await renderPicker({ reasoningEffort: "none" });

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: Q("o3") } });

    await waitFor(() => expect(lastAgentBody(calls)).toEqual({ model: Q("o3"), reasoningEffort: "low" }));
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

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: Q("o3") } });
    await waitFor(() => expect(lastAgentBody(calls)).not.toBeNull());

    expect(calls.map((call) => call.url).filter((url) => /\/work(\?|$)/.test(url))).toEqual([]);
  });
});

describe("没存进去", () => {
  it("界面退回原来那个模型，别让作者以为已经换了", async () => {
    await renderPicker({}, () => json(500, { error: "boom", detail: "写不进去" }));

    fireEvent.change(screen.getByLabelText("这本书用哪个模型"), { target: { value: Q("o3") } });

    await waitFor(() => expect(screen.getByText(/没能换/)).toBeInTheDocument());
    expect(screen.getByLabelText("这本书用哪个模型")).toHaveValue(Q("gpt-4o-mini"));
  });
});

describe("写设置那一会儿不灰（CONTROL 10-15 放开）", () => {
  it("第一笔还挂着：下拉照样按得动；接连再选两个，被盖掉的那一笔不发，盘上最后是最后选的那个", async () => {
    const four = ["gpt-4o-mini", "o3", "o4-mini", "gpt-4.1"].map((model) => ({
      qualified: Q(model),
      profileId: PROFILE_ID,
      providerName: PROVIDER,
      model,
    }));
    const applied: string[] = [];
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    let sent = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/settings/agent")) {
          sent += 1;
          const body = JSON.parse(String(init?.body)) as { model: string };
          if (first) {
            first = false;
            await held;
          }
          // 后端照到达的先后写盘：最后写的那一个就是磁盘上的。
          applied.push(body.model);
          return json(200, { saved: true });
        }
        if (url.endsWith("/settings/model")) return json(200, { ...STORED, models: four });
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );
    render(<AgentPicker />);
    const select = await screen.findByLabelText("这本书用哪个模型");

    fireEvent.change(select, { target: { value: Q("o3") } });
    // 等第一笔真的发出去、挂在半路（同一拍里接连选，排队那一层还没轮到它就被盖掉了，问不到「写着的时候」）。
    await waitFor(() => expect(sent).toBe(1));
    // 变异点：写设置那一会儿 `disabled`（改之前的样子），这里红。
    expect(select).not.toBeDisabled();
    fireEvent.change(select, { target: { value: Q("o4-mini") } });
    expect(select).not.toBeDisabled();
    fireEvent.change(select, { target: { value: Q("gpt-4.1") } });
    expect(select).toHaveValue(Q("gpt-4.1"));
    release();

    await waitFor(() => expect(applied).toEqual([Q("o3"), Q("gpt-4.1")]));
    expect(select).toHaveValue(Q("gpt-4.1"));
  });
});
