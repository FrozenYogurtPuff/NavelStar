import { isProviderProtocol, type ProviderProtocol } from "./providerProtocol";
import { request, type WriteFailure } from "./writes";

/**
 * `/settings/*` 那几条的读写。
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

/**
 * 思考深度的五档，从浅到深（作者 10-05：「low, mid, high, xhigh, max」）。存的、发出去的都是这五个值；`medium` 在屏幕上写作
 * `mid`（`panel.ts` 的 `EFFORT_LABELS`）——服务商认的是 `medium`。
 *
 * ~~界面只出三档；「不指定」是 `null`（design 8.5）~~ —— 五档滑动条之后没有「不指定」也没有 `none`：存着的旧值照合同读
 * （`panel.ts` 的 `effortChoice`）。合同 `contracts/model-settings.json` 的 `reasoningEffort.levels`，后端 `settings.py` 读同一份。
 */
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";

export const REASONING_EFFORTS: readonly ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * 一档服务商配置。**身份是 `id`，不是下标、不是 `name`、也不是 `baseUrl`**：
 * 同一个 `baseUrl` 下的两个账号必须能共存，而作者随时会改名。启用、保存、删除
 * 三条路发出去的都是这个 `id`（后端合同 §2 / §8.2）。
 */
export type ProviderProfile = {
  id: string;
  /** 作者看到的档案名。改名不改变身份，也不改变 key 归谁。 */
  name: string;
  baseUrl: string;
  /** 这一档自己的 key 状态。**永远不是明文**。 */
  apiKey: MaskedApiKey;
  enabledModels: string[];
  availableModels: string[];
  /**
   * 这一档现在算不算数。**档案不再独占**：多档可以同时启用，`models[]` 是所有启用
   * 档案的模型的并集。
   *
   * **停用不等于删除，也不清空这一档的任何东西**：`baseUrl`、key、勾选的模型原样
   * 留着，启用回来还是那一份。这一位只回答「现在算不算数」。
   */
  enabled: boolean;
  /**
   * 落盘的「这个服务商不需要 key」。
   *
   * **不是一次渲染的临时勾选**，也**不是 `apiKey: null` 的同义词**——后者的意思是
   * 「作者没碰那个输入框，保持磁盘上那一份」。两件事混成一件，作者勾了「无需」却
   * 发一个 `apiKey: null` 出去，磁盘上那把旧 key 会原封不动地留着继续被发出去
   * （后端合同 §8.1）。
   */
  keyless: boolean;
  /**
   * 这一档说的是哪种协议（`providerProtocol.ts`）。**必有**：后端每一档都回，旧档案读出来是 `"openai"`（生成的
   * `ProviderProfileView.protocol` 也是必有的）。
   *
   * ~~可缺席：缺席 ＝ 老后端没说，界面按「OpenAI 兼容」画、保存时整格不发~~ —— 后端那一半合进来之后拆掉了：前后端
   * 一起出包，不会有「新前端配老后端」，为一个不存在的组合留一条分支，只会让「后端说了 openai」和「没说」多一种
   * 走法要守。现在缺了就是回包坏了，同 `enabled` 那一条，拒绝整份。
   */
  protocol: ProviderProtocol;
  /**
   * 作者给这一档哪几个模型自定义过上下文窗口（模型名 → token；单 33 第一步）。没设过是 `{}`，老回包缺这一格也是 `{}`。
   * 这一档停用着的时候 `models[]` 里没有它的模型，那几行的数只能从这里读到自定义过的那几个。
   */
  contextWindows: Readonly<Record<string, number>>;
};

/**
 * 一个可以选的模型。**显示用名字、传输用 id**，这条是硬的。
 *
 * 作者要过档案重命名：`providerName` 随时会变，拿它拼出来的字符串一改名就全失效，
 * 而失效的是**每一本书里选的模型**。所以发出去的永远是 `qualified`。
 *
 * **不许在前端切这个字符串。** 模型名自己就带冒号（作者本机的 `qwen3-embedding:0.6b`），
 * `split(":")` 取出来的「模型名」是 `qwen3-embedding`，屏幕上从此少半截。要档案名就
 * 读 `providerName`，要模型名就读 `model`——两个字段后端都分好了给到这里。
 */
