import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PROFILE_RENAME_MISSING } from "../api/settings";
import { AgentPicker } from "./AgentPicker";
import { ModelPanel } from "./ModelPanel";
import { ACTIVE_PROFILE_FALLBACK_NOTE, BLANK_PROFILE_NAME, KEY_NOT_NEEDED } from "./panel";

/**
 * provider 档案：切档、新建、删除，以及「无需 key」。
 *
 * 这个文件里的每一条都渲染**两个组件到同一棵树**，理由和 `hotRefresh.test.tsx` 一
 * 样：作者报的事情发生在两个组件之间，只渲染其中一个断言它自己更新了，证明不了任何
 * 东西。切档这条路上的漏尤其藏得深——面板自己那半永远是对的（它就是发起切换的那
 * 个），错的一直是右下角那个下拉。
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
};

type Stored = {
  profiles: Profile[];
  activeProfile: string | null;
  activeProfileFallback: boolean;
  model: string | null;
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
  };
}

/**
 * 一个**有记忆**的后端，形状照 `wave-3-be-report.md` 抄。
 *
 * 固定响应桩在这里尤其不行：切档这件事的全部内容就是「下一次 GET 读回来的是另一
 * 档」。桩成固定的，切换成功与否都读回同一份，测试绿着而作者点了没反应。
 *
 * `sent` 记下每一次写请求。判据 3 要证明的是一件**没发生**的事（没替作者换模型），
 * 那只能靠「这条路上一个 agent 写请求都没有」来说。
 */
