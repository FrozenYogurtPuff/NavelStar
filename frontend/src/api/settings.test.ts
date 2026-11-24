import { describe, expect, it, vi } from "vitest";
import {
  CONTEXT_WINDOW_SAVE_FAILED,
  deleteProviderProfile,
  fetchModelSettings,
  fetchProviderModels,
  fetchWorksRoot,
  PROFILE_ENABLE_FAILED,
  PROFILE_ENABLE_MISSING,
  PROFILE_RENAME_MISSING,
  saveOrganizerModel,
  saveWorksRoot,
  saveWriterModel,
  setContextWindow,
  setProviderProfileEnabled,
} from "./settings";

/**
 * 边界上的具名拒绝。
 *
 * 这个文件问的只有一件事：**一份形状不对的响应，会不会被凑成一份看起来正常的
 * 设置。** 会的话，作者打开面板看到的是「Base URL 在、模型列表空了、key 未配置」
 * ——每一处都像是他自己还没填，没有一处像是出了错。他会重填一遍再保存，把真正
 * 存着的那份覆盖掉。所以宁可给一句 `invalid_response`。
 *
 * 反过来那一条同样重要，见最后一个 describe：**可缺省的字段缺席不是畸形。**
 */

/**
 * 一份好的 `GET /settings/model`。
 *
 * **顶层已经没有 `baseUrl` / `apiKey` / `enabledModels` / `availableModels` 了**：
 * 那四个字段当年是从「当前那一档」投影出来的，而 active 指针连同「当前那一档」这个
 * 概念一起撤了（多档可以同时启用）。模型下拉的唯一数据源是 `models` 这张扁平表，
 * 每一档自己的地址和 key 在 `profiles[]` 里。
 */
const WELL_FORMED = {
  models: [
    {
      qualified: "profile-1:gpt-4o-mini",
      profileId: "profile-1",
      providerName: "OpenAI",
      model: "gpt-4o-mini",
      // 单 33 第一步起每一项都带（`contracts/model-settings-golden.json`）。
      contextWindow: 128000,
      contextWindowSource: "table",
    },
  ],
  model: "profile-1:gpt-4o-mini",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
};

/** 只答 `GET /settings/model`，别的一律抛——省得一条测试悄悄读到别的东西。 */
function stubModelResponse(payload: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/model")) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
}

function stubModelListResponse(payload: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ),
  );
}

const PROVIDER_BODY = {
  // 必填。后端那条「缺省就写当前那一档」的回退连同 active 指针一起没了，缺了 422。
  profileId: "profile-1",
  baseUrl: "https://api.example.com/v1",
  apiKey: null,
  enabledModels: [],
  // 必填，不是可缺省的：`apiKey: null` 只说「作者没碰那个框」，「无需 key」是另一
  // 件事，漏掉这一位就等于替作者答了「需要」（合同 §8.1）。
  keyless: false,
};

