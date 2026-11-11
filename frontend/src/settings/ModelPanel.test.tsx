import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { organizerStatus } from "./organizerStatus.fixture";
import { ModelPanel } from "./ModelPanel";
import { COMPOSING } from "../ime.testkit";
import {
  KEY_CONFIGURED_PLACEHOLDER,
  KEY_EMPTY_PLACEHOLDER,
  INDEX_LAYER_TITLE,
  OTHER_PROVIDER_KEY_NOTE,
  SAVED_NOTICE_MS,
} from "./panel";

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

/**
 * 这个文件里只有一档。它测的是**那一档里面**的事——key 的三态、圆点、地址换没换、
 * 提示的去留——档案之间的事在 `profiles.test.tsx` 里，别在这儿重测一遍。
 */
const PROFILE = {
  id: "profile-1",
  name: "默认档案",
  baseUrl: "https://api.example.com/v1",
  // `hint` 显式写宽：没配过 key 的时候它是 `null`，推断出来的 `string` 会把
  // 「没配过」那一条挡在类型检查上。
  apiKey: { configured: true, hint: "…cdef" as string | null },
  enabledModels: ["gpt-4o-mini"],
  availableModels: ["gpt-4o-mini", "gpt-4o"],
  keyless: false,
  enabled: true,
  protocol: "openai",
};

/**
 * `GET /settings/model` 的整份读数，形状照实物核对过的后端抄。
 *
 * **顶层再没有 `baseUrl` / `apiKey` / `enabledModels` / `availableModels` 了**：
 * 那四样是波 2 之前从「当前那一档」投影出来的，现在只活在 `profiles[]` 里。
 * `models` 是后端摊平的那张表（限定名 + 显示用的两个字段）。
 */
function stored(profile: Partial<typeof PROFILE> = {}) {
  const one = { ...PROFILE, ...profile };
  return {
    models: one.enabledModels.map((model) => ({
      qualified: `${one.id}:${model}`,
      profileId: one.id,
      providerName: one.name,
      model,
    })),
    model: `${one.id}:gpt-4o-mini`,
    modelStatus: { usable: true, reason: null },
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    writerModel: null,
    writerReasoningEffort: null,
    writerModelStatus: { usable: true, reason: null },
    reasoningEffort: "medium",
    configPath: CONFIG_PATH,
    profiles: [one],
  };
}

const STORED = stored();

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
      // 面板最下面那一段（索引层）挂上去就读一次索引进度。这个文件问的不是索引，给一份正常的。
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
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

/**
 * 打开面板、点那一档：落在「看」。
 *
 * 2026-10-04 起打开设置时谁都没选，下面那块详情（Base URL、key、模型）不画——作者：「只有点击
 * 已有档案，选择编辑档案或者新建档案的时候，才会显示下面的模型列表」。所以先点那一行。**等的
 * 东西一个字没少**：还是等到 Base URL 那一格读回了存着的地址。
 */
async function renderPanel() {
  render(<ModelPanel />);
  fireEvent.click(await screen.findByRole("radio", { name: PROFILE.name }));
  await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue(PROFILE.baseUrl));
}

/**
 * 再按「编辑档案」：地址、key 解锁。
 *
 * 这个文件里凡是往那两格里敲字的、或者问「编辑时保存发出去的 key 是哪一态」的，都从这里起——
 * 「看」的时候那两格锁着，保存发的是存着的原值（`profiles.test.tsx`「看 / 编辑」那一组）。
 */
