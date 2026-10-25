import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PROFILE_ENABLE_MISSING, PROFILE_RENAME_MISSING } from "../api/settings";
import { AgentPicker } from "./AgentPicker";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import { ModelPanel } from "./ModelPanel";
import {
  BLANK_PROFILE_NAME,
  KEY_CONFIGURED_PLACEHOLDER,
  KEY_NOT_NEEDED,
  NEW_PROFILE_NAME,
  NO_PROFILES_YET,
} from "./panel";

/**
 * provider 档案：启用/停用、编辑焦点、新建、删除、改名，以及「无需 key」。
 *
 * 这个文件里的每一条都渲染**两个组件到同一棵树**，理由和 `hotRefresh.test.tsx` 一
 * 样：作者报的事情发生在两个组件之间，只渲染其中一个断言它自己更新了，证明不了任何
 * 东西。启用/停用这条路上的漏尤其藏得深——面板自己那半永远是对的（它就是发起那次
 * 写的那个），错的一直是右下角那个下拉。
 *
 * **这一版最要紧的一条：一行上那两个控件管的是两件事。** 扳开关 = 这一档算不算数
 * （发 `PUT .../enabled`，`models[]` 跟着涨落）；点那一行 = 我现在编辑的是它（纯前端，
 * 一个请求都不发）。从前的「切成 active」把这两件事捆在一起，而 active 已经没有了。
 *
 * **元素一律用作者看得见的文字去认。** 没有一处 `getAllBy*(...)[下标]`：那样的话
 * 「第 i 个是哪一档」这件事源码单方面就能改掉，守卫等于没守——而「按位置认档案」正
 * 是这一版要拔掉的东西，用它来写守卫等于把病当药。
 */

const OLLAMA = "自建 Ollama";
const OPENAI = "OpenAI 正式";

type Profile = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: { configured: boolean; hint: string | null };
  enabledModels: string[];
  availableModels: string[];
  keyless: boolean;
  enabled: boolean;
  protocol: "openai" | "anthropic";
};