describe("畸形的模型设置响应被具名拒绝", () => {
  it("字段类型不对 —— 不许凑成一份「空设置」", async () => {
    stubModelResponse({
      models: {},
      modelStatus: 42,
      model: 123,
      reasoningEffort: {},
    });

    const result = await fetchModelSettings();

    // 从前这一份会变成 `ok: true` 加一份哪儿都不缺、哪儿都是空的设置。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("**`models` 整个缺席也是畸形**，不当空列表 —— 和 `profiles` 那一条不一样", async () => {
    /*
      `profiles` 缺席可以当 `[]`：老后端本来就没有那一段。这张表不行。认不出来就当
      空列表的话，界面会照着说一句「还没有可用的模型，先启用一个档案并勾上模型」
      ——那是一句**关于作者的配置的假话**，而他磁盘上那几档连同勾好的模型都还在。
    */
    const { models: _dropped, ...withoutModels } = WELL_FORMED;
    stubModelResponse(withoutModels);

    const result = await fetchModelSettings();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("扁平表里混进了坏条目 —— 不许悄悄把它扔掉", async () => {
    stubModelResponse({ ...WELL_FORMED, models: [...WELL_FORMED.models, { qualified: 7 }] });

    const result = await fetchModelSettings();

    // 挑能认的凑一张表出来的话：下拉里少一项，而作者在设置面板里明明勾着它。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("`profiles[].apiKey` 不是 `{configured, hint}` 的形状", async () => {
    stubModelResponse({ ...WELL_FORMED, profiles: [{ ...A_PROFILE, apiKey: { hint: "…cdef" } }] });
    expect((await fetchModelSettings()).ok).toBe(false);

    stubModelResponse({ ...WELL_FORMED, profiles: [{ ...A_PROFILE, apiKey: "已配置" }] });
    const result = await fetchModelSettings();

    // 从前这两份都会显示成「未配置」——而配置文件里那把 key 好端端存着。作者
    // 会以为它丢了，重填一次，把真的那把覆盖掉。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  /**
   * 一次只坏一个字段。
   *
   * 上面三条是评审报的原样载荷，一份里坏了好几处——**它们证明不了每一道检查都在**：
   * 拆掉其中一道，剩下的还会把它拦下来，那条测试照样绿。下面这张表一格对一道检查，
   * 拆掉哪一道，红的就是哪一格。
   */
  const ONE_BAD_FIELD: readonly (readonly [string, Record<string, unknown>])[] = [
    ["models 不是数组", { models: {} }],
    ["models 里那一条不是对象", { models: [7] }],
    ["models 里少了 qualified", { models: [{ profileId: "p", providerName: "n", model: "m" }] }],
    [
      "qualified 是空串",
      { models: [{ qualified: "", profileId: "p", providerName: "n", model: "m" }] },
    ],
    [
      "profileId 不是字符串",
      { models: [{ qualified: "p:m", profileId: 7, providerName: "n", model: "m" }] },
    ],
    [
      "providerName 不是字符串",
      { models: [{ qualified: "p:m", profileId: "p", providerName: null, model: "m" }] },
    ],
    [
      "条目里的 model 不是字符串",
      { models: [{ qualified: "p:m", profileId: "p", providerName: "n", model: 7 }] },
    ],
    ["modelStatus 缺席", { modelStatus: undefined }],
    ["modelStatus 不是对象", { modelStatus: "能用" }],
    ["modelStatus.usable 不是布尔", { modelStatus: { usable: "yes", reason: null } }],
    ["modelStatus.reason 不是字符串", { modelStatus: { usable: false, reason: 7 } }],
    // ~~`embeddingModelStatus` 缺席 / 不是布尔、`embeddingModel` 不是字符串~~：嵌入那几格第 2f 步删了（作者 10-26），后端不回了。
    ["model 不是字符串", { model: 123 }],
    ["reasoningEffort 不是字符串", { reasoningEffort: {} }],
    ["configPath 不是字符串", { configPath: 7 }],
    // 索引模型那三格（be 1a，10-26）：键必须在——缺了猜成 `null` 就是替后端说「还没指定索引模型」。
    ["organizerModel 缺席", { organizerModel: undefined }],
    ["organizerModel 不是字符串", { organizerModel: 7 }],
    ["organizerReasoningEffort 缺席", { organizerReasoningEffort: undefined }],
    ["organizerReasoningEffort 不是字符串", { organizerReasoningEffort: 3 }],
    ["organizerModelStatus 缺席", { organizerModelStatus: undefined }],
    ["organizerModelStatus.usable 不是布尔", { organizerModelStatus: { usable: "no", reason: null } }],
    // 正文模型那三格（正文模型第 1 步）同上：缺了猜成 `null` 就是替后端说「用对话模型写」，而作者选的那一个一直在磁盘上。
    ["writerModel 缺席", { writerModel: undefined }],
    ["writerModel 不是字符串", { writerModel: 7 }],
    ["writerReasoningEffort 缺席", { writerReasoningEffort: undefined }],
    ["writerReasoningEffort 不是字符串", { writerReasoningEffort: 3 }],
    ["writerModelStatus 缺席", { writerModelStatus: undefined }],
    ["writerModelStatus.reason 不是字符串", { writerModelStatus: { usable: false, reason: 7 } }],
  ];

  for (const [what, defect] of ONE_BAD_FIELD) {
    it(`一次只坏一处也要拒：${what}`, async () => {
      stubModelResponse({ ...WELL_FORMED, ...defect });

      const result = await fetchModelSettings();

      expect(result.ok).toBe(false);
      expect(result.ok === false && result.failure.kind).toBe("invalid_response");
    });
  }

  /**
   * 档案那一层的同一张表。
   *
   * 这几道检查从前查的是**顶层**那四个字段（`baseUrl` / `apiKey` / `enabledModels` /
   * `availableModels`）。字段搬进 `profiles[]` 之后，如果只把上面那张表删掉、不在这里
   * 补一张，`parseProfile` 里那七八道检查就一道守卫都没有了——而 key 的形状恰恰是最
   * 不能猜错的那一处。
   */
  const ONE_BAD_PROFILE_FIELD: readonly (readonly [string, Record<string, unknown>])[] = [
    ["name 不是字符串", { name: 42 }],
    ["baseUrl 不是字符串", { baseUrl: 42 }],
    ["apiKey 少了 configured", { apiKey: { hint: "…cdef" } }],
    ["apiKey.configured 不是布尔", { apiKey: { configured: "yes", hint: null } }],
    ["apiKey.hint 不是字符串", { apiKey: { configured: true, hint: 4 } }],
    ["enabledModels 不是数组", { enabledModels: {} }],
    ["enabledModels 里混进数字", { enabledModels: ["valid", 7] }],
    ["availableModels 不是数组", { availableModels: 42 }],
    ["availableModels 里混进数字", { availableModels: [7] }],
    ["keyless 不是布尔", { keyless: "no" }],
    ["enabled 不是布尔", { enabled: "yes" }],
    // 认不出的协议不当成 openai：当了的话作者勾个模型一保存，这一格就被发回去、把那一档改掉了。
    // ~~`gemini`~~：作者 11-24 加成了第三种，认不出的拿别的词。
    ["protocol 不是认得的那几种", { protocol: "vertex" }],
    ["protocol 不是字符串", { protocol: 7 }],
  ];

  for (const [what, defect] of ONE_BAD_PROFILE_FIELD) {
    it(`档案里一次只坏一处也要拒：${what}`, async () => {
      stubModelResponse({ ...WELL_FORMED, profiles: [{ ...A_PROFILE, ...defect }] });

      const result = await fetchModelSettings();

      expect(result.ok).toBe(false);
      expect(result.ok === false && result.failure.kind).toBe("invalid_response");
    });
  }

  it("拉回来的模型列表里混进了非字符串 —— 不是一份短一点的好列表", async () => {
    stubModelListResponse({ models: [7] });

    const result = await fetchProviderModels(PROVIDER_BODY);

    // 从前这一份是 `ok: true, models: []`：作者会以为这个服务商一个模型都没有。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toBe("服务商返回的不是模型列表");
  });

  it("服务商那句 `reason` 仍然原样往上带，不被当成畸形", async () => {
    stubModelListResponse({ models: [], error: "unauthorized", reason: "API key 不对" });

    const result = await fetchProviderModels(PROVIDER_BODY);

    expect(result).toEqual({ ok: false, reason: "API key 不对" });
  });
});

describe("**可缺省的字段缺席不是畸形** —— 这一条防的是收紧过头", () => {
  it("`configPath` 给了就照原样解析出来", async () => {
    /*
      面板这一版不再把它画到屏幕上了（任务 A1.1：作者要求删掉那段解释性文字），
      但**返回和解析这两步都还在**——删的是渲染，不是字段。少了这一条，下一个人
      把 `configPath` 从解析器里一并摘掉，仓库里不会有任何东西变红。
    */
    stubModelResponse(WELL_FORMED);

    const result = await fetchModelSettings();

    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings.configPath).toBe(WELL_FORMED.configPath);
  });

  it("`configPath` 整个键都没有，照样正常解析", async () => {
    const { configPath: _dropped, ...withoutConfigPath } = WELL_FORMED;
    stubModelResponse(withoutConfigPath);

    const result = await fetchModelSettings();

    // 后端 r5 之前 `model_view()` 根本不回这个键。把它判成畸形，作者会在一份
    // 完全正常的设置上看到「响应不是模型设置的形状」——而后端一个字都没错。
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings.configPath).toBeNull();
    expect(result.ok === true && result.settings.models).toEqual(WELL_FORMED.models);
  });

  it("`model` / `reasoningEffort` 收到 `null` 都是合法的", async () => {
    stubModelResponse({
      models: [],
      model: null,
      modelStatus: { usable: false, reason: "这本书还没有选择模型" },
      organizerModel: null,
      organizerReasoningEffort: null,
      organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
      writerModel: null,
      writerReasoningEffort: null,
      writerModelStatus: { usable: true, reason: null },
      reasoningEffort: null,
      configPath: null,
    });

    const result = await fetchModelSettings();

    // 一本还没配过任何东西的新书就长这样。它必须能打开。
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings).toEqual({
      models: [],
      model: null,
      modelStatus: { usable: false, reason: "这本书还没有选择模型" },
      organizerModel: null,
      organizerReasoningEffort: null,
      organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
      writerModel: null,
      writerReasoningEffort: null,
      writerModelStatus: { usable: true, reason: null },
      reasoningEffort: null,
      configPath: null,
      /*
        **这一份响应里根本没有 `profiles`**——一台还没升级后端的机器就会这么回，而
        全新安装上后端也会如实回一个空列表（用户级配置文件还不存在）。两种情况都不是
        畸形：没有档案这件事本身是合法的读数。
      */
      profiles: [],
    });
  });

  it("**`models` 为空 + `modelStatus.usable === false` 是合法读数**，不是畸形", async () => {
    // 一档都没启用时后端就这么回。判成畸形，作者会在一份完全正常的设置上看到
    // 「响应不是模型设置的形状」——而他只是把两档都停用了。
    stubModelResponse({ ...WELL_FORMED, models: [], modelStatus: { usable: false, reason: null } });

    const result = await fetchModelSettings();

    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings.modelStatus).toEqual({
      usable: false,
      reason: null,
    });
  });
});