export type QualifiedModel = {
  /** `<档案id>:<模型名>`。存进书里、发给后端的都是它。 */
  qualified: string;
  profileId: string;
  /** 档案名，作者看得见的那个。**是显示用的，不是身份。** */
  providerName: string;
  /** 模型名本身，可能含 `:`。 */
  model: string;
  /**
   * 这个模型现在的上下文窗口（token；EXP-BATCH13 单 33 第一步，合同 `contracts/long-chat-1.json`）。后端缺了这一格（老回包）是 `null`：
   * 界面那一行就不写数，不猜一个 128k 出来。
   */
  contextWindow: number | null;
  /** 上面那个数是哪来的（`ContextWindowSource`）。和 `contextWindow` 一起缺。 */
  contextWindowSource: ContextWindowSource | null;
};

/**
 * 上下文窗口那个数的来源（合同 `contracts/long-chat-1.json` 的 `contextWindow.read.sources`）：作者在设置里自定义的 / 内置的表里有这个模型 /
 * 未识别、按 128k / 请求因超长失败记下来自动调低的。界面上的说法在 `settings/ContextWindowSection.tsx`（`CONTEXT_WINDOW_SOURCE_LABELS`）。
 */
export type ContextWindowSource = "setting" | "table" | "default" | "learned";
const CONTEXT_WINDOW_SOURCES: readonly ContextWindowSource[] = ["setting", "table", "default", "learned"];

/** 上下文窗口能设的范围（token），同后端 `ContextWindowBody`（1000–10000000）。出了范围后端回 422，这一侧先挡下、说一句。 */
export const CONTEXT_WINDOW_MIN = 1_000;
export const CONTEXT_WINDOW_MAX = 10_000_000;

/**
 * 「这个模型现在能不能用」，以及**后端那一句话**。
 *
 * 用不了有四种原因，而只有后端分得清是哪一种：档案停用了 / 档案删掉了 / 模型在那一档
 * 里没勾 / 裸名歧义（两个启用档案都有这个名字）。四句话不一样，而且都点名是哪一档。
 * **`reason` 原样显示，一个字不许改写，也不许在前端另写一句「模型不可用」**——两套说法
 * 一旦并存，哪一套对没有任何测试问得出来（和 `hits` 的顺序是后端的同一条规矩）。
 */
export type ModelStatus = {
  usable: boolean;
  /** 用不了的那一句中文；能用时是 `null`。 */
  reason: string | null;
};

export type ModelSettings = {
  /**
   * 所有**已启用**档案的模型，摊平成一张表。**这是模型下拉唯一的数据源。**
   *
   * 顺序是后端定的（档案顺序 × 那一档的启用池顺序），**前端不许重排**：排一次就有了
   * 第二个顺序，而作者记的是他在设置里看见的那个。
   */
  models: QualifiedModel[];
  /** 这本书选中的模型，**限定名**；跟书走。用不了的时候后端也照实回原值，不回 `null`。 */
  model: string | null;
  /** 这本书选的那个模型现在能不能用，以及为什么不能。 */
  modelStatus: ModelStatus;
  // ~~`embeddingModel` / `embeddingModelStatus`（这本书用哪个嵌入模型、能不能用）~~：作者 10-26 定删掉嵌入模型（第 2f 步），后端不回了。
  /** 这本书的 effort；跟书走。落库的可能是界面不出的档位，见 `effortChoice()`。 */
  reasoningEffort: string | null;
  /**
   * 索引模型（作者 10-26：「添加一个整理模型，在设置里需要指定」「整理模型改名叫索引模型」），**限定名**，同 `model`；`null` = 没指定，
   * 索引不会开始（后端不拿对话模型顶）。**跟人走，不跟书走**：存在全局设置的 `organizer` 那一格，这台电脑上所有书共用一个。
   */
  organizerModel: string | null;
  /** 索引模型的思考深度。`null` = 不指定：发的时候那一格不带，走服务商默认（be 1a）。认不出的旧值照样原样交上来。 */
  organizerReasoningEffort: string | null;
  /** 索引模型现在能不能用，以及为什么不能（「还没指定索引模型」、档案停用 / 没勾 / 删了），同 `modelStatus`：那一句是后端的，原样显示。 */
  organizerModelStatus: ModelStatus;
  /**
   * 正文模型（作者 10-26：调研 `docs/调研-正文模型与交接-20261026.md` 第 2 步；同日改：「没有定义正文模型的时候，使用同一个模型，也建议使用相同的
   * handoff方法」），**限定名**，同 `organizerModel`；`null` = 没选：AI 写长段新正文时照样先写交接笔记、再交出去写，交给的是这一轮的对话模型。
   * **跟人走，不跟书走**：存在全局设置的 `writer` 那一格，同索引模型。
   */
  writerModel: string | null;
  /** 正文模型的思考深度。`null` = 不指定（那一格不发），同 `organizerReasoningEffort`。没选正文模型时用的是对话那一格，和这里无关。 */
  writerReasoningEffort: string | null;
  /**
   * 正文模型现在能不能用、为什么不能，同 `modelStatus`：那一句是后端的，原样显示。**没选时是 `{usable: true, reason: null}`**（用对话模型写，不是「还没指定」）；
   * 选了却用不了（档案删了 / 停用了 / 模型没勾）时后端不写、不悄悄换成对话模型，这一句就是作者看得到的那一处。
   */
  writerModelStatus: ModelStatus;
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
   * 所有服务商档案，每一档的 key 都已遮蔽。停用的也在里面——它要能被启用回来。
   *
   * **没有「当前那一档」了。** 顶层曾经有一组从 active 档案投影出来的
   * `baseUrl` / `apiKey` / `enabledModels` / `availableModels`，这一版连同 active 指针
   * 一起删了：多档可以同时启用，那几个字段的语义已经死了。面板里「我现在编辑的是
   * 哪一档」是纯前端状态，不在这份数据里，也不该在。
   */
  profiles: ProviderProfile[];
};