type Stored = {
  profiles: Profile[];
  model: string | null;
  embeddingModel: string | null;
  reasoningEffort: string | null;
  configPath: string;
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** 后端的 `HTTPException` 就长这样：一个状态码加一个 `detail`。 */
function failed(status: number, detail: string): Response {
  return new Response(JSON.stringify({ detail }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function profileA(): Profile {
  return {
    id: "profile-a",
    name: OLLAMA,
    baseUrl: "http://127.0.0.1:11434/v1",
    apiKey: { configured: false, hint: null },
    enabledModels: ["gpt-4o-mini"],
    availableModels: ["gpt-4o-mini"],
    keyless: false,
    enabled: true,
    protocol: "openai",
  };
}

function profileB(): Profile {
  return {
    id: "profile-b",
    name: OPENAI,
    baseUrl: "https://api.openai.com/v1",
    apiKey: { configured: true, hint: "…1234" },
    enabledModels: ["qwen2.5-32b-instruct"],
    availableModels: ["qwen2.5-32b-instruct"],
    keyless: false,
    enabled: true,
    protocol: "openai",
  };
}

const A_MODEL = `${OLLAMA} · gpt-4o-mini`;
const B_MODEL = `${OPENAI} · qwen2.5-32b-instruct`;

/**
 * 一个**有记忆**的后端，形状照实物核对过的 `GET /settings/model` 抄。
 *
 * 固定响应桩在这里尤其不行：启用/停用这件事的全部内容就是「下一次 GET 读回来的
 * `models[]` 少了/多了那一档的那几个」。桩成固定的，写成功与否都读回同一份，测试绿着
 * 而作者扳了没反应。
 *
 * `sent` 记下每一次写请求，`calls` 记下**每一次**请求（GET 也算）。前者用来问「发出去
 * 的是什么」，后者用来问一件**没发生**的事：点那一行不该产生任何一次往返。
 */
function statefulBackend(initial?: Partial<Stored>) {
  const state: Stored = {
    profiles: [profileA(), profileB()],
    model: null,
    embeddingModel: null,
    reasoningEffort: "medium",
    configPath: "/Users/an/.config/navelstar/settings.json",
    ...initial,
  };
  const sent: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
  const calls: { method: string; url: string }[] = [];

  /*
    扁平表：**只含已启用档案的模型**，顺序是「档案顺序 × 那一档启用池的顺序」。
    照 `settings.py` 的 `flat_models` 抄，这一侧不排序、不分组、不去重。
  */
  const flat = () =>
    state.profiles
      .filter((one) => one.enabled)
      .flatMap((one) =>
        one.enabledModels.map((model) => ({
          qualified: `${one.id}:${model}`,
          profileId: one.id,
          providerName: one.name,
          model,
        })),
      );

  /*
    照 `settings.py` 的 `_model_status()` 抄的那几句话。**四句各不相同、而且都点名是
    哪一档**——这正是「那句话只能由后端说」的理由，前端分不清是哪一种。

    这里按「哪一档的 id 是这个限定名的前缀」去认，而不是切冒号：模型名自己就带冒号
    （作者本机的 `qwen3-embedding:0.6b`）。**切冒号这件事连桩子里都不做一次**。
  */
  const statusOf = (stored: string | null) => {
    if (stored === null) return { usable: false, reason: "这本书还没有选择模型" };
    const held = state.profiles.find((one) => stored.startsWith(`${one.id}:`));
    if (held === undefined) return { usable: false, reason: `模型“${stored}”所在的档案已删除` };
    const model = stored.slice(held.id.length + 1);
    if (!held.enabled) {
      return { usable: false, reason: `模型“${model}”所在的档案“${held.name}”已停用` };
    }
    if (!held.enabledModels.includes(model)) {
      return { usable: false, reason: `模型“${model}”在档案“${held.name}”中未启用` };
    }
    return { usable: true, reason: null };
  };

  const view = () => ({
    models: flat(),
    model: state.model,
    modelStatus: statusOf(state.model),
    embeddingModel: state.embeddingModel,
    embeddingModelStatus: statusOf(state.embeddingModel),
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    reasoningEffort: state.reasoningEffort,
    configPath: state.configPath,
    profiles: state.profiles,
  });

  const PROFILES = "/settings/provider/profiles/";

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined ? null : JSON.parse(String(init.body));
      calls.push({ method, url });
      if (method !== "GET") sent.push({ method, url, body });

      if (url.endsWith("/settings/model")) return json(view());

      /*
        面板最下面那一段一挂上去就读一次索引状态。这个文件问的不是索引，所以给一份
        「一切正常」的：`reason` 是 `null`，屏幕上就不会多出一句报错——`getByRole("status")`
        那几条断言问的是保存回执那一个槽，多一个 role=status 它们就不知道该指谁了。
      */
      if (url.endsWith("/search/index")) return json(indexStatus());
      if (url.endsWith("/organizer/status")) return json(organizerStatus());

      /*
        启用 / 停用。**只写那一位**：这一档的 `baseUrl`、`apiKey`、`enabledModels`、
        `keyless` 一个字节都不碰（合同 §4）。桩子这一半也必须是真的——写成「停用顺手
        清一次启用池」的话，下面那条「停用再启用，一字不差」测的就是桩子的脾气。
      */
      if (url.includes(PROFILES) && url.endsWith("/enabled") && method === "PUT") {
        const rest = url.split(PROFILES)[1];
        const id = decodeURIComponent(rest.slice(0, rest.length - "/enabled".length));
        const target = state.profiles.find((item) => item.id === id);
        if (target === undefined) return failed(404, "profile not found");
        target.enabled = body.enabled === true;
        return json({ saved: true });
      }

      /*
        改名。**照后端 `settings.py rename_provider` 抄**：只写 `name`，那一档的
        `baseUrl` / `apiKey` / `enabledModels` / `keyless` 一个字节都不碰。

        桩子这一半也必须是真的：写成「改名顺手把整档重设一遍」的话，判据 1 那几条
        逐字段断言测的就是桩子的脾气，而不是前端发了什么。
      */
      if (url.includes(PROFILES) && method === "PATCH") {
        const id = decodeURIComponent(url.split(PROFILES)[1]);
        const target = state.profiles.find((item) => item.id === id);
        if (target === undefined) return failed(404, "profile not found");
        const name = typeof body.name === "string" ? body.name : "";
        // 后端那道兜底：空白名 400（`settings.py` 的 `if not name.strip()`）。
        if (name.trim() === "") return failed(400, "档案名称不能为空");
        target.name = name;
        return json({ saved: true });
      }

      if (url.includes(PROFILES) && method === "DELETE") {
        const id = decodeURIComponent(url.split(PROFILES)[1]);
        const at = state.profiles.findIndex((item) => item.id === id);
        if (at === -1) return json({ saved: false, reason: "找不到这个档案" });
        if (state.profiles.length === 1) return json({ saved: false, reason: "至少要留一个档案" });
        state.profiles.splice(at, 1);
        // 成功时**什么都不带回来**：没有 active 指针要移了。
        return json({ saved: true });
      }

      if (url.endsWith("/settings/provider") && method === "PUT") {
        // `profileId` 现在是必填的（`ProviderSettingsBody` 是 StrictRequest）：
        // 「不传就写当前那一档」的回退连同 active 指针一起没了。桩子照做，缺了就 422。
        if (typeof body.profileId !== "string") return failed(422, "profileId 是必填的");
        const id = body.profileId;
        let target = state.profiles.find((item) => item.id === id);
        if (target === undefined) {
          // 拿一个还不存在的 id 来 PUT 就是新建，而且**生下来就是启用的**
          // （`normalize_user_settings()` 给新档案的 `enabled` 是 `True`）。
          target = {
            id,
            name: (body.name as string | null) ?? "新档案",
            baseUrl: "",
            apiKey: { configured: false, hint: null },
            enabledModels: [],
            availableModels: [],
            keyless: false,
            enabled: true,
            protocol: "openai",
          };
          state.profiles.push(target);
        }
        if (typeof body.name === "string") target.name = body.name;
        target.baseUrl = body.baseUrl;
        target.enabledModels = body.enabledModels;
        target.keyless = body.keyless === true;
        // 协议：给了就存，不给保留原值（新建那一档生下来是 openai）。
        if (body.protocol === "openai" || body.protocol === "anthropic") target.protocol = body.protocol;
        // 三态。非空串才算「配过一把」；`null` 是不动磁盘上那一份。
        if (typeof body.apiKey === "string") {
          target.apiKey =
            body.apiKey === ""
              ? { configured: false, hint: null }
              : { configured: true, hint: `…${body.apiKey.slice(-4)}` };
        }
        // keyless 无条件清空，发生在三态之后（合同 §7）。
        if (target.keyless) target.apiKey = { configured: false, hint: null };
        return json({ saved: true });
      }

      if (url.endsWith("/settings/provider/models")) {
        // 同一条：探哪一档必须写明白，缺了 422，**绝不回退写进别的档案**。
        if (typeof body.profileId !== "string") return failed(422, "profileId 是必填的");
        const target = state.profiles.find((item) => item.id === body.profileId);
        if (target === undefined) return failed(404, "profile not found");
        return json({ models: target.availableModels });
      }

      if (url.endsWith("/settings/agent") && method === "PUT") {
        state.model = body.model;
        state.reasoningEffort = body.reasoningEffort;
        return json({ saved: true });
      }

      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );

  return { state, sent, calls };
}

/** 两个组件，一棵树。**别拆开渲染**——拆开之后这个文件测的东西就没了。 */
function renderBoth() {
  return render(
    <div>
      <ModelPanel />
      <AgentPicker />
    </div>,
  );
}

const modelSelect = () => screen.getByLabelText("这本书用哪个模型");
const options = () =>
  within(modelSelect())
    .getAllByRole("option")
    .map((option) => option.textContent);

/** 按**名字**认那一档的单选钮。名字是作者屏幕上那几个字，不是数组下标。 */
const profileRadio = (name: string | RegExp) => screen.getByRole("radio", { name });
/** 同一行上的另一个控件：那一档算不算数。**和上面那个不是一回事。** */
const enableSwitch = (name: string) =>
  screen.getByRole("checkbox", { name: `启用档案「${name}」` });
/**
 * 等档案那一组停下来再点下一下：扳开关、删、建、改名都先置忙（`switching`），重读完再放开，忙着的时候开关和那几颗按钮是禁用的。
 * 重读那一拍（列表、下拉跟着变）和放开那一拍是**两次渲染**——只等前一拍就去点，满负载下会点在禁用的开关上，一下都不发（10-10
 * 门槛里「删掉的那一档又被读回来」等满 15 秒那一次：点下去那一刻开关是禁用的）。
 */
const settled = (name: string) => waitFor(() => expect(enableSwitch(name)).toBeEnabled());
const keyInput = () => screen.getByLabelText("API key");
const baseUrlInput = () => screen.getByLabelText("Base URL");
const keylessBox = () => screen.getByLabelText(KEY_NOT_NEEDED);

const A_URL = "http://127.0.0.1:11434/v1";
const B_URL = "https://api.openai.com/v1";

/**
 * 点那一行，等详情读回那一档存着的地址。点完落在「看」：地址、key、无需 key 锁着。
 *
 * 2026-10-04 起打开设置时谁都没选（作者：「只有点击已有档案…才会显示下面的模型列表」），
 * 原来那些「一打开就从第一档的框开始」的用例，现在先点那一行——**点完问的东西一个字没少**。
 */
async function look(name: string, url: string) {
  fireEvent.click(await screen.findByRole("radio", { name }));
  await waitFor(() => expect(baseUrlInput()).toHaveValue(url));
}

/** 「看」→「编辑」：按「编辑档案」，等地址那一格解锁。往地址 / key 里敲字的用例都要先过这一步。 */
async function startEditing() {
  fireEvent.click(screen.getByRole("button", { name: "编辑档案" }));
  await waitFor(() => expect(baseUrlInput()).toBeEnabled());
}

/*
  改名那三个控件，一样按名字认。**改名的入口和框都带着那一档的名字**，理由和「删除」
  那一条一样：一排都叫「改名」的话，测试只能按位置去点，而改错一档的名字，作者在
  列表里就再也认不出哪一档是哪一档了。
*/
const RENAMED = "OpenAI 备用号";
const renameButton = (name: string) => screen.getByRole("button", { name: `给档案「${name}」改名` });
const nameInput = (name: string) => screen.getByLabelText(`档案「${name}」的新名字`);
const commitRename = (name: string) =>
  screen.getByRole("button", { name: `保存档案「${name}」的新名字` });

/** 那一档在**后端**上现在是什么样。判据 1 要逐字段看的就是它。 */
function storedB(state: Stored) {
  const found = state.profiles.find((item) => item.id === "profile-b");
  if (found === undefined) throw new Error("profile-b 不在后端上了");
  return found;
}

describe("判据 1：启用/停用一档，选择器的选项跟着变，不刷新页面", () => {
  it("停用一档 → 那一档的模型从下拉里消失", async () => {
    /*
      **这条测的是右下角那个下拉，不是面板。** 面板那一半从来不会错——它就是发起
      那次写的组件。作者看不见新池子的地方一直是选择器。

      证伪：把选择器从共同来源上摘下来（改成挂载时自己 fetch 一次、之后不再读），
      这一条必须红。不红就说明它测的不是同步。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));

    fireEvent.click(enableSwitch(OLLAMA));

    await waitFor(() => expect(options()).toEqual(["未指定模型", B_MODEL]));
    // 中间没有任何一次重新挂载：`renderBoth()` 只调用了一次，也没有人碰过 `key`。
  });

  it("启用回来，那几个模型又出现了", async () => {
    // 单向的实现（比如在选择器里存一份并集）在上一条里照样绿：加进来的一直在。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain(A_MODEL));
    fireEvent.click(enableSwitch(OLLAMA));
    await waitFor(() => expect(options()).not.toContain(A_MODEL));

    await settled(OLLAMA);
    fireEvent.click(enableSwitch(OLLAMA));
    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));
  });

  it("**扳开关只发 `{enabled}`，不把这一档的任何内容发出去**", async () => {
    /*
      合同 §4。停用不是删除的温和版：这条路上顺手捎一次 `PUT /settings/provider`
      （那是整写），作者屏幕上还没保存的草稿就落了盘，或者那一档的启用池被清空。

      整个请求体逐字比，不是 `toMatchObject`：多带一个 `enabledModels: []` 出去，
      这一条必须红。
    */
    const { sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain(A_MODEL));
    fireEvent.click(enableSwitch(OLLAMA));
    await waitFor(() => expect(options()).not.toContain(A_MODEL));

    expect(sent).toEqual([
      {
        method: "PUT",
        url: expect.stringContaining("/settings/provider/profiles/profile-a/enabled"),
        body: { enabled: false },
      },
    ]);
  });

  it("**停用再启用，那一档的地址、key、勾选的模型一字不差**", async () => {
    /*
      「停用顺手清一下 `enabledModels`」这条变异要在这里红：上面那条看的是发出去的
      请求，这一条看的是**磁盘上和屏幕上**——一个走 `saveProvider` 绕过去的实现能骗过
      请求体那一条，而它清掉的是作者只是「先停一会儿」的那一档。
    */
    const { state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain(B_MODEL));

    fireEvent.click(enableSwitch(OPENAI));
    await waitFor(() => expect(options()).not.toContain(B_MODEL));
    // 停着的时候那一档的内容也一样都不许少。
    expect(storedB(state).enabledModels).toEqual(["qwen2.5-32b-instruct"]);

    await settled(OPENAI);
    fireEvent.click(enableSwitch(OPENAI));
    await waitFor(() => expect(options()).toContain(B_MODEL));

    const after = storedB(state);
    expect(after.baseUrl).toBe("https://api.openai.com/v1");
    expect(after.apiKey).toEqual({ configured: true, hint: "…1234" });
    expect(after.enabledModels).toEqual(["qwen2.5-32b-instruct"]);
    expect(after.keyless).toBe(false);
  });

  it("**点那一行只换编辑焦点，一个请求都不发**", async () => {
    /*
      这一版最容易做错的一处：从前点一行同时意味着「切成 active」和「我现在编辑的是
      它」，把开关的处理函数接到行上（或者反过来）看着更顺手。那样作者只是想看一眼 B
      里配了什么，B 就被启用了；他点回 A 的时候 B 又被停用。

      证伪：把行的 `onChange` 接到 `toggleEnabled` 上，这一条必须红——最先红的是
      `expect(calls.length).toBe(before)`，而不是别的什么间接后果。
    */
    const { state, calls } = statefulBackend();
    renderBoth();

    // 设置读回来了、谁都还没选：从这一刻起数。两次点击（谁都没选 → A → B）都不许发请求。
    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));
    const before = calls.length;
    await look(OLLAMA, A_URL);
    expect(calls.length).toBe(before);

    fireEvent.click(profileRadio(OPENAI));

    // 编辑焦点真的换过去了（不然这一条对「点了没反应」也是绿的）。
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));
    expect(calls.length).toBe(before);
    // 两档的启用状态一个都没动：屏幕上和磁盘上都是。
    expect(enableSwitch(OLLAMA)).toBeChecked();
    expect(enableSwitch(OPENAI)).toBeChecked();
    expect(state.profiles.map((one) => one.enabled)).toEqual([true, true]);
  });

  it("停用一个已经在别处被删掉的档案：说人话，不说 `profile not found`", async () => {
    // 404 的 `detail` 不是给作者看的字（`api/settings.ts` 里那一段）。
    const { state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain(B_MODEL));
    // 另一个窗口刚把这一档删掉了；这一侧还没重新读过，屏幕上那一行还在。
    state.profiles = state.profiles.filter((item) => item.id !== "profile-b");

    fireEvent.click(enableSwitch(OPENAI));

    expect(await screen.findByText(PROFILE_ENABLE_MISSING)).toBeInTheDocument();
    expect(screen.queryByText(/profile not found/)).toBeNull();
  });
});

