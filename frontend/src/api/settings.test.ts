import { describe, expect, it, vi } from "vitest";
import {
  deleteProviderProfile,
  fetchModelSettings,
  fetchProviderModels,
  PROFILE_SWITCH_FAILED,
  switchProviderProfile,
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
  // 必填，不是可缺省的：`apiKey: null` 只说「作者没碰那个框」，「无需 key」是另一
  // 件事，漏掉这一位就等于替作者答了「需要」（合同 §8.1）。
  keyless: false,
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
      /*
        **这一份响应里根本没有档案那三个字段**——它是波 3 之前的形状，一台还没升级
        后端的机器就会这么回。三条各自都得有个说法，而且都不许是「报错」：

        - `profiles: []`：没有档案这件事本身是合法的读数，不是畸形。
        - `activeProfile: null`：不知道钉在哪一档，就说不知道，别编一个 id。
        - `activeProfileFallback: false`：**字段缺席一律当假。** 当真的话，一台老
          后端上每一次读设置都会挂出那句「原来钉着的那一档已经不在了」——界面可以
          少说，不能错说。
      */
      profiles: [],
      activeProfile: null,
      activeProfileFallback: false,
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
};

describe("档案列表：畸形就拒整份，缺席不算畸形", () => {
  it("一份好的档案列表原样解析出来，`keyless` 跟着落地", async () => {
    stubModelResponse({ ...WELL_FORMED, profiles: [A_PROFILE], activeProfile: "profile-1" });

    const result = await fetchModelSettings();

    expect(result.ok === true && result.settings.profiles).toEqual([A_PROFILE]);
    expect(result.ok === true && result.settings.activeProfile).toBe("profile-1");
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

  it("`activeProfileFallback` 只有**恰好是 `true`** 才当真", async () => {
    /*
      这一位一旦为真，界面上就会多一句「原来钉着的那一档已经不在了」。把
      `"false"`、`1`、`{}` 这类东西当成真，作者会在什么都没发生的时候读到那句话——
      界面可以少说，不能错说。而 `"false"` 这种非布尔本身就是畸形，整份拒绝。
    */
    stubModelResponse({ ...WELL_FORMED, activeProfileFallback: true });
    expect((await fetchModelSettings()).ok === true).toBe(true);
    const yes = await fetchModelSettings();
    expect(yes.ok === true && yes.settings.activeProfileFallback).toBe(true);

    stubModelResponse({ ...WELL_FORMED, activeProfileFallback: "false" });
    expect((await fetchModelSettings()).ok).toBe(false);
  });
});

/** 只答那一条写路径，别的一律抛。回的 payload 由测试给。 */
function stubWrite(expectUrl: string, expectMethod: string, payload: unknown) {
  const seen: { url: string; method: string; body: string | null }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      seen.push({ url, method, body: init?.body === undefined ? null : String(init.body) });
      if (url.endsWith(expectUrl) && method === expectMethod) {
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return seen;
}

describe("切换档案", () => {
  it("发的是 ID，不是下标、不是那一档的任何内容", async () => {
    // 尤其不是那一档的遮蔽 hint：把它当 key 再 PUT 一次，那串 `…1234` 就成了
    // 磁盘上真正的 key（合同 §8.2）。
    const seen = stubWrite("/settings/provider/active", "PUT", { saved: true });

    expect(await switchProviderProfile("profile-7")).toEqual({ ok: true });
    expect(JSON.parse(seen[0].body ?? "null")).toEqual({ activeProfile: "profile-7" });
  });

  it("**`saved: false` 时前端自己有一句话**——这条路的失败不带 `reason`", async () => {
    /*
      后端合同 §4 对 §5 有一处不对称：删除失败带 `reason`，切换失败只有
      `{"saved": false}`。写一个假设两边形状相同的错误处理，作者在切换失败时会看到
      一句 `undefined`，或者干脆什么都看不到。
    */
    stubWrite("/settings/provider/active", "PUT", { saved: false });

    expect(await switchProviderProfile("profile-没了")).toEqual({
      ok: false,
      reason: PROFILE_SWITCH_FAILED,
    });
  });
});

describe("删除档案", () => {
  it("成功时带回新的当前档案 ID——删的是当前那档时指针会移动", async () => {
    // 这一步不是前端挑的（合同 §5）。自己再挑一次，两边就会分家。
    stubWrite("/settings/provider/profiles/profile-1", "DELETE", {
      saved: true,
      activeProfile: "profile-2",
    });

    expect(await deleteProviderProfile("profile-1")).toEqual({
      ok: true,
      activeProfile: "profile-2",
    });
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