function statefulBackend(initial?: Partial<Stored>) {
  const state: Stored = {
    profiles: [profileA(), profileB()],
    activeProfile: "profile-a",
    activeProfileFallback: false,
    model: null,
    reasoningEffort: "medium",
    configPath: "/Users/an/.config/navelstar/settings.json",
    ...initial,
  };
  const sent: { method: string; url: string; body: Record<string, unknown> | null }[] = [];

  const activeOf = () => state.profiles.find((item) => item.id === state.activeProfile) ?? null;

  const view = () => {
    const active = activeOf();
    return {
      baseUrl: active?.baseUrl ?? "",
      apiKey: active?.apiKey ?? { configured: false, hint: null },
      enabledModels: active?.enabledModels ?? [],
      availableModels: active?.availableModels ?? [],
      model: state.model,
      reasoningEffort: state.reasoningEffort,
      configPath: state.configPath,
      profiles: state.profiles,
      activeProfile: state.activeProfile,
      activeProfileFallback: state.activeProfileFallback,
    };
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined ? null : JSON.parse(String(init.body));
      if (method !== "GET") sent.push({ method, url, body });

      if (url.endsWith("/settings/model")) return json(view());

      if (url.endsWith("/settings/provider/active") && method === "PUT") {
        const found = state.profiles.some((item) => item.id === body.activeProfile);
        if (!found) return json({ saved: false });
        state.activeProfile = body.activeProfile;
        state.activeProfileFallback = false;
        return json({ saved: true });
      }

      /*
        改名。**照后端 `settings.py rename_provider` 抄**：只写 `name`，那一档的
        `baseUrl` / `apiKey` / `enabledModels` / `keyless` 一个字节都不碰。

        桩子这一半也必须是真的：写成「改名顺手把整档重设一遍」的话，判据 1 那几条
        逐字段断言测的就是桩子的脾气，而不是前端发了什么。
      */
      if (url.includes("/settings/provider/profiles/") && method === "PATCH") {
        const id = decodeURIComponent(url.split("/settings/provider/profiles/")[1]);
        const target = state.profiles.find((item) => item.id === id);
        if (target === undefined) return failed(404, "profile not found");
        const name = typeof body.name === "string" ? body.name : "";
        // 后端那道兜底：空白名 400（`settings.py` 的 `if not name.strip()`）。
        if (name.trim() === "") return failed(400, "档案名称不能为空");
        target.name = name;
        return json({ saved: true });
      }

      if (url.includes("/settings/provider/profiles/") && method === "DELETE") {
        const id = decodeURIComponent(url.split("/settings/provider/profiles/")[1]);
        const at = state.profiles.findIndex((item) => item.id === id);
        if (at === -1) return json({ saved: false, reason: "找不到这个档案" });
        if (state.profiles.length === 1) return json({ saved: false, reason: "至少要留一个档案" });
        state.profiles.splice(at, 1);
        if (state.activeProfile === id) state.activeProfile = state.profiles[0].id;
        return json({ saved: true, activeProfile: state.activeProfile });
      }

      if (url.endsWith("/settings/provider") && method === "PUT") {
        const id = (body.profileId as string | null) ?? state.activeProfile;
        let target = state.profiles.find((item) => item.id === id);
        if (target === undefined) {
          target = {
            id: String(id),
            name: (body.name as string | null) ?? "新档案",
            baseUrl: "",
            apiKey: { configured: false, hint: null },
            enabledModels: [],
            availableModels: [],
            keyless: false,
          };
          state.profiles.push(target);
        }
        if (typeof body.name === "string") target.name = body.name;
        target.baseUrl = body.baseUrl;
        target.enabledModels = body.enabledModels;
        target.keyless = body.keyless === true;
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
        return json({ models: activeOf()?.availableModels ?? [] });
      }

      if (url.endsWith("/settings/agent") && method === "PUT") {
        state.model = body.model;
        state.reasoningEffort = body.reasoningEffort;
        return json({ saved: true });
      }

      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );

  return { state, sent };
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
const keyInput = () => screen.getByLabelText("API key");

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

describe("判据 1：切换档案，选择器的选项跟着变，不刷新页面", () => {
  it("切到另一档 → 下拉里换成那一档的启用池", async () => {
    /*
      **这条测的是右下角那个下拉，不是面板。** 面板那一半从来不会错——它就是发起
      切换的那个组件。作者看不见新池子的地方一直是选择器。

      证伪：把选择器从共同来源上摘下来（改成挂载时自己 fetch 一次、之后不再读），
      这一条必须红。不红就说明它测的不是同步。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", "gpt-4o-mini"]));

    fireEvent.click(profileRadio(OPENAI));

    await waitFor(() => expect(options()).toEqual(["未指定模型", "qwen2.5-32b-instruct"]));
    // 中间没有任何一次重新挂载：`renderBoth()` 只调用了一次，也没有人碰过 `key`。
  });

  it("切回去，选项也跟着切回去", async () => {
    // 单向的实现（比如在选择器里存一份并集）在上一条里照样绿：加进来的一直在。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain("gpt-4o-mini"));
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(options()).toContain("qwen2.5-32b-instruct"));

    fireEvent.click(profileRadio(OLLAMA));
    await waitFor(() => expect(options()).toEqual(["未指定模型", "gpt-4o-mini"]));
  });

  it("切档只发 id，不把任何一档的内容发出去", async () => {
    // 合同 §4。把某一档的遮蔽 hint 当成 key 再 PUT 一次，是这条路上最容易犯的错。
    const { sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toContain("gpt-4o-mini"));
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(options()).toContain("qwen2.5-32b-instruct"));

    const writes = sent.filter((one) => one.url.endsWith("/settings/provider/active"));
    expect(writes).toHaveLength(1);
    expect(writes[0].body).toEqual({ activeProfile: "profile-b" });
  });
});

describe("判据 2：key 输入框的 value 永远不被回填", () => {
  it("一开始是空的，切到一档配过 key 的之后还是空的", async () => {
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
    expect(keyInput()).toHaveValue("");

    // profile-b 磁盘上有一把 key（`configured: true, hint: "…1234"`）。
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("https://api.openai.com/v1"));

    expect(keyInput()).toHaveValue("");
  });

  it("切换档案不把任何一档的 key 显示在屏幕上", async () => {
    /*
      `hint` 是遮蔽过的，但它仍然是 key 的一部分（末四位）。回填进 `value` 之后作者
      一按保存，那四个字就会被当成真 key 存回去——「我没动」于是变成了「我要把 key
      改成 …1234」。所以这一侧连显示都不显示。
    */
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("https://api.openai.com/v1"));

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

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
    fireEvent.change(keyInput(), { target: { value: "sk-live-9999" } });

    expect(keyInput()).toHaveValue("sk-live-9999");
  });
});