const A_PROFILE = {
  id: "profile-1",
  name: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  apiKey: { configured: true, hint: "…1234" },
  enabledModels: ["gpt-4o"],
  availableModels: ["gpt-4o", "gpt-4.1"],
  keyless: false,
  enabled: true,
  protocol: "openai",
  // 单 33 第一步起每一档都带；作者没填过是空的。
  contextWindows: {},
};

describe("档案列表：畸形就拒整份，缺席不算畸形", () => {
  it("一份好的档案列表原样解析出来，`keyless` 和 `enabled` 都跟着落地", async () => {
    stubModelResponse({ ...WELL_FORMED, profiles: [A_PROFILE] });

    const result = await fetchModelSettings();

    expect(result.ok === true && result.settings.profiles).toEqual([A_PROFILE]);
  });

  it("停用的那一档照样在列表里 —— 它要能被启用回来", async () => {
    /*
      **停用不是删除。** 把 `enabled: false` 的档案在这一层过滤掉，作者停用一档之后
      那一行就从设置面板上消失了，而它连同 key 还在磁盘上——他再也没有地方把它点回来。
    */
    stubModelResponse({ ...WELL_FORMED, profiles: [{ ...A_PROFILE, enabled: false }] });

    const result = await fetchModelSettings();

    expect(result.ok === true && result.settings.profiles).toHaveLength(1);
    expect(result.ok === true && result.settings.profiles[0].enabled).toBe(false);
    // 停用不清空这一档的任何东西。
    expect(result.ok === true && result.settings.profiles[0].enabledModels).toEqual(["gpt-4o"]);
    expect(result.ok === true && result.settings.profiles[0].apiKey.configured).toBe(true);
  });

  it("**一档坏了就拒绝整份设置**，不是交出剩下那几档", async () => {
    /*
      挑能认的凑一份出来的话：坏掉的那一档在界面上消失了，而它在磁盘上还在，key
      也还在。作者看到「少了一档」，会照着重建一遍再保存——把真的那档盖掉。
    */
    stubModelResponse({
      ...WELL_FORMED,
      profiles: [A_PROFILE, { ...A_PROFILE, id: "profile-2", enabledModels: "gpt-4o" }],
    });

    const result = await fetchModelSettings();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("**没有 id 的一档也是坏的**——id 是切换/保存/删除唯一的凭据", async () => {
    // 空 id 混过去的话，作者点它一下发出的是一个不存在的 ID，后端如实回
    // `{"saved": false}`，而界面上那一档看着还在，真正在磁盘上的那档他再也点不到。
    stubModelResponse({ ...WELL_FORMED, profiles: [{ ...A_PROFILE, id: "" }] });

    const result = await fetchModelSettings();

    expect(result.ok).toBe(false);
  });

  it("`profiles` 整段缺席 → 空列表，不是畸形", async () => {
    // 波 3 之前的后端就这么回。
    stubModelResponse(WELL_FORMED);

    const result = await fetchModelSettings();

    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings.profiles).toEqual([]);
  });

  it("`keyless` 缺席 → `false`，不是畸形", async () => {
    // 保守的那一侧：猜「需要 key」不会替作者说出一句更强的话。
    const { keyless: _dropped, ...withoutKeyless } = A_PROFILE;
    stubModelResponse({ ...WELL_FORMED, profiles: [withoutKeyless] });

    const result = await fetchModelSettings();

    expect(result.ok === true && result.settings.profiles[0].keyless).toBe(false);
  });

  it("`protocol` 在就原样落地", async () => {
    stubModelResponse({
      ...WELL_FORMED,
      profiles: [
        { ...A_PROFILE, id: "p-anthropic", protocol: "anthropic" },
        { ...A_PROFILE, id: "p-openai", protocol: "openai" },
      ],
    });

    const result = await fetchModelSettings();

    expect(result.ok === true && result.settings.profiles.map((one) => one.protocol)).toEqual(["anthropic", "openai"]);
  });

  it("**`protocol` 缺席 / `null` 就拒绝整份**，不补成 `\"openai\"`", async () => {
    /*
      后端每一档都回它（旧档案读出来是 `"openai"`），生成的类型里它也是必有的。缺了就是回包坏了：补成 `"openai"` 的话
      屏幕上写「OpenAI 兼容」，作者勾个模型一保存，这一格就被发回去、把磁盘上那一档改掉。

      ~~缺席 / `null` 照缺席交上去（老后端），界面按「OpenAI 兼容」画、保存不发~~ —— 后端合进来之后拆了：前后端一起
      出包，不会有「新前端配老后端」。
    */
    const { protocol: _dropped, ...withoutProtocol } = A_PROFILE;
    for (const profile of [withoutProtocol, { ...A_PROFILE, protocol: null }]) {
      stubModelResponse({ ...WELL_FORMED, profiles: [profile] });

      const result = await fetchModelSettings();

      expect(result.ok).toBe(false);
      expect(result.ok === false && result.failure.kind).toBe("invalid_response");
    }
  });

  it("**`enabled` 缺席就拒绝**——它没有保守的那一侧", async () => {
    /*
      和 `keyless` 恰好相反，所以这两条得挨着放。

      `keyless` 猜 `false` 是「需要 key」，猜错了不会替作者说出一句更强的话。`enabled`
      两个方向都是错说：猜 `true` 是把作者停用掉的档案说成在用（那一档的模型会出现在
      下拉里，选中之后下一轮 503）；猜 `false` 是把他正在用的几档说成全停了（下拉直接
      空掉）。所以缺了就具名拒绝，而不是挑一个默认值。
    */
    const { enabled: _dropped, ...withoutEnabled } = A_PROFILE;
    stubModelResponse({ ...WELL_FORMED, profiles: [withoutEnabled] });

    const result = await fetchModelSettings();

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });
});

/** 只答那一条写路径，别的一律抛。回的 payload 和状态码由测试给。 */
function stubWrite(expectUrl: string, expectMethod: string, payload: unknown, status = 200) {
  const seen: { url: string; method: string; body: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      seen.push({ url, method, body: init?.body === undefined ? null : String(init.body) });
      if (url.endsWith(expectUrl) && method === expectMethod) {
        return new Response(JSON.stringify(payload), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return seen;
}

describe("索引模型（`PUT /settings/organizer`，10-26）", () => {
  it("发的是限定名和思考深度两格，不带 `profileId`；`null` 照发（不指定 = 不发给服务商）", async () => {
    const seen = stubWrite("/settings/organizer", "PUT", { saved: true });

    expect(await saveOrganizerModel({ model: "p1:tidy-mini", reasoningEffort: null })).toEqual({ ok: true });
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ model: "p1:tidy-mini", reasoningEffort: null });
  });

  it("清掉索引模型发 `model: null`；没回 `saved: true` 不算存上", async () => {
    const seen = stubWrite("/settings/organizer", "PUT", { saved: false });

    const result = await saveOrganizerModel({ model: null, reasoningEffort: "high" });
    expect(result.ok).toBe(false);
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ model: null, reasoningEffort: "high" });
  });
});

