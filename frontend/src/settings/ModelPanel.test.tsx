import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ModelPanel } from "./ModelPanel";
import { OTHER_PROVIDER_KEY_NOTE } from "./panel";

const CONFIG_PATH = "/Users/an/.config/navelstar/settings.json";
/** 作者这一次真的敲进去的那一串。**任何地方**出现它都是事故。 */
const PLAINTEXT = "sk-live-0123456789abcdef";

type Call = { url: string; init: RequestInit | undefined };

type BackendOptions = {
  model?: () => Response;
  provider?: () => Response;
  models?: () => Response;
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const STORED = {
  baseUrl: "https://api.example.com/v1",
  apiKey: { configured: true, hint: "…cdef" },
  enabledModels: ["gpt-4o-mini"],
  availableModels: ["gpt-4o-mini", "gpt-4o"],
  model: "gpt-4o-mini",
  reasoningEffort: "medium",
  configPath: CONFIG_PATH,
};

function stubBackend(options: BackendOptions = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      if (url.endsWith("/settings/provider/models")) {
        return (options.models ?? (() => json(200, { models: ["gpt-4o-mini"] })))();
      }
      if (url.endsWith("/settings/provider")) {
        return (options.provider ?? (() => json(200, { saved: true })))();
      }
      if (url.endsWith("/settings/model")) {
        return (options.model ?? (() => json(200, STORED)))();
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

/** 这一次 PUT 请求体里的 `apiKey`。`undefined` 表示压根没发过 PUT。 */
function savedKey(calls: Call[]): string | null | undefined {
  const put = calls.find((call) => call.url.endsWith("/settings/provider") && call.init?.method === "PUT");
  if (put === undefined) return undefined;
  return (JSON.parse(String(put.init?.body)) as { apiKey: string | null }).apiKey;
}

/** 这一次「获取模型列表」请求体里的 `apiKey`。`undefined` 表示压根没发过。 */
function pulledKey(calls: Call[]): string | null | undefined {
  const post = calls.find((call) => call.url.endsWith("/settings/provider/models"));
  if (post === undefined) return undefined;
  return (JSON.parse(String(post.init?.body)) as { apiKey: string | null }).apiKey;
}

/**
 * 明文有没有从**作者正在敲的那个框以外**的地方漏出来。
 *
 * 那个框自己不算：它就是输入的地方，而 §5 要堵的是回填、tooltip、调试输出、错误
 * 提示——凡是作者没在敲、key 却还是出现了的位置。所以这里把那一个 `input` 摘掉
 * 再看剩下的整棵树，另外单独看一遍 `textContent`（它根本不含任何 `input` 的值，
 * 一切「被画成文字」的 key 都会落在这一遍里）。
 */
function keyLeakedOutsideItsOwnInput(secret: string): boolean {
  if ((document.body.textContent ?? "").includes(secret)) return true;
  const clone = document.body.cloneNode(true) as HTMLElement;
  for (const input of clone.querySelectorAll('input[aria-label="API key"]')) input.remove();
  return clone.innerHTML.includes(secret);
}

async function renderPanel() {
  render(<ModelPanel />);
  await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue(STORED.baseUrl));
}

describe("key 绝不回填进输入框", () => {
  it("已经配过 key 时，输入框仍然是空的，遮蔽串只在旁边当状态", async () => {
    stubBackend();
    await renderPanel();

    /*
      把 `hint` 回填进 `value` 会让界面看起来「已经填好了」，作者按下保存就把
      `…cdef` 这个遮蔽串当成真 key 存回了配置文件——界面上一切正常，下一轮对话
      才会以一句 401 的形式露出来，那时没人会想到是设置面板把 key 吃掉了。
    */
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.getByText("已配置 · …cdef")).toBeInTheDocument();
  });

  it("没碰过输入框、地址也没换 → 发出去的 apiKey 是 null", async () => {
    const calls = stubBackend();
    await renderPanel();

    // **地址不动。** 换了地址是另一回事，见「换了 Base URL 就不再用已存的那把 key」。
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedKey(calls)).toBeNull());
  });

  it("动手清空再保存 → 发出去的是空串（显式清除），不是 null", async () => {
    const calls = stubBackend();
    await renderPanel();

    const input = screen.getByLabelText("API key");
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedKey(calls)).toBe(""));
  });

  it("刚存完一份新 key，重读之后输入框还是空的", async () => {
    stubBackend();
    await renderPanel();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    // 「反正刚才是他自己输的，留着显示一下」——那是唯一一条能让明文重新出现在
    // 屏幕上的路，堵死它。
    expect(screen.getByLabelText("API key")).toHaveValue("");
  });
});