describe("限定名：显示用名字，传输用 id", () => {
  it("下拉里写的是「档案名 · 模型名」，不是那个限定名字符串", async () => {
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));
    // 那个 id 一个字都不该出现在屏幕上。
    expect(screen.queryByText(/profile-a:/)).toBeNull();
  });

  it("**选中之后发出去的是限定名**，不是屏幕上那几个字", async () => {
    /*
      作者要过档案重命名：改个名字不能让所有书里选的模型全失效。所以发出去的必须是
      `<档案id>:<模型名>`。

      证伪：把发出去的值换成 `${providerName}:${model}`，这一条必须红，且红在下面
      那个请求体里的字符串上（会变成「OpenAI 正式:qwen2.5-32b-instruct」）。
    */
    const { sent, state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain(B_MODEL));

    fireEvent.change(modelSelect(), { target: { value: "profile-b:qwen2.5-32b-instruct" } });

    await waitFor(() => expect(state.model).toBe("profile-b:qwen2.5-32b-instruct"));
    expect(sent.filter((one) => one.url.endsWith("/settings/agent"))).toEqual([
      {
        method: "PUT",
        url: expect.stringContaining("/settings/agent"),
        // 两个字段一起发（后端 `write_agent()` 是整段重写）。
        body: { model: "profile-b:qwen2.5-32b-instruct", reasoningEffort: "medium" },
      },
    ]);
  });

  it("**模型名自己带冒号，照样一个字不切**", async () => {
    /*
      作者本机 ollama 上那个就叫 `qwen3-embedding:0.6b`。前端任何一处
      `qualified.split(":")` 都会把它切成 `qwen3-embedding`——屏幕上少半截，发出去的
      也少半截。要档案名就用 `providerName`，要模型名就用 `model`，后端两个都给了。

      证伪：在标签那一处切一次冒号取模型名，这一条必须红在第一句断言上；在发送那一处
      切，红在第二句上。
    */
    const EMBED = "qwen3-embedding:0.6b";
    const { sent, state } = statefulBackend({
      profiles: [{ ...profileA(), enabledModels: [EMBED], availableModels: [EMBED] }, profileB()],
    });
    renderBoth();

    await waitFor(() => expect(options()).toContain(`${OLLAMA} · ${EMBED}`));

    fireEvent.change(modelSelect(), { target: { value: `profile-a:${EMBED}` } });

    await waitFor(() => expect(state.model).toBe(`profile-a:${EMBED}`));
    expect(sent.filter((one) => one.url.endsWith("/settings/agent"))[0].body).toEqual({
      model: `profile-a:${EMBED}`,
      reasoningEffort: "medium",
    });
  });

  it("**顺序照抄后端**：不排序、不分组、不去重", async () => {
    /*
      顺序是「档案顺序 × 那一档启用池的顺序」，后端定的。这一侧排一次就有了第二个
      顺序，而作者记的是他在设置面板里看见的那个。

      证伪：在选择器里按名字排一次序（或者按档案分一次组），这一条必须红——下面这份
      期望里档案是 B 在前、A 在后，组内也不是字典序。
    */
    statefulBackend({
      profiles: [
        { ...profileB(), enabledModels: ["z-model", "a-model"] },
        { ...profileA(), enabledModels: ["m-model"] },
      ],
    });
    renderBoth();

    await waitFor(() =>
      expect(options()).toEqual([
        "未指定模型",
        `${OPENAI} · z-model`,
        `${OPENAI} · a-model`,
        `${OLLAMA} · m-model`,
      ]),
    );
  });
});

describe("判据 2：key 输入框的 value 永远不被回填", () => {
  it("一开始是空的，换去编辑一档配过 key 的之后还是空的", async () => {
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    expect(keyInput()).toHaveValue("");

    // profile-b 磁盘上有一把 key（`configured: true, hint: "…1234"`）。
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));

    expect(keyInput()).toHaveValue("");
  });

  it("换一档编辑不把任何一档的 key 显示在屏幕上", async () => {
    /*
      `hint` 是遮蔽过的，但它仍然是 key 的一部分（末四位）。回填进 `value` 之后作者
      一按保存，那四个字就会被当成真 key 存回去——「我没动」于是变成了「我要把 key
      改成 …1234」。所以这一侧连显示都不显示。
    */
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));

    // 屏幕上的文字里没有它，输入框的 value 和 placeholder 里也没有。
    expect(screen.queryByText(/1234/)).toBeNull();
    expect(keyInput()).toHaveValue("");
    expect(keyInput().getAttribute("placeholder") ?? "").not.toContain("1234");
  });

  it("作者自己敲进去的那一次照常留在框里", async () => {
    // 反面。「永远为空」如果是靠把 `value` 写死成 `""` 实现的，上面两条也绿，
    // 而作者根本填不进 key。
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    fireEvent.change(keyInput(), { target: { value: "sk-live-9999" } });

    expect(keyInput()).toHaveValue("sk-live-9999");
  });
});