describe("正文模型（`PUT /settings/writer`，正文模型第 1 步）", () => {
  it("发的是限定名和思考深度两格，不带 `profileId`，同索引模型那一条路", async () => {
    const seen = stubWrite("/settings/writer", "PUT", { saved: true });

    expect(await saveWriterModel({ model: "p1:prose-pro", reasoningEffort: "high" })).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ model: "p1:prose-pro", reasoningEffort: "high" });
  });

  it("清掉（回到用对话模型写）发 `model: null`；没回 `saved: true` 不算存上", async () => {
    const seen = stubWrite("/settings/writer", "PUT", { saved: false });

    const result = await saveWriterModel({ model: null, reasoningEffort: null });
    expect(result.ok).toBe(false);
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ model: null, reasoningEffort: null });
  });
});

describe("启用 / 停用档案", () => {
  it("**只发 `{enabled}`，不发这一档的任何内容**", async () => {
    /*
      尤其不是那一档的遮蔽 hint：把它当 key 再 PUT 一次，那串 `…1234` 就成了磁盘上
      真正的 key（合同 §8.2）。

      也尤其不是 `enabledModels`。停用不是删除的温和版——顺手清一次启用池，作者只是
      「先停一会儿」的那一档，启用回来时就是一档什么都没勾的配置，而他不会知道是谁
      清的。这条断言是**整个请求体**，多带一个字段就红在这里。
    */
    const seen = stubWrite("/settings/provider/profiles/profile-7/enabled", "PUT", {
      saved: true,
    });

    expect(await setProviderProfileEnabled("profile-7", false)).toEqual({ ok: true });
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ enabled: false });
  });

  it("启用回来发的是 `true`，路径上的还是那个 id", async () => {
    const seen = stubWrite("/settings/provider/profiles/profile-7/enabled", "PUT", {
      saved: true,
    });

    expect(await setProviderProfileEnabled("profile-7", true)).toEqual({ ok: true });
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ enabled: true });
    expect(seen[0].url).toContain("/settings/provider/profiles/profile-7/enabled");
  });

  it("**404 换成前端那句人话**——`profile not found` 不是给作者看的字", async () => {
    // id 用 ASCII：这条问的是 404 那一支，转义那件事下面单有一条。
    stubWrite(
      "/settings/provider/profiles/profile-gone/enabled",
      "PUT",
      { detail: "profile not found" },
      404,
    );

    expect(await setProviderProfileEnabled("profile-gone", true)).toEqual({
      ok: false,
      reason: PROFILE_ENABLE_MISSING,
    });
  });

  it("**`saved: false` 时前端自己有一句话**——这条路的失败不带 `reason`", async () => {
    /*
      后端合同 §4 对 §5 有一处不对称：删除失败带 `reason`，这条要么是 404 的
      `profile not found`（不是人话），要么只有 `{"saved": false}`。写一个假设两边
      形状相同的错误处理，作者会看到一句 `undefined`，或者干脆什么都看不到。
    */
    stubWrite("/settings/provider/profiles/profile-1/enabled", "PUT", { saved: false });

    expect(await setProviderProfileEnabled("profile-1", false)).toEqual({
      ok: false,
      reason: PROFILE_ENABLE_FAILED,
    });
  });

  it("ID 进 URL 时转义，不是直接拼进去", async () => {
    const seen = stubWrite("/settings/provider/profiles/a%2Fb/enabled", "PUT", { saved: true });

    await setProviderProfileEnabled("a/b", true);

    expect(seen[0].url).toContain("/settings/provider/profiles/a%2Fb/enabled");
  });
});

