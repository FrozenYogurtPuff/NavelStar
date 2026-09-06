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

/**
 * 一档服务商配置。**身份是 `id`，不是下标、不是 `name`、也不是 `baseUrl`**：
 * 同一个 `baseUrl` 下的两个账号必须能共存，而作者随时会改名。切换、保存、删除
 * 三条路发出去的都是这个 `id`（后端合同 §2 / §8.2）。
 */
export type ProviderProfile = {
  id: string;
  /** 作者看到的档案名。改名不改变身份，也不改变 key 归谁。 */
  name: string;
  baseUrl: string;
  /** 这一档自己的 key 状态。**永远不是明文**，和顶层那一份是同一种东西。 */
  apiKey: MaskedApiKey;
  enabledModels: string[];
  availableModels: string[];
  /**
   * 落盘的「这个服务商不需要 key」。
   *
   * **不是一次渲染的临时勾选**，也**不是 `apiKey: null` 的同义词**——后者的意思是
   * 「作者没碰那个输入框，保持磁盘上那一份」。两件事混成一件，作者勾了「无需」却
   * 发一个 `apiKey: null` 出去，磁盘上那把旧 key 会原封不动地留着继续被发出去
   * （后端合同 §8.1）。
   */
  keyless: boolean;
};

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
  /**
   * 所有服务商档案，每一档的 key 都已遮蔽。
   *
   * 顶层那几个字段（`baseUrl` / `apiKey` / `enabledModels` / `availableModels`）是
   * **当前这一档的投影**，后端为了不让已有的 `AgentPicker` 一起改而留着的。两份说的
   * 是同一件事，别拿一份去覆盖另一份。
   */
  profiles: ProviderProfile[];
  /** 当前档案的**稳定 ID**，不是下标。一档都没有时是 `null`。 */
  activeProfile: string | null;
  /**
   * 磁盘上钉的那一档已经不在了，后端替作者退到了 `profiles[0]`。
   *
   * 界面照着渲染而不说出来，作者看到的是「当前档案 = 第一档」，和他记得的对不上，
   * 他会以为是自己记错了。**界面可以少说，不能错说。**
   *
   * 老后端不回这个键 → 当成 `false`，不报错也不乱说。
   */
  activeProfileFallback: boolean;
};

export type SettingsLoad =
  | { ok: true; settings: ModelSettings }
  | { ok: false; failure: WriteFailure };

export type SettingsSave = { ok: true } | { ok: false; failure: WriteFailure };