describe("判据 3：这本书钉着的模型用不了了，照实标出来，不自动换", () => {
  it("**标的是后端那句话**，选中的还是原来那个", async () => {
    /*
      作者这本书钉在 `profile-a:gpt-4o-mini` 上，他把那一档停用了。**不替他挑一个
      能用的**——那种「顺手换一个」会让这本书在他毫不知情的情况下换掉模型，而他下次
      打开只会发现风格变了却找不到原因。

      标签**原样来自 `modelStatus.reason`**。用不了有四种原因，只有后端分得清是哪一
      种，而且四句话都点名是哪一档。

      证伪一：让它自动挑一个（把 `model` 换成新池子里的第一个），必须红在最后一句。
      证伪二：把标签换成前端写死的一句「模型不可用」，必须红在 `toContain(REASON)`
      那一句上——`options()` 里再也找不到后端那句话。
    */
    statefulBackend({ model: "profile-a:gpt-4o-mini" });
    renderBoth();

    await waitFor(() => expect(modelSelect()).toHaveValue("profile-a:gpt-4o-mini"));

    fireEvent.click(enableSwitch(OLLAMA));

    const REASON = `模型“gpt-4o-mini”所在的档案“${OLLAMA}”已停用`;
    await waitFor(() => expect(options()).toContain(REASON));
    expect(screen.queryByText("模型不可用")).toBeNull();
    expect(modelSelect()).toHaveValue("profile-a:gpt-4o-mini");
  });

  it("整条路上一次 agent 写请求都没有", async () => {
    /*
      上一条只看屏幕。一个「自动挑一个并立刻存下去、界面上再改回来」的实现能骗过它，
      而磁盘上这本书的模型已经被换掉了。这一条看的是发出去的请求。
    */
    const { sent, state } = statefulBackend({ model: "profile-a:gpt-4o-mini" });
    renderBoth();

    await waitFor(() => expect(modelSelect()).toHaveValue("profile-a:gpt-4o-mini"));
    fireEvent.click(enableSwitch(OLLAMA));
    await waitFor(() => expect(options()).not.toContain(A_MODEL));

    expect(sent.filter((one) => one.url.endsWith("/settings/agent"))).toHaveLength(0);
    expect(state.model).toBe("profile-a:gpt-4o-mini");
  });

  it("那一档整个被删掉了也一样：后端说哪一句，屏幕上就是哪一句", async () => {
    // 四种原因不是一句话的四种说法，是四句不同的话。这一条和上面那条用的是同一段
    // 代码路径、不同的 `reason`——写死一句的实现在两条里都红，而它们红的字不一样。
    const { state } = statefulBackend({ model: "profile-b:qwen2.5-32b-instruct" });
    renderBoth();

    await waitFor(() => expect(modelSelect()).toHaveValue("profile-b:qwen2.5-32b-instruct"));

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OPENAI}」` }));

    const REASON = "模型“profile-b:qwen2.5-32b-instruct”所在的档案已删除";
    await waitFor(() => expect(options()).toContain(REASON));
    expect(state.model).toBe("profile-b:qwen2.5-32b-instruct");
  });
});

describe("判据 4：勾上「无需 key」，那一格锁上，屏幕上不出现任何 key 形状", () => {
  it("勾上之后输入框 disabled，且一个圆点都没有", async () => {
    /*
      两件事一起：锁上，并且**不画圆点**。只锁不管圆点的话，屏幕上同时说着「这儿有
      一把 key」和「这儿不需要 key」，而作者能做的只有猜。

      证伪：把 `disabled={keyless}` 去掉，这一条必须红。
    */
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    expect(keyInput()).not.toBeDisabled();

    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    await waitFor(() => expect(keyInput()).toBeDisabled());
    expect(keyInput().getAttribute("placeholder") ?? "").not.toContain("•");
    expect(document.body.textContent ?? "").not.toContain("•");
  });

  it("勾的当前值来自后端，不是本地状态", async () => {
    /*
      合同 §2：`keyless` 是**落盘的档案属性**。这一条把它钉死：勾完之后后端那一份
      也变了，而**另一档没被带着一起翻**——一次保存只写目标那一档。

      本地状态的实现在这里会露馅：屏幕上的勾是它自己的，后端那份还是 `false`。
    */
    const { state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).toBeChecked());
    expect(state.profiles.find((one) => one.id === "profile-a")?.keyless).toBe(true);
    expect(state.profiles.find((one) => one.id === "profile-b")?.keyless).toBe(false);
  });

  it("换去编辑没勾的那一档，勾自己就没了", async () => {
    // 同一件事的另一半：勾是跟着档案走的，不是跟着面板走的。
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));
    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).toBeChecked());

    fireEvent.click(profileRadio(OPENAI));

    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).not.toBeChecked());
    // 点一行落在「看」，那一格本来就锁着；要问的是「无需 key」那道锁跟没跟过来，得进「编辑」问。
    await startEditing();
    expect(keyInput()).not.toBeDisabled();
  });

  it("勾一下也给「已保存。」，和按「保存」按钮同一句", async () => {
    /*
      **代价可以接受，静悄悄不行**（作者 2026-09-04 裁决）。

      勾一下走的是 `save()`，等于把这张表**整个**保存一次——屏幕上那些还没保存的
      Base URL / 启用模型草稿会跟着一起落盘。行为按裁决保持现状，但作者必须**看见
      这是一次保存**：不然他会以为自己只是勾了个框，而磁盘上刚多了一份他没打算存的
      草稿。

      提示复用「保存」按钮那一条，不另造一套——两句「存好了」会各自漂，而漂了之后
      没有人会发现。这一条就是钉住「同一句」：它取的是按钮那一路也取的那个
      `role="status"`。

      证伪：让这条路不出提示（比如勾选那一路绕开 `setNotice({kind:"saved"})`，
      或者 `save()` 只在按钮点进来时才报），这一条必须红。
    */
    const { state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    // 先确认这句话不是本来就挂在那儿的——不然这一条对「根本没提示」也是绿的。
    expect(screen.queryByText("已保存。")).toBeNull();

    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    // ① 作者看得见的那一句，而且落在那个常驻的回执槽里（和按钮那一路同一个）。
    const saved = await screen.findByText("已保存。");
    expect(saved).toBe(within(screen.getByRole("status")).getByText("已保存。"));
    // ② 而且它说的是真的：磁盘上那一档真的翻过去了。一句「已保存。」配着一次没落盘
    //    的保存，比不出提示更糟。
    await waitFor(() =>
      expect(state.profiles.find((one) => one.id === "profile-a")?.keyless).toBe(true),
    );
  });

  it("勾上之后那一档磁盘上的 key 被清掉，界面跟着说没配过", async () => {
    // 合同 §7：`keyless:true` 无条件清空。作者会以为「只是这次不发」，
    // 所以那一格的提示里写着保存时会清掉——这里确认它说的是真的。
    const { state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));
    await startEditing();

    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    await waitFor(() => expect(keyInput()).toBeDisabled());
    expect(storedB(state).apiKey.configured).toBe(false);
  });
});

describe("判据 5：每一档比的是**它自己**存着的那个地址", () => {
  it("**换了服务商就不带上一把 key**，哪怕新地址正好是别档的地址", async () => {
    /*
      `apiKeyForProvider(打进去的, 存着的)` 的第三个入参必须是**编辑中那一档**的
      `baseUrl`。换成 `profiles[0].baseUrl`，作者编辑第二档、把地址改成另一家，比出来
      「和第一档一样，没变」，于是这一档已存的那把 key 被当成没换服务商原样留着——
      下一次对话就拿着它去连新的那一家。

      所以这里故意把 B 的地址改成 **A 的地址**：正确实现看的是「和 B 存着的比，换了」
      → 发 `""`；`profiles[0]` 那个实现看的是「和 A 的比，一样」→ 发 `null`。

      证伪：把那两处的第三个入参换成 `load.profiles[0].baseUrl`，这一条必须红，且红在
      发出去的 `apiKey` 上（`""` 变成 `null`）；那句常驻提示也会跟着不见。
    */
    const { sent, state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));
    await startEditing();

    fireEvent.change(baseUrlInput(), { target: { value: "http://127.0.0.1:11434/v1" } });

    // 作者看得见的那一半：面板上一直挂着一句话说明为什么那把 key 不会被带过去。
    expect(await screen.findByText(/上一个服务商/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    const writes = sent.filter((one) => one.url.endsWith("/settings/provider"));
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toMatchObject({ profileId: "profile-b", apiKey: "" });
    // 磁盘上那一把真的没了——不是只在请求体里好看。
    expect(storedB(state).apiKey.configured).toBe(false);
  });

  it("反向·防假红：地址没动就还是 `null`，磁盘上那把留着", async () => {
    // 挡的是「换了服务商」，不是「保存」。这一条不红，上面那条就可能是靠「永远发空串」
    // 绿的——那会让作者每存一次配置就丢一次 key。
    const { sent, state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));
    // 进「编辑」再按保存：问的是「编辑时地址没动，key 还是 `null`」。「看」的时候 `null` 是写死的，问不出这一句。
    await startEditing();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    expect(sent.filter((one) => one.url.endsWith("/settings/provider"))[0].body).toMatchObject({
      profileId: "profile-b",
      apiKey: null,
    });
    expect(storedB(state).apiKey).toEqual({ configured: true, hint: "…1234" });
    expect(screen.queryByText(/上一个服务商/)).toBeNull();
  });
});

describe("探模型列表：探的是**正在编辑的那一档**", () => {
  /*
    「保存」那条路上 `profileId` 是必填的，上面两条已经在咬。**探模型是同一条请求体
    的另一半，而它一直没人守**：`POST /settings/provider/models` 的 `profileId` 决定
    探回来的列表被存进哪一档，漏发这一位是最难查的一种错——屏幕上一切正常，作者在
    B 上按了「获取模型列表」，模型进了 A。

    两档各自摆一个「不探就不知道」的模型，于是「探回来的是哪一档的列表」这件事，
    在作者屏幕上就是认得出来的，不用只靠请求体。
  */
  const A_ONLY = "gpt-4o";
  const B_ONLY = "qwen2.5-72b-instruct";
  const twoPools = () =>
    statefulBackend({
      profiles: [
        { ...profileA(), availableModels: ["gpt-4o-mini", A_ONLY] },
        { ...profileB(), availableModels: ["qwen2.5-32b-instruct", B_ONLY] },
      ],
    });

  const poolBox = (name: string) => screen.queryByRole("checkbox", { name });
  const pullButton = () => screen.getByRole("button", { name: "获取模型列表" });

  it("**请求体里写明是哪一档**，探回来的池子是那一档的", async () => {
    /*
      证伪：把 `pull()` 里的 `profileId: editing.id` 去掉（或换成 `load.profiles[0].id`），
      这一条必须红，且先红在发出去的请求体上——去掉那一位时桩子照后端 422，换成第一档
      时探回来的是 A 的池子。
    */
    const { sent } = twoPools();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));

    fireEvent.click(pullButton());

    await waitFor(() => expect(poolBox(B_ONLY)).toBeInTheDocument());
    const probes = sent.filter((one) => one.url.endsWith("/settings/provider/models"));
    expect(probes).toHaveLength(1);
    expect(probes[0].body).toMatchObject({ profileId: "profile-b" });
    // A 的那个只在 A 的 `availableModels` 里——它出现就说明探的是另一档。
    expect(poolBox(A_ONLY)).toBeNull();
  });

  it("反向·防假红：编辑焦点在第一档时，探的就是第一档", async () => {
    // 挡的是「写死某一档」：上面那条对着「永远发 `profiles[1]`」也是绿的。
    const { sent } = twoPools();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(pullButton());

    await waitFor(() => expect(poolBox(A_ONLY)).toBeInTheDocument());
    expect(sent.filter((one) => one.url.endsWith("/settings/provider/models"))[0].body).toMatchObject(
      { profileId: "profile-a" },
    );
    expect(poolBox(B_ONLY)).toBeNull();
  });
});

describe("新建一档", () => {
  it("**新建就是一次 PUT**，落盘之后那一行才出现", async () => {
    /*
      后端没有单独的「创建」路由：拿一个还不存在的 `profileId` 去 PUT 就是新建
      （合同 §3）。「先在本地攒一张草稿、保存时才建」看着更干净，但「获取模型列表」
      这颗按钮就在新建之后、保存之前——草稿化之后它会打在一个磁盘上还不存在的档案上，
      而后端那一侧已经定死「探测时找不到档案就报错、绝不回退写进别的档案」。

      证伪：把 `create()` 改成只加一行本地状态，这一条必须红，且红在下面这句
      `expect(writes).toHaveLength(1)` 上——一个请求都没发出去。
    */
    const { sent, state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);

    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    const writes = sent.filter((one) => one.url.endsWith("/settings/provider"));
    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe("PUT");
    // id 是 `newProfile()` 拟的「没被占用的最小那个」——这两档是 `profile-a` /
    // `profile-b`，所以 `profile-1` 还空着。
    expect(writes[0].body).toMatchObject({ profileId: "profile-1", name: NEW_PROFILE_NAME });
    // 磁盘上真的多了一档，不是屏幕上多了一行。
    expect(state.profiles.map((one) => one.name)).toEqual([OLLAMA, OPENAI, NEW_PROFILE_NAME]);
  });

  it("建完编辑焦点就在新的那一档上，原来那两档一个字没动", async () => {
    // 少了这一步，作者点完之后屏幕上多出一行，而他编辑的还是原来那一档——接着他填的
    // 地址和 key 全写进了旧的那一档。
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);

    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    expect(baseUrlInput()).toHaveValue("");
    expect(profileRadio(OLLAMA)).not.toBeChecked();
    expect(profileRadio(OPENAI)).not.toBeChecked();
  });

  it("**新的一档生下来就是启用的，这一侧不补第二次请求**", async () => {
    /*
      `normalize_user_settings()` 给新档案的 `enabled` 就是 `True`。这一侧再发一次
      `PUT .../enabled` 就是两处各说一次「新档案算不算数」，改了一处另一处不知道。
    */
    const { sent } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(enableSwitch(NEW_PROFILE_NAME)).toBeChecked());
    expect(sent.filter((one) => one.url.endsWith("/enabled"))).toHaveLength(0);
  });

  it("新的一档不继承任何一档的 key", async () => {
    const { state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(baseUrlInput()).toHaveValue("https://api.openai.com/v1"));

    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    const fresh = state.profiles.find((one) => one.name === NEW_PROFILE_NAME);
    expect(fresh?.apiKey).toEqual({ configured: false, hint: null });
    // 借来的那一档也没被动过。
    expect(storedB(state).apiKey.configured).toBe(true);
  });

  it("**一档都没有时也画得出来**：一句话加那颗按钮，不是一片空白", async () => {
    /*
      `_profile_list()` 在**全新安装**上就返回 `[]`（配置文件还不存在），而
      `profileId` 现在是必填的。档案那一段照旧「空就整段不画」的话，作者手里既没有
      「新建档案」可点、「保存」也永远发不出去——一个刚装好的作品打开设置面板是条死路。

      证伪：把那一段的渲染条件改回 `load.profiles.length > 0`，这一条必须红。
    */
    statefulBackend({ profiles: [] });
    renderBoth();

    expect(await screen.findByText(NO_PROFILES_YET)).toBeInTheDocument();
    // 「保存」发不出去（没有一档可写）——~~按钮灰着~~，2026-10-04 起谁都没选时详情整块不画，
    // 连那颗按钮都没有；那条出路是可点的。
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    expect(screen.queryByText(NO_PROFILES_YET)).toBeNull();
    expect(screen.getByRole("button", { name: "保存" })).not.toBeDisabled();
  });
});

describe("删掉一档", () => {
  it("按名字删，剩下的那些不动", async () => {
    // **按名字认那个按钮**。一排都叫「删除」的话，测试只能按位置去点，而「第几个是
    // 哪一档」源码单方面就能改——删错一档，那一档的 key 就没了。
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OPENAI}」` }));

    await waitFor(() => expect(screen.queryByRole("radio", { name: OPENAI })).toBeNull());
    expect(profileRadio(OLLAMA)).toBeChecked();
  });

  it("删掉正在看的那一档：回到谁都没选，选择器跟着换", async () => {
    /*
      ~~删掉正在编辑的那一档，编辑焦点自己退到第一档（`editing` 退到 `profiles[0]`）~~ ——
      那条退路作者 2026-10-04 推翻了：详情只给作者点出来的那一档。删掉正在看的那一档，**谁都
      不替他挑**：列表里一行都不选中，下面那块详情收起来。

      证伪：把「退到 `profiles[0]`」装回去，这一条红在 `not.toBeChecked()` 上——剩下那一档被
      选中了，详情里摆着它的地址。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));
    await look(OLLAMA, A_URL);

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OLLAMA}」` }));

    await waitFor(() => expect(screen.queryByRole("radio", { name: OLLAMA })).toBeNull());
    await waitFor(() => expect(options()).toEqual(["未指定模型", B_MODEL]));
    expect(profileRadio(OPENAI)).not.toBeChecked();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
  });

  it("删掉的那一档又被读回来（同一个 id），详情不会自己弹出来", async () => {
    /*
      `remove()` 里那句「被删的正是在看的那一档就清成 `null`」守的是这一种：只靠「找不到那个
      id 就是 `null`」的话，`shown` 还攥着那个 id——另一个窗口建了一档、拿到同一个 `profile-N`，
      这一侧任何一次重读都会把它读回来，详情自己弹出来，还带着删之前那一档的「编辑」。

      证伪：把那一句拿掉，这一条红在最后两句上。
    */
    const { state } = statefulBackend();
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();
    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OPENAI}」` }));
    await waitFor(() => expect(screen.queryByRole("radio", { name: OPENAI })).toBeNull());
    expect(screen.queryByLabelText("Base URL")).toBeNull();

    // 另一个窗口又建回了同一个 id 的一档；扳一下 A 的开关，这一侧重读一次就把它读回来了。
    state.profiles.push(profileB());
    await settled(OLLAMA);
    fireEvent.click(enableSwitch(OLLAMA));
    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());

    expect(profileRadio(OPENAI)).not.toBeChecked();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
  });

  it("删最后一档时把后端那句话原样显示，档案还在", async () => {
    // 「至少要留一个档案」这条规则不在这一侧复制。复制一份，规则改了这边不知道，
    // 作者会看到两个不一致的说法。
    statefulBackend({ profiles: [profileA()] });
    renderBoth();

    await look(OLLAMA, A_URL);

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OLLAMA}」` }));

    expect(await screen.findByText("至少要留一个档案")).toBeInTheDocument();
    expect(profileRadio(OLLAMA)).toBeInTheDocument();
  });
});