describe("删除档案", () => {
  it("成功时**什么都不带回来**——没有 active 指针要移了", async () => {
    /*
      这条路从前会回一个 `activeProfile`，前端跟着把「当前那一档」挪过去。指针没了，
      多回来的那个字段也没了：这里只确认成功，接下来重新读一遍设置就行。
    */
    stubWrite("/settings/provider/profiles/profile-1", "DELETE", { saved: true });

    expect(await deleteProviderProfile("profile-1")).toEqual({ ok: true });
  });

  it("**服务端那句 `reason` 原样往上带**，这一侧不再编一套", async () => {
    // 「至少要留一个档案」「找不到这个档案」——四种人话已经在后端分好了。
    stubWrite("/settings/provider/profiles/profile-1", "DELETE", {
      saved: false,
      reason: "至少要留一个档案",
    });

    expect(await deleteProviderProfile("profile-1")).toEqual({
      ok: false,
      reason: "至少要留一个档案",
    });
  });

  it("ID 进 URL 时转义，不是直接拼进去", async () => {
    // 一个带 `/` 或 `#` 的 id 直接拼进路径，会打到另一条路由上去。
    const seen = stubWrite("/settings/provider/profiles/a%2Fb", "DELETE", { saved: true });

    await deleteProviderProfile("a/b");

    expect(seen[0].url).toContain("/settings/provider/profiles/a%2Fb");
  });
});