describe("明文只活在一次 PUT 的请求体里", () => {
  it("不进 localStorage / sessionStorage / IndexedDB，也不进 console 和 DOM", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    // jsdom 的默认环境里没有 IndexedDB。没有就更没得写——但别把「环境里没有」
    // 悄悄当成「代码没用」：真装上了要照样盯着。
    const indexed =
      typeof indexedDB === "undefined" ? null : vi.spyOn(indexedDB, "open");
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(...args);
      });
    }
    const calls = stubBackend();
    await renderPanel();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(savedKey(calls)).toBe(PLAINTEXT));

    // 一次 PUT 的请求体里有它，这是**唯一**允许的一处。
    const bodies = calls.map((call) => String(call.init?.body ?? ""));
    expect(bodies.filter((body) => body.includes(PLAINTEXT))).toHaveLength(1);

    // 别的地方一处都不许有。
    expect(setItem.mock.calls.flat().join("\n")).not.toContain(PLAINTEXT);
    if (indexed !== null) expect(indexed).not.toHaveBeenCalled();
    expect(JSON.stringify(logged)).not.toContain(PLAINTEXT);
    expect(keyLeakedOutsideItsOwnInput(PLAINTEXT)).toBe(false);
    // 存完那一下连输入框自己也空了，所以这一次整棵树里一处都不该有。
    expect(document.body.innerHTML).not.toContain(PLAINTEXT);
    // URL 也算持久化：它会进历史记录，也会被作者截图。
    expect(window.location.href).not.toContain(PLAINTEXT);
    expect(calls.map((call) => call.url).join("\n")).not.toContain(PLAINTEXT);

    setItem.mockRestore();
    indexed?.mockRestore();
    vi.restoreAllMocks();
  });

  it("保存失败时那句提示里也没有 key", async () => {
    stubBackend({ provider: () => json(500, { error: "boom", detail: "写不进去" }) });
    await renderPanel();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText(/没能保存/)).toBeInTheDocument());
    // 失败时**不清空**作者刚敲的那一串（清了他就得重打一遍），所以框里还有它；
    // 除了那个框，别处一个字都不许有——尤其是那句错误提示。
    expect(screen.getByLabelText("API key")).toHaveValue(PLAINTEXT);
    expect(keyLeakedOutsideItsOwnInput(PLAINTEXT)).toBe(false);
  });
});

describe("「手动添加模型名」常驻", () => {
  it("一次拉取都没发起过的时候它就在", async () => {
    /*
      不是拉取失败之后才冒出来的补救 UI：很多自建服务压根不实现 `/models`，对它们
      来说手填是**唯一**的一条路，不是备用的那条（design 8.6）。
    */
    stubBackend();
    await renderPanel();
    expect(screen.getByLabelText("手动添加模型名")).toBeInTheDocument();
  });

  it("拉取成功之后它还在", async () => {
    stubBackend();
    await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByLabelText("gpt-4o-mini")).toBeInTheDocument());
    expect(screen.getByLabelText("手动添加模型名")).toBeInTheDocument();
  });

  it("填进去的名字进入启用池并被勾上", async () => {
    stubBackend();
    await renderPanel();

    fireEvent.change(screen.getByLabelText("手动添加模型名"), {
      target: { value: "qwen2.5-32b-instruct" },
    });
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));

    const box = await screen.findByLabelText("qwen2.5-32b-instruct");
    expect(box).toBeChecked();
    // 填完就清空，好接着填第二个。
    expect(screen.getByLabelText("手动添加模型名")).toHaveValue("");
  });
});