/** `PUT /settings/provider` 与 `POST /settings/provider/models` 共用的请求体。 */
export type ProviderBody = {
  /**
   * 写哪一档。有值且那个 ID 还不存在 = **新建**那一档；缺省/`null` = 写当前那一档，
   * 不新建（后端合同 §3）。**不许拿数组下标当它用**：删掉一档之后下标全部左移，
   * 作者以为在改 B，实际改的是 C，而 C 的 key 就这么被覆盖掉了。
   */
  profileId?: string | null;
  /** 有值时更新档案名；新建时没给就用后端的默认名。 */
  name?: string | null;
  baseUrl: string;
  /** 三态。`null` = 不动已存的那一份。 */
  apiKey: string | null;
  enabledModels: string[];
  /**
   * **必填，不是可选。**「无需 key」和 `apiKey: null` 是两件事，而它们在界面上长得
   * 一模一样（作者都没碰那个输入框）。写成可选，两条调用路里迟早有一条忘了带它，
   * 于是一档「无需 key」的档案会在下一次保存时悄悄变回「需要 key」——而屏幕上
   * 那个勾还在。
   */
  keyless: boolean;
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

/**
 * **每一个成员都得是字符串。** 挑出字符串、扔掉别的，是这一层最容易顺手写出来、
 * 也最危险的一行：`["gpt-4o", 7]` 会变成 `["gpt-4o"]`，界面照常渲染，作者看到的
 * 启用池比配置文件里少一项——而没有任何地方说过它少了。少一项模型和一个报错，
 * 前者才是那个查不出来的。
 */
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * 「可以是字符串、也可以没有」的字段。
 *
 * **`null` 和缺席都是合法的**，这一条不能收紧：`model` / `reasoningEffort` / `hint`
 * 本来就有「没设」这个状态，后端如实回 `null`；`configPath` 是**按设计可缺省**的
 * （`settings.py:72 model_view()` 现在还不回这个键）。把它们判成畸形，作者会在一本
 * 全新的书上看到「响应不是模型设置的形状」——而后端一个字都没错。
 */
function isNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

/** 校验通过之后的归一：缺席、`null`、空串都是「没有」。 */
function nullable(value: string | null | undefined): string | null {
  return value === undefined || value === "" ? null : value;
}

/** `{configured: boolean, hint: string | null}`，两个键都要对得上。 */
function isMaskedKey(value: unknown): value is { configured: boolean; hint?: string | null } {
  const held = record(value);
  return held !== null && typeof held.configured === "boolean" && isNullableString(held.hint);
}

/**
 * 「可以是布尔、也可以没有」的字段。
 *
 * 只用在 `keyless` 和 `activeProfileFallback` 这两个**后端加上去的**布尔上：老一点
 * 的后端不回它们，那时的答案是 `false`，不是「响应畸形」。两者的 `false` 都恰好是
 * 保守的那一侧——「需要 key」和「没有发生过回退」，猜错了也不会替作者说出一句更强
 * 的话。
 */
function isNullableBoolean(value: unknown): value is boolean | null | undefined {
  return value === undefined || value === null || typeof value === "boolean";
}

/**
 * 一档服务商配置。**畸形就整份拒绝**，不挑能认的字段凑一档出来。
 *
 * 凑出来的那一档是这样的：`id` 认不出来就当空串，作者点它一下，切换请求发的是一个
 * 不存在的 ID，后端如实回 `{"saved": false}`，界面上那一档看着还在。而真正在磁盘上
 * 的那一档，作者再也点不到。
 */
function parseProfile(value: unknown): ProviderProfile | null {
  const held = record(value);
  if (held === null) return null;
  // 空 ID 和没有 ID 一样不能用：它是切换 / 保存 / 删除三条路唯一的凭据。
  if (typeof held.id !== "string" || held.id === "") return null;
  if (typeof held.name !== "string") return null;
  if (typeof held.baseUrl !== "string") return null;
  if (!isMaskedKey(held.apiKey)) return null;
  if (!isStringArray(held.enabledModels)) return null;
  if (!isStringArray(held.availableModels)) return null;
  if (!isNullableBoolean(held.keyless)) return null;
  return {
    id: held.id,
    name: held.name,
    baseUrl: held.baseUrl,
    apiKey: { configured: held.apiKey.configured, hint: nullable(held.apiKey.hint) },
    enabledModels: held.enabledModels,
    availableModels: held.availableModels,
    keyless: held.keyless === true,
  };
}

/**
 * 档案列表。**缺席是合法的**（老后端没有这一段）；**在但畸形就拒绝整份设置**。
 *
 * 这两条不能合成一条「认不出来就当空列表」：空列表在界面上是「你一档都没有」，
 * 而作者磁盘上那几档连同 key 都还在。他会照着重建一遍，然后保存——把真的那份盖掉。
 */
function parseProfiles(value: unknown): ProviderProfile[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const profiles: ProviderProfile[] = [];
  for (const item of value) {
    const profile = parseProfile(item);
    if (profile === null) return null;
    profiles.push(profile);
  }
  return profiles;
}

/**
 * 形状不对就**具名拒绝**，不是尽力凑一份出来。
 *
 * 这里曾经是「一次浅校验」：`baseUrl` 是字符串就放行，剩下的字段各自尽力——
 * `enabledModels` 不是数组就当空数组，`model` 不是字符串就当 `null`，`apiKey` 不是
 * 对象就当「未配置」。结果是一份畸形响应会变成一份**看起来完全正常的空设置**：
 * 作者打开面板，Base URL 在、模型列表空了、key 显示「未配置」——每一处都像是他自己
 * 还没填，没有一处像是出了错。他会重新填一遍，然后保存，把真正存着的那份覆盖掉。
 *
 * 所以宁可在这里返回 `null`（上面会变成一句 `invalid_response`），也不要交出一份
 * 编出来的设置。**唯一不收紧的是可缺省/可为 `null` 的那几个字段**——见
 * `isNullableString`。
 */
function parseModelSettings(payload: unknown): ModelSettings | null {
  const held = record(payload);
  if (held === null) return null;
  if (typeof held.baseUrl !== "string") return null;
  if (!isMaskedKey(held.apiKey)) return null;
  if (!isStringArray(held.enabledModels)) return null;
  if (!isStringArray(held.availableModels)) return null;
  if (!isNullableString(held.model)) return null;
  if (!isNullableString(held.reasoningEffort)) return null;
  if (!isNullableString(held.configPath)) return null;
  if (!isNullableString(held.activeProfile)) return null;
  if (!isNullableBoolean(held.activeProfileFallback)) return null;
  const profiles = parseProfiles(held.profiles);
  if (profiles === null) return null;
  return {
    baseUrl: held.baseUrl,
    apiKey: { configured: held.apiKey.configured, hint: nullable(held.apiKey.hint) },
    enabledModels: held.enabledModels,
    availableModels: held.availableModels,
    model: nullable(held.model),
    reasoningEffort: nullable(held.reasoningEffort),
    // 后端还没有这个键时是 `undefined` → `null`，面板据此退到不写路径那句话。
    configPath: nullable(held.configPath),
    profiles,
    activeProfile: nullable(held.activeProfile),
    activeProfileFallback: held.activeProfileFallback === true,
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
 * 切换 / 删除失败时给作者看的那一句。
 *
 * **两条路的失败形状不一样，这是后端合同里的一处不对称**（§4 对 §5）：删除失败带
 * `reason`（「至少要留一个档案」「找不到这个档案」），切换失败**只有** `{saved: false}`。
 * 所以切换这一边前端必须自己有一句话——写一个假设两边形状相同的错误处理，作者会
 * 在切换失败时看到一句 `undefined`，或者干脆什么都看不到。
 *
 * 删除那一边仍然优先用服务端那句：四种人话已经在后端分好了，这一侧不再编一套。
 */
export const PROFILE_SWITCH_FAILED = "没能切换到这个档案——它可能刚被删掉了。";
export const PROFILE_DELETE_FAILED = "没能删掉这个档案。";

/**
 * 改名失败时那两句。**和上面两条一样，是「后端在这一条路上给不给人话」决定的**：
 *
 * - 空白名后端回 400 `detail: "档案名称不能为空"`——那是一句人话，原样转给作者。
 * - id 不存在后端回 404 `detail: "profile not found"`——那不是给人看的字，换成
 *   这一侧的说法。
 */
export const PROFILE_RENAME_FAILED = "没能给这个档案改名。";
export const PROFILE_RENAME_MISSING = "这个档案已经不在了——它可能刚在别处被删掉。";

/** 切换只写 active 指针，不动任何一档的内容。 */
export type ProfileSwitch = { ok: true } | { ok: false; reason: string };

export async function switchProviderProfile(profileId: string): Promise<ProfileSwitch> {
  const answered = await request("/settings/provider/active", "PUT", {
    activeProfile: profileId,
  });
  if (!answered.ok) return { ok: false, reason: answered.failure.detail };
  return record(answered.payload)?.saved === true
    ? { ok: true }
    : { ok: false, reason: PROFILE_SWITCH_FAILED };
}

/**
 * 删掉一档。成功时**带回新的当前档案 ID**——删的是当前那一档时，指针会移到剩下的
 * 第一个（后端合同 §5）。这一步不是前端挑的，别自己再挑一次。
 */
export type ProfileDelete =
  | { ok: true; activeProfile: string | null }
  | { ok: false; reason: string };

export async function deleteProviderProfile(profileId: string): Promise<ProfileDelete> {
  const answered = await request(
    `/settings/provider/profiles/${encodeURIComponent(profileId)}`,
    "DELETE",
  );
  if (!answered.ok) return { ok: false, reason: answered.failure.detail };
  const held = record(answered.payload);
  if (held?.saved !== true) {
    return { ok: false, reason: stringOrNull(held?.reason) ?? PROFILE_DELETE_FAILED };
  }
  return { ok: true, activeProfile: stringOrNull(held.activeProfile) };
}

/** 改名只写 `name`，和切换一样不动那一档的任何内容。 */
export type ProfileRename = { ok: true } | { ok: false; reason: string };

/**
 * 给一档改名。**走 `PATCH`，不走 `PUT /settings/provider`。**
 *
 * 那条 PUT 是**一次整写**：`baseUrl` / `apiKey` / `enabledModels` / `keyless` 全在
 * 请求体里，只改个名字也得把其余四样原封不动地发一遍。发漏一样就是把作者的配置改
 * 坏——最险的是 key：后端只有在 `apiKey is None` **且** baseUrl 没变时才留下磁盘上
 * 那一把（`settings.py` 的 `same_base` 那一段），所以「顺手发个空串」或者「顺手发
 * 一个从别处读来的 baseUrl」，作者的密钥就没了，而屏幕上只会显示改名成功。
 *
 * 后端这条路只碰 `name`（`settings.py rename_provider`），前端这一侧因此也只发
 * `name`。**改名不是保存的一种**，别把两条路合并回去。
 */
export async function renameProviderProfile(
  profileId: string,
  name: string,
): Promise<ProfileRename> {
  const path = `/settings/provider/profiles/${encodeURIComponent(profileId)}`;
  const answered = await request(path, "PATCH", { name });
  if (!answered.ok) {
    const missing = answered.failure.kind === "http_404";
    return { ok: false, reason: missing ? PROFILE_RENAME_MISSING : answered.failure.detail };
  }
  return record(answered.payload)?.saved === true
    ? { ok: true }
    : { ok: false, reason: PROFILE_RENAME_FAILED };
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
/** 拉回来的东西根本不是一份模型列表时，作者看到的那一句。 */
const MALFORMED_MODEL_LIST = "服务商返回的不是模型列表";

export async function fetchProviderModels(body: ProviderBody): Promise<ProviderModels> {
  const answered = await request("/settings/provider/models", "POST", body);
  if (!answered.ok) return { ok: false, reason: answered.failure.detail };
  const held = record(answered.payload);
  if (held === null) return { ok: false, reason: MALFORMED_MODEL_LIST };
  const reason = stringOrNull(held.reason);
  if (reason !== null) return { ok: false, reason };
  // `["gpt-4o", 7]` 也走这一条。挑出字符串继续，等于把一份坏掉的列表画成一份
  // 短一点的好列表——作者会以为服务商就只有这几个模型。
  if (!isStringArray(held.models)) return { ok: false, reason: MALFORMED_MODEL_LIST };
  return { ok: true, models: held.models };
}