describe("判据 3：切档之后这本书的模型不在新池子里，照实标出来，不自动换", () => {
  it("标「（本机未启用）」，选中的还是原来那个", async () => {
    /*
      作者这本书钉在 `gpt-4o-mini` 上。切到 OpenAI 那一档之后，这台机器在那一档下
      没启用它。**不替他挑一个能用的**——那种「顺手换一个」会让这本书在他毫不知情
      的情况下换掉模型，而他下次打开只会发现风格变了却找不到原因。

      证伪：让它自动挑一个（切档后把 `model` 换成新池子里的第一个），这一条必须红。
    */
    statefulBackend({ model: "gpt-4o-mini" });
    renderBoth();

    await waitFor(() => expect(modelSelect()).toHaveValue("gpt-4o-mini"));

    fireEvent.click(profileRadio(OPENAI));

    await waitFor(() => expect(options()).toContain("gpt-4o-mini（本机未启用）"));
    expect(modelSelect()).toHaveValue("gpt-4o-mini");
  });

  it("整条路上一次 agent 写请求都没有", async () => {
    /*
      上一条只看屏幕。一个「自动挑一个并立刻存下去、界面上再改回来」的实现能骗过它，
      而磁盘上这本书的模型已经被换掉了。这一条看的是发出去的请求。
    */
    const { sent, state } = statefulBackend({ model: "gpt-4o-mini" });
    renderBoth();

    await waitFor(() => expect(modelSelect()).toHaveValue("gpt-4o-mini"));
    fireEvent.click(profileRadio(OPENAI));
    await waitFor(() => expect(options()).toContain("gpt-4o-mini（本机未启用）"));

    expect(sent.filter((one) => one.url.endsWith("/settings/agent"))).toHaveLength(0);
    expect(state.model).toBe("gpt-4o-mini");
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

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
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

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).toBeChecked());
    expect(state.profiles.find((one) => one.id === "profile-a")?.keyless).toBe(true);
    expect(state.profiles.find((one) => one.id === "profile-b")?.keyless).toBe(false);
  });

  it("切到没勾的那一档，勾自己就没了", async () => {
    // 同一件事的另一半：勾是跟着档案走的，不是跟着面板走的。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));
    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).toBeChecked());

    fireEvent.click(profileRadio(OPENAI));

    await waitFor(() => expect(screen.getByLabelText(KEY_NOT_NEEDED)).not.toBeChecked());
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

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));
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
    const { state } = statefulBackend({ activeProfile: "profile-b" });
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("https://api.openai.com/v1"));
    fireEvent.click(screen.getByLabelText(KEY_NOT_NEEDED));

    await waitFor(() => expect(keyInput()).toBeDisabled());
    expect(state.profiles.find((one) => one.id === "profile-b")?.apiKey.configured).toBe(false);
  });
});

describe("新建一档", () => {
  it("建完就切过去，编辑的是新的那一档", async () => {
    // PUT 只写那一档，**不动 active 指针**（合同 §3）。少了后面那一次切换，作者
    // 点完之后屏幕上多出一行，而他编辑的还是原来那一档。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));

    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio("新档案")).toBeChecked());
    expect(screen.getByLabelText("Base URL")).toHaveValue("");
    // 原来那两档一个字没动。
    expect(profileRadio(OLLAMA)).not.toBeChecked();
    expect(profileRadio(OPENAI)).not.toBeChecked();
  });

  it("新的一档不继承任何一档的 key", async () => {
    const { state } = statefulBackend({ activeProfile: "profile-b" });
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("https://api.openai.com/v1"));
    fireEvent.click(screen.getByRole("button", { name: /新建档案/ }));

    await waitFor(() => expect(profileRadio("新档案")).toBeChecked());
    const fresh = state.profiles.find((one) => one.name === "新档案");
    expect(fresh?.apiKey).toEqual({ configured: false, hint: null });
    // 借来的那一档也没被动过。
    expect(state.profiles.find((one) => one.id === "profile-b")?.apiKey.configured).toBe(true);
  });
});