describe("给一档改名", () => {
  it("改完名，那一档其余的字段逐个还是原来那样", async () => {
    /*
      **判据 1。** 改名走 `PATCH /settings/provider/profiles/{id}`，它只写 `name`。

      证伪：把实现改成图省事走 `PUT /settings/provider`（那条是整写：地址、key、
      启用池、keyless 四样全在请求体里），这一条必须红——最先红的是下面那句
      `expect(after.baseUrl)`。红在哪里就是作者会丢掉什么：地址被清空、那把已经配好
      的 key 跟着一起没了（后端只在 `apiKey is None` 且地址没变时才留下磁盘上那把）。
    */
    const { state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());

    const after = storedB(state);
    expect(after.name).toBe(RENAMED);
    expect(after.baseUrl).toBe("https://api.openai.com/v1");
    expect(after.apiKey).toEqual({ configured: true, hint: "…1234" });
    expect(after.enabledModels).toEqual(["qwen2.5-32b-instruct"]);
    expect(after.availableModels).toEqual(["qwen2.5-32b-instruct"]);
    expect(after.keyless).toBe(false);
    expect(after.enabled).toBe(true);
  });

  it("整条路上只发一次 PATCH，请求体里只有名字", async () => {
    /*
      上面那条看的是**结果**，这一条看的是**发出去的东西**。两条都要：一个整写实现
      要是恰好把每个字段都原样发了一遍，上面那条会绿——而它离改坏作者的配置只差一次
      漏发。这里直接钉住「只有 name 这一个键」。
    */
    const { sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());
    const before = sent.length;

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());

    expect(sent.slice(before)).toEqual([
      {
        method: "PATCH",
        url: expect.stringContaining("/settings/provider/profiles/profile-b"),
        body: { name: RENAMED },
      },
    ]);
  });

  it("改完不刷新页面，列表里那个名字当场就变了", async () => {
    /*
      **判据 3。** 新名字是从**共用的那一份**读回来的，不是这一侧留的副本：把
      `commitRename` 里那句 `await reloadModelSettings()` 拿掉，这一条必须红——
      屏幕上会一直是旧名字，直到作者整页刷新。那正是 D-2b 报上来的那个病。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());
    const list = screen.getByRole("list", { name: "服务商档案" });

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());
    expect(screen.queryByRole("radio", { name: OPENAI })).toBeNull();
    // 还是同一个 `<ul>`：中间没有整页刷新，也没有谁拿 `key` 把这一块重挂一遍。
    expect(screen.getByRole("list", { name: "服务商档案" })).toBe(list);
  });

  it("**改名也换掉下拉里那几个字**——它们是同一份来源", async () => {
    // 显示用的是 `models[].providerName`。改名之后下拉里还写着旧名字，就是那一侧
    // 自己留了一份副本；而发出去的限定名一个字没变，正是「改名不让选中的模型失效」。
    statefulBackend({ model: "profile-b:qwen2.5-32b-instruct" });
    renderBoth();

    await waitFor(() => expect(options()).toContain(B_MODEL));

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() =>
      expect(options()).toContain(`${RENAMED} · qwen2.5-32b-instruct`),
    );
    expect(options()).not.toContain(B_MODEL);
    // 那本书钉着的还是同一个限定名，一次都没失效。
    expect(modelSelect()).toHaveValue("profile-b:qwen2.5-32b-instruct");
  });

  it("改的是名字，不是「我在编辑哪一档」，也不是「它算不算数」", async () => {
    /*
      给**另一档**改名，编辑焦点不许动：改名顺手换焦点的话，作者下一次按「保存」
      写进去的是另一档的地址和 key。启用状态也一样，一位都不许翻。
    */
    const { state, sent } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());

    expect(profileRadio(OLLAMA)).toBeChecked();
    expect(screen.getByRole("radio", { name: RENAMED })).not.toBeChecked();
    expect(state.profiles.map((one) => one.enabled)).toEqual([true, true]);
    expect(sent.some((one) => one.url.endsWith("/enabled"))).toBe(false);
    expect(sent.some((one) => one.url.endsWith("/settings/provider"))).toBe(false);
  });

  it("空白名在前端就被挡回去，一个请求都不发", async () => {
    /*
      **判据 2。** 后端那道 400 是兜底，不是第一道：让它飞一圈再弹回来，中间那一拍
      屏幕上那一行就已经没有名字了。

      证伪：把 `commitRename` 里 `if (name === "")` 那道闸门关掉，这一条必须红——
      最先红的是紧跟在点击后面那句 `expect(sent.length).toBe(before)`（请求是在点击
      那一拍里同步发出去的，发了就已经记在 `sent` 里）。

      **这一侧只有这一道闸门**：不给「保存」按钮再加一个 `disabled={空名}`。两道
      等价的闸门拆掉一道另一道还挡着，这条变异就会假绿。
    */
    const { state, sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: "   " } });
    const before = sent.length;
    fireEvent.click(commitRename(OPENAI));

    expect(sent.length).toBe(before);
    expect(screen.getByText(BLANK_PROFILE_NAME)).toBeInTheDocument();
    expect(storedB(state).name).toBe(OPENAI);

    // 反向·防假红：挡的是空名，不是所有名字。改一下就存得进去。
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());
    expect(storedB(state).name).toBe(RENAMED);
  });

  it("后端说这一档已经不在了，说的是人话，那一行不变", async () => {
    /*
      404 的 `detail` 是 `profile not found`，那不是给作者看的字。这一侧换成自己那
      一句；空白名那条 400 的 `detail` 是人话，则原样转（后端已经分好了，前端不再
      编第二套说法）。
    */
    const { state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    // 另一个窗口刚把这一档删掉了；这一侧还没重新读过，屏幕上那一行还在。
    state.profiles = state.profiles.filter((item) => item.id !== "profile-b");
    fireEvent.click(commitRename(OPENAI));

    expect(await screen.findByText(PROFILE_RENAME_MISSING)).toBeInTheDocument();
    expect(screen.queryByText(/profile not found/)).toBeNull();
    expect(profileRadio(OPENAI)).toBeInTheDocument();
  });

  it("按「取消」什么都没发生", async () => {
    const { state, sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OPENAI)).toBeInTheDocument());

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    const before = sent.length;
    fireEvent.click(screen.getByRole("button", { name: `放弃给档案「${OPENAI}」改名` }));

    expect(sent.length).toBe(before);
    expect(screen.queryByLabelText(`档案「${OPENAI}」的新名字`)).toBeNull();
    expect(storedB(state).name).toBe(OPENAI);
  });
});