async function renderEditing() {
  await renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
  await waitFor(() => expect(screen.getByLabelText("Base URL")).toBeEnabled());
  expect(screen.getByLabelText("API key")).toBeEnabled();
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
    const input = screen.getByLabelText("API key");
    expect(input).toHaveValue("");
    // 「已配过」这件事现在由 placeholder 里那串圆点表示，旁边不再挂
    // 「已配置 · …cdef」那个标签（A2）。圆点在 `placeholder` 上而不在 `value` 上，
    // 正是上面这段注释要防的那件事——见「A2 圆点是形状，不是内容」。
    expect(input).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER);
    expect(screen.queryByText("已配置 · …cdef")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain("…cdef");

    // 「看」是锁着的那一格；按「编辑档案」解锁之后也一样：解锁不等于把已存的那一份填回来。
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    await waitFor(() => expect(screen.getByLabelText("API key")).toBeEnabled());
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER);
    expect(document.body.textContent).not.toContain("…cdef");
  });

  it("没碰过输入框、地址也没换 → 发出去的 apiKey 是 null", async () => {
    const calls = stubBackend();
    await renderEditing();

    // **地址不动。** 换了地址是另一回事，见「换了 Base URL 就不再用已存的那把 key」。
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedKey(calls)).toBeNull());
  });

  it("动手清空再保存 → 发出去的是空串（显式清除），不是 null", async () => {
    const calls = stubBackend();
    await renderEditing();

    const input = screen.getByLabelText("API key");
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedKey(calls)).toBe(""));
  });

  it("刚存完一份新 key，重读之后输入框还是空的", async () => {
    stubBackend();
    await renderEditing();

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
    await renderEditing();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(savedKey(calls)).toBe(PLAINTEXT));
    /*
      **等的是「输入框已经清空」这个状态本身。**

      原来只等到上面那一句——「PUT 已经发出去了」——之后就同步断整棵树里没有明文。可输入框
      是**更后面一拍**才空的：保存成功 → `reloadModelSettings()` → 读回一份新设置 →
      seeding effect 重跑 → `setKeyEdit(UNTOUCHED_KEY)`。满负载时这一拍没赶上，断言就落在
      「框里还留着明文」的那一帧上，红的不是行为而是时序（2026-09-17 全量里真红过一次，单跑
      30/30 绿）。

      **断言一个字没放宽**：下面三句仍旧要求整棵树、URL、请求 URL 里一处明文都没有。改的只是
      「等到什么时候才问」——等的还是这条测试自己要求的那个终态，不是随便多等一会儿。
    */
    await waitFor(() => expect(screen.getByLabelText("API key")).toHaveValue(""));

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
    await renderEditing();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: PLAINTEXT } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText(/没能保存/)).toBeInTheDocument());
    // 失败时**不清空**作者刚敲的那一串（清了他就得重打一遍），所以框里还有它；
    // 除了那个框，别处一个字都不许有——尤其是那句错误提示。
    expect(screen.getByLabelText("API key")).toHaveValue(PLAINTEXT);
    expect(keyLeakedOutsideItsOwnInput(PLAINTEXT)).toBe(false);
    // 没存上就还在「编辑」：框没锁，改一下就能再按一次保存。
    expect(screen.getByLabelText("API key")).toBeEnabled();
    expect(screen.getByLabelText("Base URL")).toBeEnabled();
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

  /** 中文输入法开着时打英文名，回车是把拼音栏里的字母上屏（`ime.ts`）——那一下不是「添加」；不带选字标记的回车照常添。 */
  it.each(COMPOSING)("输入法选字时回车（%s）不添，不带选字标记的回车添上并勾上", async (_name, composing) => {
    stubBackend();
    await renderPanel();
    const field = screen.getByLabelText("手动添加模型名");
    fireEvent.change(field, { target: { value: "qwen2.5-32b-instruct" } });

    fireEvent.keyDown(field, { key: "Enter", ...composing });
    expect(field).toHaveValue("qwen2.5-32b-instruct");
    expect(screen.queryByLabelText("qwen2.5-32b-instruct")).toBeNull();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByLabelText("qwen2.5-32b-instruct")).toBeChecked();
    expect(field).toHaveValue("");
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

describe("A1.1 那段「存在哪儿」的说明不再渲染", () => {
  /*
    这个 describe 原来问的是「那句话写得对不对」（真实路径 / 缺字段时的退路），
    现在问的是「它还在不在」——作者连着三次要求删掉面板上的解释性文字，这是其中
    一段。**判断本身没被删**：`storageNote()` 和它那三条测试留在 `panel.test.ts`
    里，`configPath` 也照旧从后端读回来并解析（`api/settings.test.ts`）。这一版少
    的只是「把它画到屏幕上」这一步。

    删掉的代价写在 `panel.ts:storageNote` 的注释里，不必下一个人重新猜：界面上
    从此没有任何地方告诉作者他的 key 明文躺在哪个文件里。安全行为一个字没变。
  */
  it("面板上既没有那条真实路径，也没有那句退路", async () => {
    stubBackend();
    await renderPanel();

    expect(screen.queryByText(new RegExp(CONFIG_PATH))).not.toBeInTheDocument();
    expect(screen.queryByText(/用户级配置文件/)).not.toBeInTheDocument();
    // 整段都不在，不是「换了个说法」。
    expect(document.body.textContent).not.toContain("跟这台机器走");
  });

  it("后端没给 configPath 时也不会冒出那句退路来", async () => {
    // 从前这一条会渲染成「…明文存在用户级配置文件」。现在两种情况都不渲染，
    // 所以「缺字段」这条路上也不该有半句。
    stubBackend({ model: () => json(200, { ...STORED, configPath: undefined }) });
    await renderPanel();

    expect(screen.queryByText(/用户级配置文件/)).not.toBeInTheDocument();
  });
});

describe("A1.2 key 输入框下面那段说明不再渲染", () => {
  /** 被删掉的那段的开头。整句是「输进来的 key 只会随这一次保存发给本机后端…」。 */
  const DELETED = "输进来的 key";

  it("面板上没有它", async () => {
    stubBackend();
    await renderPanel();

    expect(screen.queryByText(new RegExp(DELETED))).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(DELETED);
  });

  it("**`OTHER_PROVIDER_KEY_NOTE` 没有跟着一起被删**", async () => {
    /*
      两段字长得像，删的时候最容易一起划掉——但它们是两回事：上面那段是「key 会
      被送到哪儿」的常识说明，作者说不用；这一段是**只在换了地址时才出现**的警
      告，说的是「已存的那把是上一个服务商的」。删掉它，作者改完地址直接保存，
      本机后端就会拿着 A 家的密钥去连 B 家，而 B 家在自己的日志里收到了 A 家的
      密钥——而屏幕上没有一处提过这件事。
    */
    stubBackend();
    await renderEditing();

    fireEvent.change(screen.getByLabelText("Base URL"), {
      target: { value: "https://api.other.com/v1" },
    });

    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();
  });
});

describe("A2 圆点是形状，不是内容", () => {
  it("已配置：圆点挂在 placeholder 上，`value` 仍然是空的", async () => {
    stubBackend();
    await renderPanel();

    const input = screen.getByLabelText("API key");
    expect(input).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER);
    /*
      **整条约束就压在这一行上。** 圆点进了 `value`，输入框就变成「看起来已经填
      好了」，而作者按下保存时组件发出去的就是那串圆点——「我没动它」于是变成了
      「把我的 key 改成六个点」。配置文件里那把真 key 被六个点覆盖掉，界面上一切
      正常，下一轮对话才以一句 401 露出来。
    */
    expect(input).toHaveValue("");

    // 「编辑」里同一格同一条。
    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    await waitFor(() => expect(screen.getByLabelText("API key")).toBeEnabled());
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER);
    expect(screen.getByLabelText("API key")).toHaveValue("");
  });

  it("不碰输入框直接保存 → 发出去的 `apiKey` 还是 `null`，尤其不是那串圆点", async () => {
    const calls = stubBackend();
    await renderEditing();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(savedKey(calls)).toBeNull());
    // 分开写：`toBeNull()` 只说「是 null」，下面这两条说的是「**不是**圆点」——
    // 圆点串一旦漏进请求体，第一条会红，但红的信息是「期望 null」，看不出是圆点
    // 干的。把它点名写出来，下一个人一眼知道自己撞的是哪条线。
    expect(savedKey(calls)).not.toBe(KEY_CONFIGURED_PLACEHOLDER);
    expect(calls.map((call) => String(call.init?.body ?? "")).join("\n")).not.toContain("•");
  });

  it("圆点个数与那把 key 的长度无关：hint 换一个长度，串还是同一串", async () => {
    // 这一份的 hint 比 `STORED` 的长得多。照长度画圆点的实现，两处会画出不一样
    // 的长度，而这一条和上面那条 `已配置：圆点挂在 placeholder 上` 只能同时绿。
    stubBackend({
      model: () => json(200, stored({ apiKey: { configured: true, hint: "…0123456789abcdef" } })),
    });
    await renderPanel();

    expect(screen.getByLabelText("API key")).toHaveAttribute(
      "placeholder",
      KEY_CONFIGURED_PLACEHOLDER,
    );
    // hint 本身一个字都不许出现在屏幕上——它是遮蔽串，可它仍然是那把 key 的末几位。
    expect(document.body.textContent).not.toContain("0123456789abcdef");
  });

  it("没配过 key：还是那句空态提示，不是圆点", async () => {
    // 一个已经画上圆点的空框会让作者以为里面有东西，他不会去填——然后每一次对话
    // 都因为没有 key 而失败，而设置面板看起来完全正常。
    stubBackend({
      model: () => json(200, stored({ apiKey: { configured: false, hint: null } })),
    });
    await renderPanel();

    const input = screen.getByLabelText("API key");
    expect(input).toHaveAttribute("placeholder", KEY_EMPTY_PLACEHOLDER);
    expect(input).toHaveValue("");
  });

  it("旁边那个「已配置 · …」标签整个没有了", async () => {
    stubBackend();
    await renderPanel();

    expect(screen.queryByText(/已配置/)).not.toBeInTheDocument();
    expect(screen.queryByText(/未配置/)).not.toBeInTheDocument();
  });
});