describe("作品文件夹", () => {
  /** 后端答的那一份。`worksRoot` 是**原文**，`effective` 是展开过的绝对路径。 */
  const TILDE = {
    worksRoot: "~/书",
    effective: "/Users/x/书",
    source: "settings",
    exists: true,
    defaultPackageCount: 0,
  };

  it("读回来的五个字段原样往上带", async () => {
    stubWrite("/settings/works-root", "GET", TILDE);

    expect(await fetchWorksRoot()).toEqual({ ok: true, worksRoot: TILDE });
  });

  /**
   * **判据 F9。** 这条 PUT **不经过 `saved()`**。
   *
   * 它答的是这份模型本身，响应里根本没有 `saved` 这个键。让它过一遍 `saved()`，
   * `payload.saved` 是 `undefined`，**每一次保存都会被判成失败**——而磁盘上其实已经
   * 写进去了。作者看到的是一句「没能保存」加一个其实已经改掉的设置，他会再存一遍、
   * 再看一次同样的话。把 `saveWorksRoot` 改成 `saved(await request(...))`，这一条红。
   */
  it("**保存的响应就是那份模型本身**，不是 `{saved: true}`", async () => {
    stubWrite("/settings/works-root", "PUT", TILDE);

    expect(await saveWorksRoot("~/书")).toEqual({ ok: true, worksRoot: TILDE });
  });

  /**
   * 反过来那一半：一份**只有** `saved: true` 的响应不算成功。
   *
   * 上面那条钉住「别去找 saved」，这一条钉住「找的是这五个字段」——两条一起才排掉
   * 「随便回个 200 就算存上了」。
   */
  it("只回一个 `{saved: true}` 的，当成畸形拒绝掉", async () => {
    stubWrite("/settings/works-root", "PUT", { saved: true });

    const result = await saveWorksRoot("~/书");
    expect(result.ok).toBe(false);
  });

  /**
   * `worksRoot: ""` 是**一个真的状态**（没填过，用默认），不是「这个键缺席」。
   *
   * 这个文件里别处那个 `nullable()`（`undefined` / `""` 一律归成 `null`）**不许用在
   * 这一条上**：归一之后「没填过」和「后端没回这个键」变成同一件事，而后者是畸形。
   */
  it("`worksRoot: \"\"` 原样留着，不归一成 null", async () => {
    stubWrite("/settings/works-root", "GET", {
      worksRoot: "",
      effective: "/Users/x/NavelStar",
      source: "default",
      exists: false,
      defaultPackageCount: 0,
    });

    const result = await fetchWorksRoot();
    expect(result.ok && result.worksRoot.worksRoot).toBe("");
  });

  /**
   * 每一个字段缺席或者类型不对都拒绝，**不给保守的默认值**。
   *
   * `exists` 是这里面最容易被「顺手补一个 false」的那个：猜 `true` 是把一个不存在的
   * 文件夹说成好的（作者会以为名单空是别的原因），猜 `false` 是冤枉一个好文件夹（他
   * 会去改一个本来就对的设置）。两个方向都是错说，所以两个都不猜。
   */
  it.each([
    ["worksRoot", { ...TILDE, worksRoot: undefined }],
    ["effective", { ...TILDE, effective: undefined }],
    ["source", { ...TILDE, source: undefined }],
    ["exists", { ...TILDE, exists: undefined }],
    ["exists 是字符串", { ...TILDE, exists: "true" }],
    ["defaultPackageCount", { ...TILDE, defaultPackageCount: undefined }],
    ["defaultPackageCount 是字符串", { ...TILDE, defaultPackageCount: "2" }],
    ["defaultPackageCount 是负数", { ...TILDE, defaultPackageCount: -1 }],
  ])("缺了 %s 就具名拒绝", async (_name, payload) => {
    stubWrite("/settings/works-root", "GET", payload);

    expect(await fetchWorksRoot()).toEqual({
      ok: false,
      failure: {
        kind: "invalid_response",
        detail: "/settings/works-root 的响应不是作品文件夹的形状。",
      },
    });
  });

  /**
   * **`worksRoot` 这个键每一次都发，空串也发。**
   *
   * 空串的意思是「把这一项删掉、退回默认」。写成「空的就不发这个键」，作者清空输入框
   * 再按保存会看到「已保存」，而磁盘上那条路径一个字节都没变。
   */
  it("空串照发这个键，不是省略、不是 null", async () => {
    const seen = stubWrite("/settings/works-root", "PUT", {
      worksRoot: "",
      effective: "/Users/x/NavelStar",
      source: "default",
      exists: true,
      defaultPackageCount: 0,
    });

    await saveWorksRoot("");

    expect(seen[0].body).toBe(JSON.stringify({ worksRoot: "" }));
  });

  /** 相对路径那条 400 的 `detail` 原样往上带——那是要给作者看的那一句。 */
  it("后端 400 的那句话原样带上来", async () => {
    stubWrite(
      "/settings/works-root",
      "PUT",
      { error: "invalid_works_root", detail: "作品文件夹要填一条绝对路径。" },
      400,
    );

    expect(await saveWorksRoot("书")).toEqual({
      ok: false,
      failure: { kind: "invalid_works_root", detail: "作品文件夹要填一条绝对路径。" },
    });
  });
});