/**
 * 发出去之前先停住的那一条：`profileId` 是这一档的 `PUT /settings/provider` 在 `release()` 之前
 * 不落地。用来造「存的路上作者又点了别的」——这一层不排定时器，只让那一条晚到。
 */
function holdSave(profileId: string): () => void {
  const answer = globalThis.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/provider") && init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { profileId?: string };
        if (body.profileId === profileId) await gate;
      }
      return answer(input, init);
    }),
  );
  return release;
}

/**
 * 「获取模型列表」按**地址**答：`at` 里写了的地址回那一份（字符串就是那句失败的话），
 * 别的照 `statefulBackend` 回那一档的 `availableModels`。真后端也是这样——探的是哪个地址，
 * 回的就是那家的列表。
 */
function modelsByAddress(at: Record<string, string[] | string>): void {
  const answer = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/provider/models")) {
        const body = JSON.parse(String(init?.body)) as { baseUrl: string };
        const there = at[body.baseUrl];
        if (typeof there === "string") return json({ models: [], error: "unreachable", reason: there });
        if (there !== undefined) return json({ models: there });
      }
      return answer(input, init);
    }),
  );
}

describe("看 / 编辑：列表和详情分开（作者 2026-10-04）", () => {
  /*
    作者原话：「项目设置-服务商档案里，隔离开档案item和下面的BASE URL、API key和模型列表。只有点击
    已有档案，选择编辑档案或者新建档案的时候，才会显示下面的模型列表。点击现有档案的时候，模型
    列表可以编辑，BASE URL、API KEY是disabled field状态只能看不能读；新建或编辑档案的时候可以修改
    BASE url和API key」。

    下面每一条都写着它要红的那条变异。
  */
  const OTHER = "https://api.other.com/v1";
  const B_MORE = "qwen2.5-72b-instruct";
  const twoModelsOnB = () =>
    statefulBackend({
      profiles: [profileA(), { ...profileB(), availableModels: ["qwen2.5-32b-instruct", B_MORE] }],
    });
  const editButton = () => screen.queryByRole("button", { name: "编辑档案" });
  const cancelButton = () => screen.queryByRole("button", { name: "取消" });
  const providerWrites = <T extends { url: string }>(sent: T[]) =>
    sent.filter((one) => one.url.endsWith("/settings/provider"));

  it("打开设置谁都没选：只有列表和「新建档案」，没有地址、key、模型", async () => {
    /*
      证伪：把「没点过就退到 `profiles[0]`」装回去，这一条红在第一句 `not.toBeChecked()` 上，
      往下 Base URL 那一格也会冒出来。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));

    expect(profileRadio(OLLAMA)).not.toBeChecked();
    expect(profileRadio(OPENAI)).not.toBeChecked();
    expect(screen.queryByLabelText("Base URL")).toBeNull();
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.queryByLabelText(KEY_NOT_NEEDED)).toBeNull();
    expect(screen.queryByRole("list", { name: "启用哪些模型" })).toBeNull();
    expect(screen.queryByLabelText("手动添加模型名")).toBeNull();
    expect(screen.queryByRole("button", { name: "获取模型列表" })).toBeNull();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    // 列表那一块照常在，出路也在。
    expect(screen.getByRole("list", { name: "服务商档案" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新建档案/ })).toBeEnabled();
  });

  it("点一行 →「看」：地址、key、无需 key 锁着，详情顶上写着是哪一档，模型那一块能用", async () => {
    /*
      证伪：把三格里任何一格的 `!editable` 拿掉（「看状态下框没锁」），这一条红在那一格的
      `toBeDisabled()` 上。
    */
    twoModelsOnB();
    renderBoth();

    await look(OPENAI, B_URL);

    expect(baseUrlInput()).toBeDisabled();
    expect(keyInput()).toBeDisabled();
    expect(keylessBox()).toBeDisabled();
    // 锁着也看得见：地址是存着的那一个；key 照旧只有 placeholder 那串圆点，value 是空的。
    expect(baseUrlInput()).toHaveValue(B_URL);
    expect(keyInput()).toHaveValue("");
    expect(keyInput()).toHaveAttribute("placeholder", KEY_CONFIGURED_PLACEHOLDER);

    expect(screen.getByRole("region", { name: `档案「${OPENAI}」` })).toBeInTheDocument();
    expect(editButton()).toBeInTheDocument();
    expect(cancelButton()).toBeNull();

    // 模型那一块不跟着锁：勾选、手填、拉取、保存都按得动。
    expect(screen.getByRole("checkbox", { name: "qwen2.5-32b-instruct" })).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: B_MORE })).toBeEnabled();
    expect(screen.getByLabelText("手动添加模型名")).toBeEnabled();
    expect(screen.getByRole("button", { name: "获取模型列表" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
  });

  it("「看」里勾一个模型保存：发出去的地址是存着的原值，key 是「没碰过」，磁盘上那把留着", async () => {
    /*
      「看」的「保存」只存模型那一部分。框锁着不等于发出去的就对：发空地址，后端照单写下，地址
      没了、跟着地址走的那把 key 也一起被清掉。

      证伪：「看状态下保存把地址发空」——红在请求体逐字比那一句；key 发 `""` 的话同一句红，
      磁盘上那把也跟着没了。
    */
    const { sent, state } = twoModelsOnB();
    renderBoth();

    await look(OPENAI, B_URL);
    fireEvent.click(screen.getByRole("checkbox", { name: B_MORE }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    expect(providerWrites(sent)).toEqual([
      {
        method: "PUT",
        url: expect.stringContaining("/settings/provider"),
        body: {
          profileId: "profile-b",
          baseUrl: B_URL,
          apiKey: null,
          enabledModels: ["qwen2.5-32b-instruct", B_MORE],
          keyless: false,
          // 协议也是存着的原值（2026-10-05 起每一次保存都带；「看」里发的同地址一样是存着的那一份）。
          protocol: "openai",
        },
      },
    ]);
    expect(storedB(state).baseUrl).toBe(B_URL);
    expect(storedB(state).apiKey).toEqual({ configured: true, hint: "…1234" });
    expect(storedB(state).enabledModels).toEqual(["qwen2.5-32b-instruct", B_MORE]);
    // 存完还在「看」：这次本来就没解锁过。
    expect(baseUrlInput()).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: B_MORE })).toBeChecked();
  });

  it("「看」里「获取模型列表」：拿存着的地址去探，key 发 `null`（用存着的那把）", async () => {
    const { sent } = statefulBackend();
    renderBoth();

    await look(OPENAI, B_URL);
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));

    await waitFor(() =>
      expect(sent.filter((one) => one.url.endsWith("/settings/provider/models"))).toHaveLength(1),
    );
    expect(sent.filter((one) => one.url.endsWith("/settings/provider/models"))[0].body).toMatchObject({
      profileId: "profile-b",
      baseUrl: B_URL,
      apiKey: null,
    });
  });

  it("「编辑档案」：地址、key、无需 key 解锁，模型那一块照旧能用；「编辑档案」换成「取消」", async () => {
    statefulBackend();
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();

    expect(baseUrlInput()).toBeEnabled();
    expect(keyInput()).toBeEnabled();
    expect(keylessBox()).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: "qwen2.5-32b-instruct" })).toBeEnabled();
    expect(editButton()).toBeNull();
    expect(cancelButton()).toBeInTheDocument();
    // 解锁不等于把存着的 key 填回来。
    expect(keyInput()).toHaveValue("");
  });

  it("「取消」：丢掉地址 / key 的草稿，回到「看」，一个请求都不发", async () => {
    /*
      证伪：「取消不丢草稿」（`cancelEdit` 里不重设地址 / key）——红在「取消」之后地址那一格
      还挂着草稿那一句；只漏 key 那一半的话，红在 key 那一格的 `toHaveValue("")` 上。
    */
    const { sent, state } = statefulBackend();
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();
    fireEvent.change(baseUrlInput(), { target: { value: OTHER } });
    fireEvent.change(keyInput(), { target: { value: "sk-live-draft" } });

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(baseUrlInput()).toHaveValue(B_URL);
    expect(keyInput()).toHaveValue("");
    expect(baseUrlInput()).toBeDisabled();
    expect(keyInput()).toBeDisabled();
    expect(editButton()).toBeInTheDocument();
    expect(screen.queryByText(/上一个服务商/)).toBeNull();
    expect(sent).toEqual([]);

    // 再进「编辑」，框里是存着的那一份，不是刚才那份草稿；这一下按「保存」，发出去的也是它。
    await startEditing();
    expect(baseUrlInput()).toHaveValue(B_URL);
    expect(keyInput()).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    expect(providerWrites(sent)[0].body).toMatchObject({ baseUrl: B_URL, apiKey: null });
    expect(storedB(state).apiKey).toEqual({ configured: true, hint: "…1234" });
  });

  it("「编辑」里保存成功 → 回到「看」，地址 / key 重新锁上", async () => {
    /*
      证伪：「保存后还停在编辑」（`save()` 存完不放回「看」）——红在等地址那一格锁上的那一句。
    */
    const { state } = statefulBackend();
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();
    fireEvent.change(baseUrlInput(), { target: { value: OTHER } });
    fireEvent.change(keyInput(), { target: { value: "sk-live-5678" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    await waitFor(() => expect(baseUrlInput()).toBeDisabled());
    expect(keyInput()).toBeDisabled();
    expect(editButton()).toBeInTheDocument();
    expect(cancelButton()).toBeNull();
    // 锁上之后看到的是存下去的那一份；key 框照旧是空的，明文没留在框里。
    expect(baseUrlInput()).toHaveValue(OTHER);
    expect(keyInput()).toHaveValue("");
    expect(storedB(state).baseUrl).toBe(OTHER);
    expect(storedB(state).apiKey).toEqual({ configured: true, hint: "…5678" });
  });

  it("勾「无需 key」也是一次保存，但留在「编辑」：作者还没填完的地址不用再点一次「编辑档案」", async () => {
    /*
      证伪：让勾选那一路也放回「看」，这一条红在 `baseUrlInput()).toBeEnabled()` 上。
    */
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    fireEvent.click(keylessBox());

    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());
    await waitFor(() => expect(keylessBox()).toBeChecked());
    expect(baseUrlInput()).toBeEnabled();
    expect(cancelButton()).toBeInTheDocument();
  });

  it("从一档的「编辑」点去另一档：那一档落在「看」，不是解锁的", async () => {
    /*
      证伪：点一行只换 id、沿用上一档的状态，这一条红在 B 的地址那一格 `toBeDisabled()` 上。
    */
    statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    await startEditing();
    await look(OPENAI, B_URL);

    expect(baseUrlInput()).toBeDisabled();
    expect(keyInput()).toBeDisabled();
    expect(editButton()).toBeInTheDocument();
  });

  it("「新建档案」落在「编辑」：地址、key 一上来就填得进", async () => {
    /*
      证伪：「新建后是看状态」——红在新那一档地址那一格的 `toBeEnabled()` 上。
    */
    const { state } = statefulBackend();
    renderBoth();

    await look(OLLAMA, A_URL);
    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    await waitFor(() => expect(baseUrlInput()).toHaveValue(""));
    expect(baseUrlInput()).toBeEnabled();
    expect(keyInput()).toBeEnabled();
    expect(keylessBox()).toBeEnabled();
    expect(screen.getByRole("region", { name: `档案「${NEW_PROFILE_NAME}」` })).toBeInTheDocument();
    expect(editButton()).toBeNull();
    expect(cancelButton()).toBeInTheDocument();

    // 填上地址存下去，回到「看」。
    fireEvent.change(baseUrlInput(), { target: { value: "http://127.0.0.1:8080/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(baseUrlInput()).toBeDisabled());
    expect(state.profiles.find((one) => one.name === NEW_PROFILE_NAME)?.baseUrl).toBe(
      "http://127.0.0.1:8080/v1",
    );
  });

  it("新建之后按「取消」：那一档留着（不发删除），回到「看」", async () => {
    // 自动删要发一次删除请求，作者没要。
    const { sent, state } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", A_MODEL, B_MODEL]));
    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));
    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    await waitFor(() => expect(baseUrlInput()).toBeEnabled());

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked();
    expect(baseUrlInput()).toBeDisabled();
    expect(sent.some((one) => one.method === "DELETE")).toBe(false);
    expect(state.profiles.map((one) => one.name)).toEqual([OLLAMA, OPENAI, NEW_PROFILE_NAME]);
  });

  it("存的路上作者新建了一档：存完只把**存的那一档**放回「看」，新的那一档还在「编辑」", async () => {
    /*
      证伪：存完不认是哪一档、直接放回「看」（`setShown({ id: savedId, mode: "view" })`），
      这一条红在最后两句上——详情被拽回 B，新的那一档的「编辑」没了。
    */
    statefulBackend();
    const release = holdSave("profile-b");
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));
    await waitFor(() => expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked());
    await waitFor(() => expect(baseUrlInput()).toHaveValue(""));

    release();
    await waitFor(() => expect(screen.getByText("已保存。")).toBeInTheDocument());

    expect(profileRadio(NEW_PROFILE_NAME)).toBeChecked();
    expect(baseUrlInput()).toBeEnabled();
  });

  it("「取消」之后，拿草稿地址探回来的列表和那句失败都不留在「看」里", async () => {
    /*
      编辑时把地址改成另一家、拉了一次列表，再「取消」：那张列表是那一家的。留在「看」里，作者
      照着它勾模型、按「保存」，这一档的启用池里就有了它的服务商根本没有的模型。

      证伪：「看」也认草稿地址探回来的那一份（`applies` 恒真），这一条红在 `other-only` 还在
      那一句上；失败那句同理。
    */
    statefulBackend();
    modelsByAddress({ [OTHER]: ["other-only"], "https://down.example.com/v1": "连不上这个 Base URL" });
    renderBoth();

    await look(OPENAI, B_URL);
    await startEditing();
    fireEvent.change(baseUrlInput(), { target: { value: OTHER } });
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "other-only" })).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("checkbox", { name: "other-only" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "qwen2.5-32b-instruct" })).toBeChecked();

    // 失败那句也一样：说的是一个已经丢掉的地址。
    await startEditing();
    fireEvent.change(baseUrlInput(), { target: { value: "https://down.example.com/v1" } });
    fireEvent.click(screen.getByRole("button", { name: "获取模型列表" }));
    await waitFor(() => expect(screen.getByText("连不上这个 Base URL")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(screen.queryByText("连不上这个 Base URL")).toBeNull();
  });
});