describe("A3 没有「看一眼已存的 key」这个开关", () => {
  /*
    作者提过想在面板上看一眼已经存着的那把 key，随后**自己撤回了**：要显示它，
    后端就得把明文回给前端，而那正撞上他自己定的那条线——「key 回给前端时必须遮
    蔽，不回明文」。作品包是要发给别人的。

    所以这一版没有眼睛图标，`backend/settings.py` 一个字节没动。这条测试是留给
    下一个人的：那个开关做起来只要十几行，而它安静地把整条约束拆掉——UI 上多一个
    按钮，读路上多一份明文，日志和截图里就都可能有它。要做，先来改这条测试，并且
    连着上面那句「作者自己撤回了」一起读。
  */
  it("key 输入框是 password，而且没有任何东西能把它翻出来", async () => {
    stubBackend();
    await renderPanel();

    expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
    for (const name of [/显示/, /查看/, /眼睛/, /明文/, /show/i, /reveal/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    /*
      面板上一个 `<button>` 都不该多出来。这份清单里现在多了档案那一段的三颗——
      新建、以及那一行上的改名和删除（这份读数里只有一档）——~~和最下面向量检索那一段的一颗（「更新索引」）~~（第 2f 步删了那一节），
      再加索引层那一节的「翻看索引层」（10-26；这份读数里没指定索引模型，暂停 / 全部重建那两颗不出来），再加「上下文窗口设置」那一节每个存下的启用模型一颗「编辑」
      （单 33 第一步，11-11；编辑的是这个模型的上下文窗口，和 key 无关；这份读数里这一档存下一个启用模型）。**开关和单选钮不在这份清单里**：它们是 `checkbox` / `radio`，不是
      `button`，这一条不该管到它们。

      先等最下面那一颗到位再点清单：`renderPanel` 只等到 Base URL 有值就返回，那时索引进度多半还在路上。不等，这一条会按微任务的先后随机红。
      （~~等的是向量检索那一颗「更新索引」，它的字随索引状态变~~：那一节第 2f 步删了，改等索引层那一颗。）
    */
    await screen.findByRole("button", { name: "翻看索引层" });
    /*
      2026-10-04 起多了「看 / 编辑」两种状态，清单按状态各点一遍：「看」多一颗「编辑档案」，
      「编辑」换成「取消」。**两边都不许多出别的**——翻出明文的开关在哪一种状态里冒出来都一样。
    */
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "+新建档案",
      "改名",
      "删除",
      "编辑档案",
      "获取模型列表",
      "+添加",
      "编辑",
      "保存",
      "翻看索引层",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
    await waitFor(() => expect(screen.getByLabelText("API key")).toBeEnabled());
    expect(screen.getByLabelText("API key")).toHaveAttribute("type", "password");
    for (const name of [/显示/, /查看/, /眼睛/, /明文/, /show/i, /reveal/i]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "+新建档案",
      "改名",
      "删除",
      "获取模型列表",
      "+添加",
      "编辑",
      "取消",
      "保存",
      "翻看索引层",
    ]);
  });
});

describe("第 2f 步：删掉嵌入模型之后「模型」这一页只剩两节", () => {
  /*
    作者 10-26 定删掉嵌入模型（单子 order-fe-step2f-remove-embeddings：「删完设置「模型」页只剩对话模型和索引层两节」）。服务商档案那一段
    不算一节「模型」——它管的是从哪儿取模型，两节都从它那张表里选。
  */
  it("对话模型、索引层两节在；嵌入模型、向量检索、按意思找一个字都不在，也不问 /search/ 那几条", async () => {
    const calls = stubBackend();
    await renderPanel();
    await screen.findByRole("button", { name: "翻看索引层" });

    expect(screen.getByText("对话模型")).toBeInTheDocument();
    expect(screen.getByText(INDEX_LAYER_TITLE)).toBeInTheDocument();
    for (const gone of ["嵌入模型", "向量检索", "按意思", "建立索引", "更新索引", "重建索引"]) {
      expect(document.body.textContent, gone).not.toContain(gone);
    }
    expect(calls.map((call) => call.url).filter((url) => url.includes("/search/"))).toEqual([]);
  });
});

describe("A1.3 一个槽，两种去留", () => {
  /*
    作者要的是「保存成功那句话别一直挂着」。这一条**只做一半**，剩下那一半是故意
    不做的：成功那句自己走，失败那句**留着**。

    把两句一起塞进同一套自动消失里最省事——一个字符串、一个定时器、一次
    `setNotice(null)`。而那正是不能做的那件事：一句会自己消失的「没能保存：…」，
    作者三秒后回头看到的是一块干净的空白，屏幕上没有任何东西和「刚才失败了」有
    关，他会把它读成存上了，然后关掉面板。下一次对话报 401，他不会想到是这儿。

    所以下面每一条都盯着「失败那一句身上有没有沾上定时器」，而不只是盯着它这一
    帧还在不在。
  */

  /** 装上假定时器，跑完一定卸掉。**要在 `renderPanel()` 之后装**：RTL 的
   * `waitFor` 自己要用真的计时器，先装上它就会卡在那儿。 */
  async function withFakeTimers(body: () => Promise<void>): Promise<void> {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await body();
    } finally {
      vi.useRealTimers();
    }
  }

  const clickSave = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
  };

  it("成功那句「已保存。」自己消失", async () => {
    stubBackend();
    await renderPanel();

    await withFakeTimers(async () => {
      await clickSave();
      expect(screen.getByText("已保存。")).toBeInTheDocument();

      // 差一毫秒还在：写死的那个时长是有人挑过的，不是「随便一会儿」。
      await act(async () => void vi.advanceTimersByTime(SAVED_NOTICE_MS - 1));
      expect(screen.getByText("已保存。")).toBeInTheDocument();

      await act(async () => void vi.advanceTimersByTime(1));
      expect(screen.queryByText("已保存。")).not.toBeInTheDocument();
    });
  });

  it("失败那句「没能保存：…」**不**消失，而且身上一个定时器都没有", async () => {
    stubBackend({ provider: () => json(500, { error: "boom", detail: "写不进去" }) });
    await renderPanel();

    await withFakeTimers(async () => {
      await clickSave();
      expect(screen.getByText("没能保存：写不进去")).toBeInTheDocument();

      /*
        断言的不是「它这一帧还在」，是**根本没人给它排过队**。只断言「还在」的
        话，把失败那句改成 30 秒后消失，这条测试照样绿——而 30 秒后的空白和 3 秒
        后的空白是同一件事。
      */
      expect(vi.getTimerCount()).toBe(0);

      await act(async () => void vi.advanceTimersByTime(SAVED_NOTICE_MS * 10));
      expect(screen.getByText("没能保存：写不进去")).toBeInTheDocument();
    });
  });

  it("成功之后紧接着失败：成功那一句的定时器不许把失败那句一起撤掉", async () => {
    /*
      两句共用一个槽位，于是有一条只在时序上存在的路：先存成功（排下一个定时
      器），三秒内再存一次、这次失败（槽里换成了报错），定时器到点——它清的是
      「槽」，报错就跟着没了。作者看到的还是那块空白。
    */
    let fails = false;
    stubBackend({
      provider: () => (fails ? json(500, { error: "boom", detail: "写不进去" }) : json(200, { saved: true })),
    });
    await renderPanel();

    await withFakeTimers(async () => {
      await clickSave();
      expect(screen.getByText("已保存。")).toBeInTheDocument();

      fails = true;
      await act(async () => void vi.advanceTimersByTime(SAVED_NOTICE_MS - 1));
      await clickSave();
      expect(screen.getByText("没能保存：写不进去")).toBeInTheDocument();

      await act(async () => void vi.advanceTimersByTime(SAVED_NOTICE_MS * 10));
      expect(screen.getByText("没能保存：写不进去")).toBeInTheDocument();
    });
  });

  it("拉取失败那个槽行为不变：原样显示，也不会自己消失", async () => {
    // 这次改的是**保存**那个槽。拉取失败那句是另一个槽、另一条路，一个字都不该
    // 被顺手改掉——尤其不许被「统一一下提示的消失逻辑」收编进去。
    const REASON = "连不上这个 Base URL：请检查地址和本机网络";
    stubBackend({ models: () => json(200, { models: [], error: "unreachable", reason: REASON }) });
    await renderPanel();

    await withFakeTimers(async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
      });
      expect(screen.getByText(REASON)).toBeInTheDocument();
      expect(vi.getTimerCount()).toBe(0);

      await act(async () => void vi.advanceTimersByTime(SAVED_NOTICE_MS * 10));
      expect(screen.getByText(REASON)).toBeInTheDocument();
    });
  });
});