describe("拉取失败", () => {
  it("把服务端那句话原样显示，不另编一套", async () => {
    // 四种人话已经在后端分好了。前端再编一套，作者看到的就是两个不一致的说法。
    const REASON = "连不上这个 Base URL：请检查地址和本机网络";
    stubBackend({ models: () => json(200, { models: [], error: "unreachable", reason: REASON }) });
    await renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByText(REASON)).toBeInTheDocument());
  });

  it("拉不到也不会把已经勾上的从列表里抹掉", async () => {
    stubBackend({ models: () => json(200, { models: [], error: "unreachable", reason: "连不上" }) });
    await renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByText("连不上")).toBeInTheDocument());
    expect(screen.getByLabelText("gpt-4o-mini")).toBeChecked();
  });
});

describe("那句常驻说明", () => {
  it("写的是后端给的那条真实路径", async () => {
    stubBackend();
    await renderPanel();
    expect(screen.getByText(new RegExp(CONFIG_PATH))).toBeInTheDocument();
  });

  it("后端还没给这个字段时，退到不写路径的那一句，而不是猜一条", async () => {
    stubBackend({ model: () => json(200, { ...STORED, configPath: undefined }) });
    await renderPanel();

    expect(screen.getByText(/用户级配置文件/)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(CONFIG_PATH))).not.toBeInTheDocument();
  });
});

describe("换了 Base URL 就不再用已存的那把 key", () => {
  const OTHER = "https://api.other.com/v1";
  const NEW_KEY = "sk-live-fedcba9876543210";

  const typeBaseUrl = (value: string) =>
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value } });

  it("改了地址、没碰 key → **拉列表**的出站请求体里是空串，不是 null", async () => {
    const calls = stubBackend();
    await renderPanel();

    typeBaseUrl(OTHER);
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));

    /*
      断言的是**实际出站的那个请求体**，不是组件里的哪个状态。`null` 的意思是
      「用已存的那把」——本机后端会拿着上一个服务商的密钥去连这一个，而那一个
      在自己的日志里就收到了别人家的密钥。作者做的事只是改了个地址。
    */
    await waitFor(() => expect(pulledKey(calls)).toBe(""));
    expect(pulledKey(calls)).not.toBeNull();
  });

  it("改了地址、没碰 key → **保存**的出站请求体里也是空串", async () => {
    const calls = stubBackend();
    await renderPanel();

    typeBaseUrl(OTHER);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 存下来的 key 是跟地址绑在一起的。地址换了还留着它，之后每一次对话都会
    // 拿着上一个服务商的密钥去连新的那个。
    await waitFor(() => expect(savedKey(calls)).toBe(""));
  });

  it("改了地址又填了新 key → 发的是新 key", async () => {
    const calls = stubBackend();
    await renderPanel();

    typeBaseUrl(OTHER);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: NEW_KEY } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 「换了地址就发空串」不能把作者刚敲进去的那一把也吃掉。
    await waitFor(() => expect(savedKey(calls)).toBe(NEW_KEY));
  });

  it("把地址改回读回来的那一份 → 又回到 null", async () => {
    const calls = stubBackend();
    await renderPanel();

    typeBaseUrl(OTHER);
    typeBaseUrl(STORED.baseUrl);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 改了一半又改回来不算换服务商。判成换了，作者会平白丢掉一把好好的 key。
    await waitFor(() => expect(savedKey(calls)).toBeNull());
  });

  it("面板上那句提示是**常驻**的，不是一闪而过", async () => {
    stubBackend();
    await renderPanel();

    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).not.toBeInTheDocument();

    typeBaseUrl(OTHER);
    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();

    // 拉一次、再等一轮渲染，它还得在：作者可能先改地址、去别处翻一遍新 key、
    // 几分钟后才回来。那时屏幕上「已配置 · …cdef」还挂着，只有这句话能说清
    // 那个「已配置」指的是上一个服务商。
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByLabelText("gpt-4o-mini")).toBeInTheDocument());
    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();
    expect(screen.getByText("已配置 · …cdef")).toBeInTheDocument();

    // 填了新 key 就不用再说了。
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: NEW_KEY } });
    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).not.toBeInTheDocument();
  });
});