describe("老形状的响应（顶层投影、没有 `models`）", () => {
  it("**整份拒绝**：说读不到，而不是画一份看着正常的空配置", async () => {
    /*
      波 2 之前的后端回的是从「当前那一档」投影出来的顶层 `baseUrl` / `apiKey` /
      `enabledModels` / `availableModels`，没有 `models`、没有 `modelStatus`。

      这一条钉的是 `parseModels` 里那个选择：**`models` 缺席是畸形，不是空列表**。
      当空列表的话，屏幕上会是一句「还没有可用的模型」加一个空档案列表——每一处都像是
      作者自己还没填，没有一处像是出了错。他会照着重建一遍再保存，把真正存着的那份
      盖掉。所以宁可具名地说读不到。

      这一条同时是那句「一处都不许留」的守卫：只要还有一处读顶层投影，它就得先让这份
      响应通过校验，而这里要求它通不过。
    */
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.endsWith("/settings/model")) {
          return json({
            baseUrl: "http://127.0.0.1:11434/v1",
            apiKey: { configured: false, hint: null },
            enabledModels: ["gpt-4o-mini"],
            availableModels: ["gpt-4o-mini"],
            model: null,
            reasoningEffort: null,
            configPath: "/Users/an/.config/navelstar/settings.json",
          });
        }
        // 设置读不出来和索引读不读得出来是两件事：这一条给一份正常的，好让下面那句
        // 「读不到当前设置」只可能来自上面那份畸形的响应。
        if (url.endsWith("/search/index")) return json(indexStatus());
        if (url.endsWith("/organizer/status")) return json(organizerStatus());
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );
    renderBoth();

    expect(await screen.findByText(/读不到当前设置/)).toBeInTheDocument();
    // 一档都不画：既不画列表，也不画那句「还没有服务商档案」——那两样都会被读成
    // 「你磁盘上什么都没有」。
    expect(screen.queryByLabelText("服务商档案")).toBeNull();
    expect(screen.queryByText(NO_PROFILES_YET)).toBeNull();
    // 右下角那个下拉整个不出现，而不是出现一个空的。
    expect(screen.queryByLabelText("这本书用哪个模型")).toBeNull();
  });
});