describe("删掉一档", () => {
  it("按名字删，剩下的那些不动", async () => {
    // **按名字认那个按钮**。一排都叫「删除」的话，测试只能按位置去点，而「第几个是
    // 哪一档」源码单方面就能改——删错一档，那一档的 key 就没了。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OLLAMA)).toBeChecked());

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OPENAI}」` }));

    await waitFor(() => expect(screen.queryByRole("radio", { name: OPENAI })).toBeNull());
    expect(profileRadio(OLLAMA)).toBeChecked();
  });

  it("删掉当前那一档，指针落到后端说的那一档，选择器跟着换", async () => {
    // 新的 active 是**后端挑的**（合同 §5）。这一侧不再自己挑一次。
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(options()).toEqual(["未指定模型", "gpt-4o-mini"]));

    fireEvent.click(screen.getByRole("button", { name: `删掉档案「${OLLAMA}」` }));

    await waitFor(() => expect(profileRadio(OPENAI)).toBeChecked());
    await waitFor(() => expect(options()).toEqual(["未指定模型", "qwen2.5-32b-instruct"]));
  });

  it("删最后一档时把后端那句话原样显示，档案还在", async () => {
    // 「至少要留一个档案」这条规则不在这一侧复制。复制一份，规则改了这边不知道，
    // 作者会看到两个不一致的说法。
    statefulBackend({ profiles: [profileA()], activeProfile: "profile-a" });
    renderBoth();

    await waitFor(() => expect(profileRadio(OLLAMA)).toBeChecked());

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

  it("改的是名字，不是「现在用哪一档」", async () => {
    /*
      给**另一档**改名，当前那一档不许动：改名顺手切档的话，作者下一次按「保存」
      写进去的是另一档的地址和 key。
    */
    const { state, sent } = statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OLLAMA)).toBeChecked());

    fireEvent.click(renameButton(OPENAI));
    fireEvent.change(nameInput(OPENAI), { target: { value: RENAMED } });
    fireEvent.click(commitRename(OPENAI));

    await waitFor(() => expect(screen.getByRole("radio", { name: RENAMED })).toBeInTheDocument());

    expect(profileRadio(OLLAMA)).toBeChecked();
    expect(screen.getByRole("radio", { name: RENAMED })).not.toBeChecked();
    expect(state.activeProfile).toBe("profile-a");
    expect(sent.some((one) => one.url.endsWith("/settings/provider/active"))).toBe(false);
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

describe("§6.2 后端说当前这一档是回退挑的时候", () => {
  it("那句话就长在那一行上", async () => {
    /*
      **按可及名认**：那句话在不在「当前这一档」那一行上，就是这条判据的全部内容。
      挂在面板顶上的一句话作者读不出是哪一档。所以这里要的是「同一个单选钮的名字里
      既有档案名、又有那句话」——挪到别处去，这一条立刻红。
    */
    statefulBackend({ activeProfile: "profile-b", activeProfileFallback: true });
    renderBoth();

    const row = await screen.findByRole("radio", {
      name: new RegExp(ACTIVE_PROFILE_FALLBACK_NOTE),
    });
    expect(row).toBeChecked();
    expect(row).toHaveAccessibleName(new RegExp(OPENAI));

    // 只说一次，不是每一行都挂一句。
    expect(screen.getAllByText(ACTIVE_PROFILE_FALLBACK_NOTE)).toHaveLength(1);
  });

  it("为 false 时一个字都不说", async () => {
    statefulBackend();
    renderBoth();

    await waitFor(() => expect(profileRadio(OLLAMA)).toBeChecked());
    expect(screen.queryByText(ACTIVE_PROFILE_FALLBACK_NOTE)).toBeNull();
  });

  it("老响应里压根没有这个字段时，当成 false，不报错也不乱说", async () => {
    /*
      §6.2 的第二条判据。后端还没升到波 2 的那台机器上，`GET /settings/model` 回
      来的东西里没有 `activeProfileFallback`、也没有 `profiles`。

      界面可以少说，不能错说：档案那一段整段不出现（没有档案可列），面板其余部分
      照常工作，屏幕上也没有任何一句读不到设置的报错。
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
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );
    renderBoth();

    await waitFor(() => expect(screen.getByLabelText("Base URL")).toHaveValue("http://127.0.0.1:11434/v1"));

    expect(screen.queryByText(ACTIVE_PROFILE_FALLBACK_NOTE)).toBeNull();
    expect(screen.queryByLabelText("服务商档案")).toBeNull();
    expect(screen.queryByText(/读不到当前设置/)).toBeNull();
    // 选择器照常工作。
    expect(options()).toEqual(["未指定模型", "gpt-4o-mini"]);
  });
});