export type SettingsLoad =
  | { ok: true; settings: ModelSettings }
  | { ok: false; failure: WriteFailure };

export type SettingsSave = { ok: true } | { ok: false; failure: WriteFailure };

/** `PUT /settings/provider` 与 `POST /settings/provider/models` 共用的请求体。 */
export type ProviderBody = {
  /**
   * 写哪一档。**必填**：那个 ID 还不存在时 = **新建**那一档（后端合同 §3）。
   *
   * 曾经可以缺省，后端会回退到「当前那一档」——那个回退连同 active 指针一起没了，
   * 缺了现在直接 422。这是故意的：回退的后果是最难查的一种，**探测回来的模型列表
   * 被存进了另一个档案**，而屏幕上一切正常。
   *
   * **不许拿数组下标当它用**：删掉一档之后下标全部左移，作者以为在改 B，实际改的是
   * C，而 C 的 key 就这么被覆盖掉了。
   */
  profileId: string;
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
  /**
   * 协议。后端那一格是可选的：缺了保留原值，新建的那一档默认 `"openai"`。`ModelPanel` 保存和拉列表**一律带上**
   * （「看」状态下是存着的那一种，「编辑」里是草稿）；只有「新建档案」那一下不带，交给后端的默认。
   *
   * ~~发不发由「后端说过没有、作者改过没有」定（`protocolPart`）~~ —— 那一层是为老后端留的，后端合进来之后拆了，
   * 见 `ProviderProfile.protocol`。
   */
  protocol?: ProviderProtocol;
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
 * 只用在 `keyless` 这一个**后端后加上去的**布尔上：老一点的后端不回它，那时的答案是
 * `false`，不是「响应畸形」。而 `false` 恰好是保守的那一侧——「需要 key」，猜错了也
 * 不会替作者说出一句更强的话。
 *
 * **`enabled` 不走这一条。** 它没有保守的那一侧：猜 `true` 是把作者停用掉的档案说成
 * 在用，猜 `false` 是把他正在用的几档说成全停了。两个方向都是错说，所以缺了就拒绝。
 */
function isNullableBoolean(value: unknown): value is boolean | null | undefined {
  return value === undefined || value === null || typeof value === "boolean";
}

/**
 * `{usable: boolean, reason: string | null}`。**畸形就拒绝整份设置。**
 *
 * 不给它一个默认值：`usable: true` 会把一个用不了的模型画成正常的，`usable: false`
 * 配一个空 `reason` 又逼着界面自己编一句——而「不许编那一句」正是这个字段存在的理由。
 */
function parseStatus(value: unknown): ModelStatus | null {
  const held = record(value);
  if (held === null) return null;
  if (typeof held.usable !== "boolean") return null;
  if (!isNullableString(held.reason)) return null;
  return { usable: held.usable, reason: nullable(held.reason) };
}

/**
 * 扁平表里的一条。**四个字段都得在**，一个都不能凑：`qualified` 少了就没法发，
 * `providerName` / `model` 少了界面就只剩下 `qualified` 可显示，而那正是「显示用名字」
 * 要避开的那个字符串。
 */
function parseQualifiedModel(value: unknown): QualifiedModel | null {
  const held = record(value);
  if (held === null) return null;
  if (typeof held.qualified !== "string" || held.qualified === "") return null;
  if (typeof held.profileId !== "string") return null;
  if (typeof held.providerName !== "string") return null;
  if (typeof held.model !== "string") return null;
  /*
    上下文窗口那两格后加的、可缺（老回包没有）：缺 / `null` 是 `null`。**在但畸形就拒绝整份**，同这一层别的格子——一个认不出来的来源
    当成「默认值」画出来，作者读到的就是一句关于他的模型的假话。
  */
  const window = held.contextWindow;
  if (window !== undefined && window !== null && !(typeof window === "number" && Number.isFinite(window) && window > 0)) return null;
  const source = held.contextWindowSource;
  if (source !== undefined && source !== null && !CONTEXT_WINDOW_SOURCES.includes(source as ContextWindowSource)) return null;
  return {
    qualified: held.qualified,
    profileId: held.profileId,
    providerName: held.providerName,
    model: held.model,
    contextWindow: typeof window === "number" ? window : null,
    contextWindowSource: typeof window === "number" && typeof source === "string" ? (source as ContextWindowSource) : null,
  };
}

/** 一档里自定义过的上下文窗口（模型名 → token）。缺 / `null` 是 `{}`；在但不是这个形状就拒绝整份（同 `parseQualifiedModel`）。 */
function parseContextWindows(value: unknown): Record<string, number> | null {
  if (value === undefined || value === null) return {};
  const held = record(value);
  if (held === null) return null;
  const windows: Record<string, number> = {};
  for (const [model, tokens] of Object.entries(held)) {
    if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens <= 0) return null;
    windows[model] = tokens;
  }
  return windows;
}

