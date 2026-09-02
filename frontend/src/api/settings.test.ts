import { describe, expect, it, vi } from "vitest";
import { fetchModelSettings, fetchProviderModels } from "./settings";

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

const WELL_FORMED = {
  baseUrl: "https://api.example.com/v1",
  apiKey: { configured: true, hint: "…cdef" },
  enabledModels: ["gpt-4o-mini"],
  availableModels: ["gpt-4o-mini", "gpt-4o"],
  model: "gpt-4o-mini",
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
  baseUrl: "https://api.example.com/v1",
  apiKey: null,
  enabledModels: [],
};

describe("畸形的模型设置响应被具名拒绝", () => {
  it("字段类型不对 —— 不许凑成一份「空设置」", async () => {
    stubModelResponse({
      baseUrl: "https://api.example.com/v1",
      enabledModels: {},
      availableModels: 42,
      model: 123,
      reasoningEffort: {},
    });

    const result = await fetchModelSettings();

    // 从前这一份会变成 `ok: true` 加一份哪儿都不缺、哪儿都是空的设置。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("数组里混进了非字符串 —— 不许悄悄把它扔掉", async () => {
    stubModelResponse({ ...WELL_FORMED, enabledModels: ["valid", 7] });

    const result = await fetchModelSettings();

    // 从前这一份是 `ok: true` + `enabledModels: ["valid"]`：启用池比配置文件里
    // 少一项，而没有任何地方说过它少了。
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.failure.kind).toBe("invalid_response");
  });

  it("`apiKey` 不是 `{configured, hint}` 的形状", async () => {
    stubModelResponse({ ...WELL_FORMED, apiKey: { hint: "…cdef" } });
    expect((await fetchModelSettings()).ok).toBe(false);

    stubModelResponse({ ...WELL_FORMED, apiKey: "已配置" });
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
    ["baseUrl 不是字符串", { baseUrl: 42 }],
    ["apiKey 少了 configured", { apiKey: { hint: "…cdef" } }],
    ["apiKey.configured 不是布尔", { apiKey: { configured: "yes", hint: null } }],
    ["apiKey.hint 不是字符串", { apiKey: { configured: true, hint: 4 } }],
    ["enabledModels 不是数组", { enabledModels: {} }],
    ["enabledModels 里混进数字", { enabledModels: ["valid", 7] }],
    ["availableModels 不是数组", { availableModels: 42 }],
    ["availableModels 里混进数字", { availableModels: [7] }],
    ["model 不是字符串", { model: 123 }],
    ["reasoningEffort 不是字符串", { reasoningEffort: {} }],
    ["configPath 不是字符串", { configPath: 7 }],
  ];

  for (const [what, defect] of ONE_BAD_FIELD) {
    it(`一次只坏一处也要拒：${what}`, async () => {
      stubModelResponse({ ...WELL_FORMED, ...defect });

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
    expect(result.ok === true && result.settings.baseUrl).toBe(WELL_FORMED.baseUrl);
    expect(result.ok === true && result.settings.enabledModels).toEqual(["gpt-4o-mini"]);
  });

  it("`model` / `reasoningEffort` / `hint` 收到 `null` 都是合法的", async () => {
    stubModelResponse({
      baseUrl: "",
      apiKey: { configured: false, hint: null },
      enabledModels: [],
      availableModels: [],
      model: null,
      reasoningEffort: null,
      configPath: null,
    });

    const result = await fetchModelSettings();

    // 一本还没配过任何东西的新书就长这样。它必须能打开。
    expect(result.ok).toBe(true);
    expect(result.ok === true && result.settings).toEqual({
      baseUrl: "",
      apiKey: { configured: false, hint: null },
      enabledModels: [],
      availableModels: [],
      model: null,
      reasoningEffort: null,
      configPath: null,
    });
  });
});