describe("换了 Base URL 就不再用已存的那把 key", () => {
  const OTHER = "https://api.other.com/v1";
  const NEW_KEY = "sk-live-fedcba9876543210";

  const typeBaseUrl = (value: string) =>
    fireEvent.change(screen.getByLabelText("Base URL"), { target: { value } });

  it("改了地址、没碰 key → **拉列表**的出站请求体里是空串，不是 null", async () => {
    const calls = stubBackend();
    await renderEditing();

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
    await renderEditing();

    typeBaseUrl(OTHER);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 存下来的 key 是跟地址绑在一起的。地址换了还留着它，之后每一次对话都会
    // 拿着上一个服务商的密钥去连新的那个。
    await waitFor(() => expect(savedKey(calls)).toBe(""));
  });

  it("改了地址又填了新 key → 发的是新 key", async () => {
    const calls = stubBackend();
    await renderEditing();

    typeBaseUrl(OTHER);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: NEW_KEY } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 「换了地址就发空串」不能把作者刚敲进去的那一把也吃掉。
    await waitFor(() => expect(savedKey(calls)).toBe(NEW_KEY));
  });

  it("把地址改回读回来的那一份 → 又回到 null", async () => {
    const calls = stubBackend();
    await renderEditing();

    typeBaseUrl(OTHER);
    typeBaseUrl(PROFILE.baseUrl);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    // 改了一半又改回来不算换服务商。判成换了，作者会平白丢掉一把好好的 key。
    await waitFor(() => expect(savedKey(calls)).toBeNull());
  });

  it("面板上那句提示是**常驻**的，不是一闪而过", async () => {
    stubBackend();
    await renderEditing();

    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).not.toBeInTheDocument();

    typeBaseUrl(OTHER);
    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();

    /*
      拉一次、再等一轮渲染，它还得在：作者可能先改地址、去别处翻一遍新 key、
      几分钟后才回来。

      **理由跟着 A2 换了一半。** 从前屏幕上挂的是「已配置 · …cdef」那个标签，这
      句话是用来解释那个「已配置」指的是上一个服务商的。那个标签删掉了，可要解释
      的东西一点没少——输入框里那串圆点接手了它的全部含义：它就是现在屏幕上**唯
      一**说「这儿配过一把 key」的东西，而它同样不会说那把是谁家的。所以两样必须
      同时在场：圆点说「有一把」，这句话说「那把不是这个地址的」。少了圆点，作者
      不知道有 key 可丢；少了这句话，他以为那把 key 现在就能用。
    */
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByLabelText("gpt-4o-mini")).toBeInTheDocument());
    expect(screen.getByText(OTHER_PROVIDER_KEY_NOTE)).toBeInTheDocument();
    expect(screen.getByLabelText("API key")).toHaveAttribute(
      "placeholder",
      KEY_CONFIGURED_PLACEHOLDER,
    );

    // 填了新 key 就不用再说了。
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: NEW_KEY } });
    expect(screen.queryByText(OTHER_PROVIDER_KEY_NOTE)).not.toBeInTheDocument();
  });
});