describe("每个模型的上下文窗口（单 33 第一步，合同 `contracts/long-chat-1.json`）", () => {
  it("读：`models[]` 每一项的数和来历、每一档作者填过的那几个原样落地", async () => {
    stubModelResponse({
      ...WELL_FORMED,
      models: [{ ...WELL_FORMED.models[0], contextWindow: 64000, contextWindowSource: "setting" }],
      profiles: [{ ...A_PROFILE, contextWindows: { "gpt-4o": 64000 } }],
    });
    const result = await fetchModelSettings();
    if (!result.ok) throw new Error("应当读得出来");
    expect(result.settings.models[0]).toMatchObject({ contextWindow: 64000, contextWindowSource: "setting" });
    expect(result.settings.profiles[0].contextWindows).toEqual({ "gpt-4o": 64000 });
  });

  it("老回包缺这几格：数是 `null`、填过的是 `{}`——不是畸形，也不猜一个 128k", async () => {
    const bare = { qualified: "profile-1:gpt-4o-mini", profileId: "profile-1", providerName: "OpenAI", model: "gpt-4o-mini" };
    const bareProfile = Object.fromEntries(Object.entries(A_PROFILE).filter(([key]) => key !== "contextWindows"));
    stubModelResponse({ ...WELL_FORMED, models: [bare], profiles: [bareProfile] });
    const result = await fetchModelSettings();
    if (!result.ok) throw new Error("应当读得出来");
    expect(result.settings.models[0]).toMatchObject({ contextWindow: null, contextWindowSource: null });
    expect(result.settings.profiles[0].contextWindows).toEqual({});
  });

  it("在但认不出来就拒绝整份：来历不是那四种、数不是正数、填过的那张表里混了字符串", async () => {
    for (const payload of [
      { ...WELL_FORMED, models: [{ ...WELL_FORMED.models[0], contextWindowSource: "guessed" }] },
      { ...WELL_FORMED, models: [{ ...WELL_FORMED.models[0], contextWindow: "128k" }] },
      { ...WELL_FORMED, models: [{ ...WELL_FORMED.models[0], contextWindow: 0 }] },
      { ...WELL_FORMED, profiles: [{ ...A_PROFILE, contextWindows: { "gpt-4o": "64000" } }] },
    ]) {
      stubModelResponse(payload);
      expect((await fetchModelSettings()).ok, JSON.stringify(payload).slice(0, 200)).toBe(false);
    }
  });

  it("写：路径带转义的档 id，整个请求体只有 `{model, tokens}`；`null` 照发（清掉）", async () => {
    const seen = stubWrite("/settings/provider/profiles/a%2Fb/context-window", "PUT", { saved: true });
    expect(await setContextWindow("a/b", "gpt-4o", 64000)).toEqual({ ok: true });
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ model: "gpt-4o", tokens: 64000 });
    await setContextWindow("a/b", "gpt-4o", null);
    expect(JSON.parse(seen[1].body ?? "null")).toEqual({ model: "gpt-4o", tokens: null });
  });

  it("档里没这个模型（400）：后端那一句原样往上带；没这一档（404）换成前端那句人话；`saved` 不是 true 不算存上", async () => {
    stubWrite("/settings/provider/profiles/profile-1/context-window", "PUT", { detail: "这个档案里没有这个模型" }, 400);
    expect(await setContextWindow("profile-1", "nope", 64000)).toEqual({ ok: false, reason: "这个档案里没有这个模型" });
    stubWrite("/settings/provider/profiles/profile-gone/context-window", "PUT", { detail: "profile not found" }, 404);
    expect(await setContextWindow("profile-gone", "gpt-4o", 64000)).toEqual({ ok: false, reason: PROFILE_RENAME_MISSING });
    stubWrite("/settings/provider/profiles/profile-1/context-window", "PUT", { saved: false });
    expect(await setContextWindow("profile-1", "gpt-4o", 64000)).toEqual({ ok: false, reason: CONTEXT_WINDOW_SAVE_FAILED });
  });
});
