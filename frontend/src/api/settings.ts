import { request, type WriteFailure } from "./writes";

/**
 * 四条 `/settings/*` 的读写。
 *
 * 三件这一层负责钉死、上面任何一个界面都不该再决定一次的事：
 *
 * 1. **不返回 `revision`，也不重新拉 `/work`。** 设置不是作品内容（design 8.3）：
 *    保存之后作品一个字都没变，去拉一次 `/work` 等于告诉整个应用「作品变了」，
 *    而作者什么都没写。所以这里走 `request` 而不是 `writes.ts` 的 `send`
 *    ——后者会因为响应体里没有 `revision` 把每一次保存都判成失败。
 * 2. **`apiKey` 是三态，不是「一个可选字符串」**（design 8.3 / 后端
 *    `settings.py:104`）：`null` = 保持不变，`""` = 显式清除，非空 = 覆盖。
 *    「作者没碰那个输入框」必须发 `null`，见 `settings/provider.ts`。
 * 3. **明文只活在一次 PUT 的请求体里。** 这个文件不缓存 key、不回读 key、不把
 *    key 放进任何返回值。服务端回来的只有 `{configured, hint}`，`hint` 是末四位
 *    的遮蔽串——它可以显示，但**不是** key，也永远不许被当成 key 发回去。
 */

/** 服务端对 key 的全部回显。**没有第二条能拿到明文的路。** */
export type MaskedApiKey = {
  configured: boolean;
  /** 末四位，形如 `…f4a2`；短到没有末四位时是 `null`。 */
  hint: string | null;
};

/** 界面只出这三档；「不指定」是 `null`，不是字符串 `"none"`（design 8.5）。 */
export type ReasoningEffort = "low" | "medium" | "high";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high"];

export type ModelSettings = {
  baseUrl: string;
  apiKey: MaskedApiKey;
  /** 本机启用池：设置里勾选启用的那些。右下选择器列的就是它（design 8.7 / Q2）。 */
  enabledModels: string[];
  /** 上一次从服务商拉回来的全部模型。**不是**选择器的数据源。 */
  availableModels: string[];
  /** 这本书选中的模型；跟书走。 */
  model: string | null;
  /** 这本书的 effort；跟书走。落库的可能是界面不出的档位，见 `effortChoice()`。 */
  reasoningEffort: string | null;
  /**
   * 用户级配置文件的绝对路径，用来在面板上如实写明 key 存在哪儿（design 8.2）。
   *
   * **后端现在还不回这个字段**（`settings.py:72 model_view()` 的六个键里没有它，
   * 生成的 `schema.ts` 也没有），所以这里读到的是 `null`，面板那句话就只说
   * 「用户级配置文件」。字段一落地就自动显示——路径**一个字都不在前端拼**：
   * 后端按 `NAVELSTAR_CONFIG_HOME` → `XDG_CONFIG_HOME` → `~/.config` 三级解析，
   * 前端读不到进程 env，照着猜出来的那一条迟早和真的那一条分家。
   */
  configPath: string | null;
};

export type SettingsLoad =
  | { ok: true; settings: ModelSettings }
  | { ok: false; failure: WriteFailure };

export type SettingsSave = { ok: true } | { ok: false; failure: WriteFailure };

/** `PUT /settings/provider` 与 `POST /settings/provider/models` 共用的请求体。 */
export type ProviderBody = {
  baseUrl: string;
  /** 三态。`null` = 不动已存的那一份。 */
  apiKey: string | null;
  enabledModels: string[];
};

export type ProviderModels =
  | { ok: true; models: string[] }
  /** 服务端给的四句人话之一，**原样往上带**，这一侧不再编一套（design 8.6）。 */
  | { ok: false; reason: string };

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function maskedKey(value: unknown): MaskedApiKey {
  const held = record(value);
  return {
    configured: held?.configured === true,
    hint: stringOrNull(held?.hint),
  };
}

/**
 * 一次浅校验，不是验证器——和 `client.ts:looksLikeWork` 同一个取舍：形状由后端的
 * 契约测试负责，这里只让不一致在边界上具名浮出来，而不是三个渲染之后崩在别处。
 */
function parseModelSettings(payload: unknown): ModelSettings | null {
  const held = record(payload);
  if (held === null || typeof held.baseUrl !== "string") return null;
  return {
    baseUrl: held.baseUrl,
    apiKey: maskedKey(held.apiKey),
    enabledModels: stringList(held.enabledModels),
    availableModels: stringList(held.availableModels),
    model: stringOrNull(held.model),
    reasoningEffort: stringOrNull(held.reasoningEffort),
    // 后端还没有这个键时是 `undefined` → `null`，面板据此退到不写路径那句话。
    configPath: stringOrNull(held.configPath),
  };
}

export async function fetchModelSettings(): Promise<SettingsLoad> {
  // `?package=` 不传：后端有默认选中包，多传一个参数就是多一处能和它分家的地方。
  const answered = await request("/settings/model", "GET");
  if (!answered.ok) return answered;
  const settings = parseModelSettings(answered.payload);
  return settings === null
    ? { ok: false, failure: { kind: "invalid_response", detail: "GET /settings/model 的响应不是模型设置的形状。" } }
    : { ok: true, settings };
}

function saved(answered: Awaited<ReturnType<typeof request>>): SettingsSave {
  if (!answered.ok) return answered;
  // `{saved: true}` 是这条路唯一的成功形状。别的都不算成功：把一个没写进去的
  // 保存画成「已保存」，作者会带着一份没生效的配置继续用。
  return record(answered.payload)?.saved === true
    ? { ok: true }
    : { ok: false, failure: { kind: "invalid_response", detail: "保存响应里没有 saved。" } };
}

export async function saveProvider(body: ProviderBody): Promise<SettingsSave> {
  return saved(await request("/settings/provider", "PUT", body));
}

/**
 * 这本书的模型与 effort。
 *
 * **两个字段必须一起发。** 后端 `settings.py:142 write_agent()` 是整段重写
 * `{"agent": {...}}`，不是打补丁——只发 effort 会把作者选的模型一起清成 `null`。
 */
export async function saveAgent(body: {
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
}): Promise<SettingsSave> {
  return saved(await request("/settings/agent", "PUT", body));
}

/**
 * 向服务商拉模型列表。**会真的走网络、会慢、会失败**，所以它自己一条路，
 * 和「保存配置」的成功语义分开（design 8.6）。
 *
 * 失败时后端答的是 `200 + {models: [], error, reason}`，不是非 2xx —— 拉不到不是
 * 这次调用失败，是服务商那边的事，而 `reason` 是要给作者看的那句话。
 */
export async function fetchProviderModels(body: ProviderBody): Promise<ProviderModels> {
  const answered = await request("/settings/provider/models", "POST", body);
  if (!answered.ok) return { ok: false, reason: answered.failure.detail };
  const held = record(answered.payload);
  const reason = stringOrNull(held?.reason);
  if (reason !== null) return { ok: false, reason };
  if (held !== null && Array.isArray(held.models)) return { ok: true, models: stringList(held.models) };
  return { ok: false, reason: "服务商返回的不是模型列表" };
}