/**
 * 扁平表。**缺席也是畸形**，和 `profiles` 那一条不一样。
 *
 * `profiles` 缺席可以当空列表，因为老后端本来就没有那一段。这张表不行：它是模型下拉
 * 唯一的数据源，认不出来就当空列表的话，界面会照着说一句「还没有可用的模型，先在上面
 * 启用一个档案并勾上模型」——那是一句**关于作者的配置的假话**，而他磁盘上那几档连同
 * 勾好的模型都还在。宁可具名拒绝。
 */
function parseModels(value: unknown): QualifiedModel[] | null {
  if (!Array.isArray(value)) return null;
  const models: QualifiedModel[] = [];
  for (const item of value) {
    const one = parseQualifiedModel(item);
    if (one === null) return null;
    models.push(one);
  }
  return models;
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
  // `enabled` 没有保守的默认值，见 `isNullableBoolean` 上面那一段。
  if (typeof held.enabled !== "boolean") return null;
  /*
    协议：必须是认得的那几种。缺席、`null`、认不出的值（`"gemini"`、数字）都**拒绝整份**，不当成 `"openai"`：当了
    的话屏幕上写「OpenAI 兼容」，作者勾个模型一保存，这一格就被发回去、把那一档改成了 OpenAI——磁盘上本来是
    什么，他再也看不到。~~缺席 / `null` 照缺席交上去（老后端）~~ —— 后端合进来之后每一档都回它，见 `ProviderProfile.protocol`。
  */
  if (!isProviderProtocol(held.protocol)) return null;
  const contextWindows = parseContextWindows(held.contextWindows);
  if (contextWindows === null) return null;
  return {
    contextWindows,
    id: held.id,
    name: held.name,
    baseUrl: held.baseUrl,
    apiKey: { configured: held.apiKey.configured, hint: nullable(held.apiKey.hint) },
    enabledModels: held.enabledModels,
    availableModels: held.availableModels,
    keyless: held.keyless === true,
    enabled: held.enabled,
    protocol: held.protocol,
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
  if (!isNullableString(held.model)) return null;
  if (!isNullableString(held.reasoningEffort)) return null;
  if (!isNullableString(held.configPath)) return null;
  const models = parseModels(held.models);
  if (models === null) return null;
  const modelStatus = parseStatus(held.modelStatus);
  if (modelStatus === null) return null;
  /*
    索引模型那三格（be 1a 加的）：**键必须在**，`null` 照常收。不像 `model` / `configPath` 那样放过缺席——前后端一起出包，不会有不回这三格的
    后端；缺了猜成 `null`，屏幕上就是一句「还没指定索引模型，索引不会开始」，作者会去重选一个，而他磁盘上那一个一直都在。
  */
  if (held.organizerModel === undefined || !isNullableString(held.organizerModel)) return null;
  if (held.organizerReasoningEffort === undefined || !isNullableString(held.organizerReasoningEffort)) return null;
  const organizerModelStatus = parseStatus(held.organizerModelStatus);
  if (organizerModelStatus === null) return null;
  /*
    正文模型那三格（正文模型第 1 步，be）同索引模型那三格：**键必须在**，`null` 照常收。缺了猜成 `null`，屏幕上就是「不选（用对话模型写）」，
    作者磁盘上选好的那一个一直都在，正文却一直是对话模型在写——作者 10-15 说过的「看似生效实则还在用之前模型」。
  */
  if (held.writerModel === undefined || !isNullableString(held.writerModel)) return null;
  if (held.writerReasoningEffort === undefined || !isNullableString(held.writerReasoningEffort)) return null;
  const writerModelStatus = parseStatus(held.writerModelStatus);
  if (writerModelStatus === null) return null;
  const profiles = parseProfiles(held.profiles);
  if (profiles === null) return null;
  return {
    models,
    model: nullable(held.model),
    modelStatus,
    reasoningEffort: nullable(held.reasoningEffort),
    organizerModel: nullable(held.organizerModel),
    organizerReasoningEffort: nullable(held.organizerReasoningEffort),
    organizerModelStatus,
    writerModel: nullable(held.writerModel),
    writerReasoningEffort: nullable(held.writerReasoningEffort),
    writerModelStatus,
    // 后端还没有这个键时是 `undefined` → `null`，面板据此退到不写路径那句话。
    configPath: nullable(held.configPath),
    profiles,
  };
}

export async function fetchModelSettings(): Promise<SettingsLoad> {
  // `?package=` 不传。**这条规矩的理由换过一次**：从前写的是「后端有默认选中
  // 包」，而包身份现在由一条专门的切包请求（`POST /packages/select`）来换，不再是
  // 个不动的默认值。结论没被推翻，反倒更该守——多传一个参数就是多一处能和它分家的
  // 地方，而那个「它」现在会动；另一头由代次兜着，见 `client.ts` 的
  // `PACKAGE_GENERATION_HEADER`。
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
 * 启用 / 删除失败时给作者看的那一句。
 *
 * **两条路的失败形状不一样，这是后端合同里的一处不对称**（§4 对 §5）：删除失败带
 * `reason`（「至少要留一个档案」「找不到这个档案」），启用/停用失败要么是 404
 * `detail: "profile not found"`（不是给人看的字），要么只有 `{saved: false}`。所以
 * 这一边前端必须自己有话——写一个假设两边形状相同的错误处理，作者会在失败时看到
 * 一句 `undefined`，或者干脆什么都看不到。
 *
 * 删除那一边仍然优先用服务端那句：四种人话已经在后端分好了，这一侧不再编一套。
 */
export const PROFILE_ENABLE_FAILED = "没能改这个档案的启用状态。";
export const PROFILE_ENABLE_MISSING = "这个档案已经不在了——它可能刚在别处被删掉。";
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

/** 启用/停用只写那一位，不动那一档的任何内容。 */
export type ProfileEnable = { ok: true } | { ok: false; reason: string };

/**
 * 启用或停用一档。**只发 `{enabled}`，不发这一档的任何内容。**
 *
 * 停用不是删除的温和版：`baseUrl`、key、勾选的模型必须一字不差地留着，启用回来还是
 * 那一份。所以这条路**不许顺手捎一次 `PUT /settings/provider`**——那是整写，一次
 * 「停用」就会把作者屏幕上还没保存的草稿落盘，或者把那一档的启用池清成空的。
 */
export async function setProviderProfileEnabled(
  profileId: string,
  enabled: boolean,
): Promise<ProfileEnable> {
  const path = `/settings/provider/profiles/${encodeURIComponent(profileId)}/enabled`;
  const answered = await request(path, "PUT", { enabled });
  if (!answered.ok) {
    const missing = answered.failure.kind === "http_404";
    return { ok: false, reason: missing ? PROFILE_ENABLE_MISSING : answered.failure.detail };
  }
  return record(answered.payload)?.saved === true
    ? { ok: true }
    : { ok: false, reason: PROFILE_ENABLE_FAILED };
}

/**
 * 删掉一档。
 *
 * 成功时**什么都不带回来**：没有 active 指针要移了。失败那一句优先用后端的
 * （「至少要留一个档案」「找不到这个档案」），那两条规则不在这一侧复制一份。
 */
export type ProfileDelete = { ok: true } | { ok: false; reason: string };

export async function deleteProviderProfile(profileId: string): Promise<ProfileDelete> {
  const answered = await request(
    `/settings/provider/profiles/${encodeURIComponent(profileId)}`,
    "DELETE",
  );
  if (!answered.ok) return { ok: false, reason: answered.failure.detail };
  const held = record(answered.payload);
  return held?.saved === true
    ? { ok: true }
    : { ok: false, reason: stringOrNull(held?.reason) ?? PROFILE_DELETE_FAILED };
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
 * 给这一档里一个模型设上下文窗口（token），`null` 清掉、回到默认值 / 128k（单 33 第一步；`PUT /settings/provider/profiles/{id}/context-window`）。
 * 只动全局设置；填一次（或清掉）之后，撞过「太长」记下的那一下作废（合同 `contextWindow.set.note`）。
 *
 * 失败那一句：档里没这个模型，后端回 400、原因是一句中文，原样给；没这一档回 404（原因是英文），换成同改名那一句。范围不对后端回 422——
 * 调用方先挡住（`CONTEXT_WINDOW_MIN` / `CONTEXT_WINDOW_MAX`），这里不另写一句。
 */
export type ContextWindowSave = { ok: true } | { ok: false; reason: string };
/** `saved` 不是 true（后端没确认）：界面上是「保存失败：未知错误」。 */
export const CONTEXT_WINDOW_SAVE_FAILED = "未知错误";

export async function setContextWindow(profileId: string, model: string, tokens: number | null): Promise<ContextWindowSave> {
  const path = `/settings/provider/profiles/${encodeURIComponent(profileId)}/context-window`;
  const answered = await request(path, "PUT", { model, tokens });
  if (!answered.ok) {
    const missing = answered.failure.kind === "http_404";
    return { ok: false, reason: missing ? PROFILE_RENAME_MISSING : answered.failure.detail };
  }
  return record(answered.payload)?.saved === true ? { ok: true } : { ok: false, reason: CONTEXT_WINDOW_SAVE_FAILED };
}

/**
 * 这本书的模型与 effort。
 *
 * **两个字段必须一起发。** 后端 `settings.py:142 write_agent()` 是整段重写
 * `{"agent": {...}}`，不是打补丁——只发 effort 会把作者选的模型一起清成 `null`。
 */
export async function saveAgent(body: {
  model: string | null;
  // 界面上发出去的总是五档里的一个；`null` 留在类型里，是因为后端照旧收（读的时候当 `medium`）。
  reasoningEffort: ReasoningEffort | null;
}): Promise<SettingsSave> {
  return saved(await request("/settings/agent", "PUT", body));
}

// ~~`saveEmbeddingModel`（`PUT /settings/embedding`，这本书用哪个嵌入模型）~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。

/**
 * 索引模型（`PUT /settings/organizer`，be 1a）。**限定名**，同 `saveAgent` 的 `model`；`null` = 不指定：后端把整格拿掉，索引停下（思考深度跟着没了）。
 *
 * 和对话、嵌入是**第三条独立的路**：索引模型给每章做摘要、名字、伏笔账，一章问一次，作者多半要挑一个便宜的，不该和对话绑在一起。
 * 不带 `profileId`：限定名里已经有档案了（后端两种都认，带两份就是两处能分家的地方）。
 *
 * 思考深度 `null` = 不指定（发给服务商时那一格不带，走服务商默认），**不是**「读成 mid」——这一条和对话那一格不一样（`effortChoice`），
 * 界面上给了「不指定」这一档（`IndexSection`）。后端只收五档和 `null`。
 */
export async function saveOrganizerModel(body: {
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
}): Promise<SettingsSave> {
  return saved(await request("/settings/organizer", "PUT", body));
}

/**
 * 正文模型（`PUT /settings/writer`，正文模型第 1 步，be）。body 同 `saveOrganizerModel`：**限定名**、不带 `profileId`；`model: null` = 不选，后端整格拿掉，
 * 写正文回到这一轮的对话模型（作者 10-26 改：不选也走交接）。思考深度 `null` = 不指定（那一格不发）。
 */
export async function saveWriterModel(body: {
  model: string | null;
  reasoningEffort: ReasoningEffort | null;
}): Promise<SettingsSave> {
  return saved(await request("/settings/writer", "PUT", body));
}

// ---------------------------------------------------------------------------
// 作品文件夹（works root）
// ---------------------------------------------------------------------------

/**
 * 程序去哪个文件夹里找书。
 *
 * 这一格是作者 2026-09-08 亲自裁的：「设置里我自己填个文件夹」。它堵的是一个已经
 * 上线的洞——他的书在一个文件夹里，而「切换作品」只认另一个，于是名单是空的，连
 * 「切回我现在开着的这一部」都是 404，屏幕上没有一个字说程序去哪儿找过。
 *
 * **这一轮不搬任何文件，不建任何文件夹**（同一条裁决的后半句）。填一个还不存在的
 * 文件夹照样存得下去，只是 `exists` 回 `false`。
 */
export type WorksRoot = {
  /**
   * 作者填进去的**原文**，没填过是 `""`。
   *
   * 存原文而不是展开后的路径：他填 `~/书`，回读还得是 `~/书`。存展开后的那一份，
   * 换一台机器（或者换个用户名）之后配置文件里躺着的就是一条别人的绝对路径，而他
   * 记得自己填的是那个波浪号。
   */
  worksRoot: string;
  /**
   * 真正生效的那个绝对路径（`~` 已展开）。
   *
   * **一个字都不在前端拼**，理由和 `configPath` 那一条一模一样：`~` 怎么展开、环境
   * 变量赢不赢，只有后端进程知道；照着猜出来的那一条迟早和真的那一条分家，而这一行
   * 恰恰是作者用来确认「程序到底去哪儿找」的唯一一行。
   */
  effective: string;
  /**
   * 谁赢了：`"env"` / `"settings"` / `"default"`。
   *
   * **故意留成裸字符串**，和 `reasoningEffort` 同一条：认不认得这个值是界面的事，
   * 由 `settings/panel.ts` 的 `worksRootLocked()` 单独回答。收成三选一的联合类型，
   * 后端哪天多一个来源，这一侧会把整份响应判成畸形——而后端一个字都没错。
   */
  source: string;
  /**
   * 这个文件夹现在存在不存在。
   *
   * **缺了就拒绝，不给默认值**，和 `enabled` 同一条：猜 `true` 是把一个不存在的
   * 文件夹说成好的（作者会以为名单空是别的原因），猜 `false` 是冤枉一个好文件夹
   * （他会去改一个本来就对的设置）。两个方向都是错说。
   */
  exists: boolean;
  /**
   * 不填作品文件夹时用的那个（运行文件夹的 `data`）里有几本书。
   *
   * 作者朋友 10-11 换版本：旧设置里的作品文件夹是一条绝对路径，跟着 data 复制过来，指的地方没了，选书那一页一本
   * 都没有，书其实就在新版的 data 里。选书那一页拿它问「要改回用 data 吗？」（`packages/library.ts` 的
   * `worksRootGone`）。数书的尺和书单是后端同一份（`storage.package_names`），所以也不在这儿数。缺了同样拒绝：
   * 猜 0 是瞒下 data 里的书，猜别的是编本数。
   */
  defaultPackageCount: number;
};

export type WorksRootLoad =
  | { ok: true; worksRoot: WorksRoot }
  | { ok: false; failure: WriteFailure };

const WORKS_ROOT_MALFORMED = "/settings/works-root 的响应不是作品文件夹的形状。";

function parseWorksRoot(payload: unknown): WorksRoot | null {
  const held = record(payload);
  if (held === null) return null;
  // **不过 `nullable()`**：`""` 在这一条上是一个真的状态（「没填过，用默认」），
  // 归一成 `null` 就和「后端没回这个键」混成了一件事。
  if (typeof held.worksRoot !== "string") return null;
  if (typeof held.effective !== "string") return null;
  if (typeof held.source !== "string") return null;
  if (typeof held.exists !== "boolean") return null;
  const count = held.defaultPackageCount;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 0) return null;
  return {
    worksRoot: held.worksRoot,
    effective: held.effective,
    source: held.source,
    exists: held.exists,
    defaultPackageCount: count,
  };
}

/**
 * 读和写回来的是**同一个东西**，所以只有这一处解析。
 *
 * **这条 PUT 不走 `saved()`。** 它答的是这份模型本身，不是 `{saved: true}`——过一次
 * `saved()`，`payload.saved` 是 `undefined`，每一次保存都会被判成失败，而磁盘上其实
 * 已经写进去了。作者看到的是一句「没能保存」加一个其实已经改掉的设置，他会再存一遍、
 * 再看一次同样的话。这是这一格最容易出的那个 bug。
 */
function worksRootOf(answered: Awaited<ReturnType<typeof request>>): WorksRootLoad {
  if (!answered.ok) return answered;
  const parsed = parseWorksRoot(answered.payload);
  return parsed === null
    ? { ok: false, failure: { kind: "invalid_response", detail: WORKS_ROOT_MALFORMED } }
    : { ok: true, worksRoot: parsed };
}

export async function fetchWorksRoot(): Promise<WorksRootLoad> {
  return worksRootOf(await request("/settings/works-root", "GET"));
}

/**
 * 写这一项。**空串是「把这个键删掉、退回默认」，不是「别动」。**
 *
 * 所以这个键**每一次都发**：写成 `worksRoot === "" ? {} : {worksRoot}`，或者拿
 * `null` 去表示空，作者清空输入框再按保存，屏幕上会说「已保存」而磁盘上那条路径
 * 一动不动——他下一次打开设置看到的还是它。
 *
 * 保存成功回来的那一份**要原样用到屏幕上**（`effective` / `source` / `exists`）：
 * 展开 `~`、判断谁赢、看文件夹在不在，三件事都只有后端做得了。
 */
export async function saveWorksRoot(worksRoot: string): Promise<WorksRootLoad> {
  return worksRootOf(await request("/settings/works-root", "PUT", { worksRoot }));
}

/**
 * 备份文件夹（EXP-BATCH46 第 1 条，后端 `backend/auto_backup.py`）：书有改动时自动备份到这里，「立即备份」也备到这里。
 *
 * 和作品文件夹那一格同一个口径：存作者填的**原文**，`effective` 是后端展开以后的绝对路径（没填是 `""`），`exists` 后端看。
 * 不替作者建这个文件夹。没有 `source`：这一格没有环境变量顶着。
 */
export type BackupRoot = { backupRoot: string; effective: string; exists: boolean };

export type BackupRootLoad = { ok: true; backupRoot: BackupRoot } | { ok: false; failure: WriteFailure };

const BACKUP_ROOT_MALFORMED = "/settings/backup-root 的响应不是备份文件夹的形状。";

function backupRootOf(answered: Awaited<ReturnType<typeof request>>): BackupRootLoad {
  if (!answered.ok) return answered;
  const held = record(answered.payload);
  if (
    held === null ||
    typeof held.backupRoot !== "string" ||
    typeof held.effective !== "string" ||
    typeof held.exists !== "boolean"
  ) {
    return { ok: false, failure: { kind: "invalid_response", detail: BACKUP_ROOT_MALFORMED } };
  }
  return { ok: true, backupRoot: { backupRoot: held.backupRoot, effective: held.effective, exists: held.exists } };
}

export async function fetchBackupRoot(): Promise<BackupRootLoad> {
  return backupRootOf(await request("/settings/backup-root", "GET"));
}

/** 同 `saveWorksRoot`：键每一次都发，空串是「关掉备份」。 */
export async function saveBackupRoot(backupRoot: string): Promise<BackupRootLoad> {
  return backupRootOf(await request("/settings/backup-root", "PUT", { backupRoot }));
}

/** 「立即备份」里一本书的结果：`title` 是书架上的书名；没备成时 `reason` 是后端给作者看的那一句。 */
export type BackupRunItem = { name: string; title: string; ok: boolean; reason: string | null };

export type BackupRunResult = { ok: true; results: BackupRunItem[] } | { ok: false; failure: WriteFailure };

const BACKUP_RUN_MALFORMED = "/backups/run 的响应不是备份结果的形状。";

/**
 * 「立即备份」：书架上每一本各备一次（`POST /backups/run`）。没设备份文件夹、备份文件夹找不到时后端回 409，`failure.detail` 是那一句。
 */
export async function runBackups(): Promise<BackupRunResult> {
  const answered = await request("/backups/run", "POST");
  if (!answered.ok) return answered;
  const raw = record(answered.payload)?.results;
  if (!Array.isArray(raw)) return { ok: false, failure: { kind: "invalid_response", detail: BACKUP_RUN_MALFORMED } };
  const results: BackupRunItem[] = [];
  for (const row of raw) {
    const one = record(row);
    if (
      one === null ||
      typeof one.name !== "string" ||
      typeof one.title !== "string" ||
      typeof one.ok !== "boolean" ||
      !(typeof one.reason === "string" || one.reason === null)
    ) {
      return { ok: false, failure: { kind: "invalid_response", detail: BACKUP_RUN_MALFORMED } };
    }
    results.push({ name: one.name, title: one.title, ok: one.ok, reason: one.reason });
  }
  return { ok: true, results };
}

// ---------------------------------------------------------------------------
// ~~协作 · 接着哪条对话（⑤）：`CollaborationSettings`、`fetchCollaborationSettings`、`saveCollaborationSettings`（`GET` / `PUT /settings/collaboration`）~~
// ——EXP-BATCH13 单 32（作者 11-10）删掉了「跨章 + 超时另开」，那两项设置（超时时间、跨章直接开新对话）连同这条路由前后端一起拿掉。
// 「这本书上次开着哪条对话」另走 `api/openThread.ts`（存在协作库，不在用户设置里）。
// ---------------------------------------------------------------------------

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
