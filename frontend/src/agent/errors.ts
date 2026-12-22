import { GENERIC_FAILURE_SENTENCE, isAscii, serverFailureReason, UNREACHABLE_REASON } from "../failureReason";
import { AUTO_RETRIED_PREFIX } from "./autoRetry";

/**
 * `/agent/chat` 的失败分流。
 *
 * 这条路上有五种失败长得像但要说完全不同的话，而且**说错话的代价不对称**：
 *
 * - `503 model_not_configured` —— 作者没配模型。对话面停用并说明；写作、历史
 *   版本、导入导出照常（后端实测五个写入端点 200），所以这一条**只停对话面**。
 *   **这一条的话由前端说**，见 `MODEL_NOT_CONFIGURED_SENTENCE`——是这条路上唯一
 *   一处不转发服务端 detail 的地方。
 * - `503 model_unavailable` —— 配了，但**这本书指定的那个**在这台机器上没启用
 *   （后端 `settings.py:configured_model()`：`model` 不在 `enabledModels` 里）。
 *   停对话面的动作和上一条一样，要说的话不一样：上一条是「去配一个」，这一条是
 *   「你配过，但不是这一个，去选」。合并成一条，作者会照着「还没配」的说法再配
 *   一遍服务商，而 Base URL 和 key 本来就是好的——他要改的是这本书选中的模型。
 * - `422 协作历史无法读取` —— 作品包里的协作记录这一版读不动。这一条**不许**
 *   猜成作者能自行修复的冲突，**不许**清作品包，那句话原样显示。
 * - 连不上 —— 后端没起。
 * - 其余失败（包括未知的 `409`）——保留服务端 detail，落到通用失败；不能再把
 *   `409` 解释成「对话钉在另一个焦点」，因为作者 2026-09-16 已取消对话归属。
 *
 * 一轮跑到一半出的错（作者 10-21 转来的使用意见第 5 条：「出错时把原因说成人话」）另走 `classifyRunError` / `classifyRunFailure`：后端认得出
 * 的几类（`RUN_ERROR` 带 `code`，`backend/run_errors.py`）照 code 摆那一句中文；流的格式不对（`@ag-ui/client` 的校验器）在这里认；认不出的
 * 照旧摆原文。原文都收进 `detail`，界面上「详情」点开才看得到。「一直这样就先看看后端还在不在」只有连不上后端那一类说。几句话和后端同一份：
 * `contracts/run-errors.json`。
 */

export type ChatFailureKind =
  | "model_not_configured"
  | "model_unavailable"
  | "history_unreadable"
  | "unreachable"
  | RunErrorCode
  | "stream_malformed"
  | "other";

/** 后端认得出、`RUN_ERROR` 带着的那几类（`backend/run_errors.py` 的 `RUN_ERROR_SENTENCES`）。 */
export type RunErrorCode =
  | "empty_reply"
  | "context_too_long"
  | "provider_auth"
  | "provider_not_found"
  | "provider_rate_limit"
  | "provider_unavailable"
  // AITRUST 第 5 条（作者 12-22）：余额不足 / 额度用完 / 欠费、请求被内容审核拦下、一轮 100 步到顶（后端 `run_errors.py` 认）。
  | "provider_billing"
  | "provider_content_blocked"
  | "step_limit"
  /*
    对话本身太长（长对话第二步，单 33；合同 `contracts/long-chat-2.json` 的 `tooLong`）：不叫作者缩小范围——缩小范围没用。后端报这一句的同时已经在后台开压，
    协作栏等它压完把那一句重发一次（`CollabThread` 的 `tooLongFailure`），还不行给「压缩」「＋ 新对话」两颗。
  */
  | "thread_too_long";

/** 每一类那一句（同 `contracts/run-errors.json` 的 `backend`，`errors.test.ts` 逐字比）。界面照 code 摆这一句，不用后端 `message` 那一份。 */
export const RUN_ERROR_SENTENCES: Readonly<Record<RunErrorCode, string>> = {
  // 单 copy-pass B 段（be COPYB ae783eb 改了合同 backend 那一节，这里照抄）。
  empty_reply: "模型未返回回复，常见原因是读取的内容过多。请缩小范围（少读几章、先不读设定卡）后重试。",
  context_too_long: "本轮内容超出了模型可接受的长度。请缩小范围后重试，或换用上下文更长的模型。",
  provider_auth: "服务商拒绝了请求：密钥可能有误或已过期，或该模型未开通。请在「设置 · 模型」中检查。",
  provider_not_found: "服务商找不到该模型：模型名称可能有误，或该接口未开通此模型。请在「设置 · 模型」中检查。",
  // ~~「或额度已用完」~~（AITRUST 第 5 条）：额度用完另是一类（`provider_billing`），稍后重试也没用。
  provider_rate_limit: "请求过于频繁，请稍后重试。",
  provider_unavailable: "服务暂时无法响应，请稍后重试。",
  provider_billing: "服务商账户余额不足或额度已用完。请充值，或在「设置 · 模型」中换用其他服务商。",
  provider_content_blocked: "服务商的内容审核拦截了本次请求。请修改相关内容后重试，或换用其他模型。",
  step_limit: "本轮已达到 100 步上限，已停止。已提出的修改保留在提议列表中，发送「继续」可以接着做。",
  // 单 33 第二步返修 b（作者 11-11 批的原句，be `run_errors.py` / 合同 run-errors.json 同一句）；~~「这条对话已经太长了，模型接不下。压缩一下前面的轮次，或者开一个新对话接着聊。」~~
  thread_too_long: "对话长度已超出模型的上下文窗口。请压缩之前的轮次，或新建对话继续。",
};

/** 流的格式不对（`@ag-ui/client` 校验器报的 `AGUIError`，上一单交错工具调用就是这种）：后端好好的，再问一次通常就好。 */
/*
  单 copy-pass B 段（常见软件说法，合同 `contracts/run-errors.json` 的 `frontend` 同步改）：~~这一轮回复的格式乱了，再问一次通常就好；一直这样请把详情发给我们。~~
  ~~连不上本机后端。~~ ~~再问一次；一直这样就先看看后端还在不在。~~ ~~连接中途断了。~~ ~~这一轮没有说完：~~ ~~再问一次。~~
*/
/** 一轮失败那一块的标题（单 copy-pass B 段，~~无响应~~）。 */
export const FAILED_ROUND_TITLE = "请求失败";
export const STREAM_MALFORMED_SENTENCE ="回复格式错误，重试通常可以解决；如果一直出现，请将详情反馈给我们。";
/** 连不上后端：**只有这一类**说「检查本机服务是否在运行」。和历史面板那一句（`history/versions.ts` 的 `reasonOf`）同一句。 */
export const UNREACHABLE_SENTENCE = UNREACHABLE_REASON;
export const UNREACHABLE_REMEDY = "请重试；如果一直出现，请检查本机服务是否在运行。";
/** 流到一半连接断了（读流时的网络错误，CONTROL 10-21 定）：也算连不上后端那一类，补救同一句。 */
export const STREAM_INTERRUPTED_SENTENCE = "连接中断。";
/** 认不出的：原文照旧摆在这一句后面。 */
export const UNKNOWN_FAILURE_PREFIX = "回复未完成：";
export const UNKNOWN_FAILURE_REMEDY = "请重试。";

export type ChatFailure = {
  readonly kind: ChatFailureKind;
  /** 给作者看的那句话。服务端给了自己的措辞时，**原样**用它的。 */
  readonly message: string;
  /**
   * 作者接下来能做的事；`null` 表示没有作者自己能做的事。
   *
   * `history_unreadable` 永远是 `null`：这一条唯一正确的下一步在 `message`
   * 那句话里（保留作品包、联系支持人员），我们再补一句就是在猜。
   */
  readonly remedy: string | null;
  /** 这一类失败要不要把整个对话面停用（而不只是这一轮失败）。 */
  readonly disablesChat: boolean;
  /** 原文（服务商 / 后端 / 校验器说的那一行），界面上「详情」点开才看得到，方便作者截图给我们。没有就不出「详情」。 */
  readonly detail?: string | null;
};

/** 协作历史读不动时服务端那句话的开头。整句由服务端给，这里只用来认出它。 */
const HISTORY_UNREADABLE_PREFIX = "协作历史无法读取";

/**
 * 「还没配模型」这一句，**由前端说，不转发服务端的 detail**。
 *
 * 这条路上别处的规矩是「服务端自己那句话原样用」，这里是唯一的例外，理由是那句话
 * 现在指错了地方：后端 `agent.py:142` 说的是「请设置 `NAVELSTAR_AGENT_MODEL` 或
 * `OPENAI_MODEL`」——那是**项目设置面板落地之前**的配置方式，现在配模型的地方是
 * 面板，而「不许回落到环境变量」正是这一轮的安全口径。照转发，等于产品亲手把作者
 * 指去一条自己已经废掉的路，而且和口径唱反调。
 *
 * 所以这里只在**这一个错误码**上换成前端的说法。`model_unavailable`、422 和
 * 其余通用失败照旧原样转发。
 *
 * 这句话里**不许出现任何环境变量名**。作者接下来该按的是那个「前往设置」的
 * 按钮，而不是去改一个 shell 配置。
 */
// ~~「项目设置 · 模型」~~——作者 11-15：书里的设置是图标栏「设置」那一页，「项目设置」那个名字没了（前端自己的这一句 c809529 先改；合同 run-errors 那两句 be SETTINGSNAME 11e4958 改了、上面 `RUN_ERROR_SENTENCES` 照抄）。
export const MODEL_NOT_CONFIGURED_SENTENCE =
  "尚未配置模型。请在「设置 · 模型」中填写 Base URL 和 API key，并选择要使用的模型。";

/** 状态码失败、后端一句话都没给时那一句（同 `failureReason.ts` 的 `serverFailureReason` 那一句；单 copy-pass A 段补 2：上屏的失败句里不再有「服务返回了」）。 */
export const statusFailureSentence = (status: number): string => serverFailureReason({ kind: `http_${status}`, detail: "" });

type ErrorBody = { error?: unknown; detail?: unknown };

function detailOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const detail = (body as ErrorBody).detail;
  return typeof detail === "string" && detail !== "" ? detail : null;
}

function errorCodeOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const code = (body as ErrorBody).error;
  return typeof code === "string" && code !== "" ? code : null;
}

/**
 * @param status HTTP 状态码；`null` 表示请求根本没发出去 / 没有响应。
 * @param body   已经解析好的响应体，解析不了就传 `null`。
 */
export function classifyChatFailure(status: number | null, body: unknown): ChatFailure {
  /*
    连不上后端：请求根本没出去（打包版里后端没起），或者 vite 的反代说后端不在（开发时，`vite.config.ts` 回 `503 backend_unreachable`），
    或者路上别的网关回 502 / 504。~~「启动后端后再试一次」~~：作者分不清哪一回是一时没连上，先说再问一次。
  */
  if (status === null || (status === 503 && errorCodeOf(body) === "backend_unreachable") || status === 502 || status === 504) {
    return {
      kind: "unreachable",
      message: UNREACHABLE_SENTENCE,
      remedy: UNREACHABLE_REMEDY,
      disablesChat: false,
      detail: status === null ? null : detailOf(body) ?? statusFailureSentence(status),
    };
  }

  if (status === 503 && errorCodeOf(body) === "model_not_configured") {
    return {
      kind: "model_not_configured",
      // 故意**不**读 `detailOf(body)`，见上面那段。
      message: MODEL_NOT_CONFIGURED_SENTENCE,
      // 下一步是界面上那个「前往设置」的按钮。写成 remedy 会在停用态里被
      // `Notice` 丢掉（它只渲染 message），等于什么都没说。
      remedy: null,
      disablesChat: true,
    };
  }

  /*
    和上一条分开写，**不是**复用。两者都是 `503` + `disablesChat`，看起来正好可以
    合成 `["model_not_configured", "model_unavailable"].includes(code)`，但那样
    `kind` 就只剩一个，界面再也分不出该说哪句话——而这两句话指向的下一步不同。
    分流的成本在这里（多五行），合并的成本在作者那里（照错的说明改错的东西）。
  */
  if (status === 503 && errorCodeOf(body) === "model_unavailable") {
    return {
      kind: "model_unavailable",
      // 服务端那句「这本书指定的模型本机没有，请前往设置重新选择」原样用。
      message: detailOf(body) ?? "此作品指定的模型在本机未启用。",
      // 下一步是界面上那个「前往设置」的按钮，不是一句话。写成 remedy 会在
      // 停用态里被 `Notice` 丢掉（它只渲染 message），等于什么都没说。
      remedy: null,
      disablesChat: true,
    };
  }

  const detail = detailOf(body);
  if (status === 422 && detail !== null && detail.startsWith(HISTORY_UNREADABLE_PREFIX)) {
    return {
      kind: "history_unreadable",
      message: detail,
      remedy: null,
      disablesChat: true,
    };
  }

  // 没有 detail 时不摆后端那个英文 error 码（单 copy-pass A 段第 3 条），说通用一句、码收进「详情」；连码都没有才说状态码。
  const code = errorCodeOf(body);
  return {
    kind: "other",
    message: detail ?? (code !== null ? GENERIC_FAILURE_SENTENCE : statusFailureSentence(status)),
    remedy: null,
    disablesChat: false,
    detail: detail === null && code !== null ? code : undefined,
  };
}

/**
 * 拿到的不是对话流（2xx，却是一页网页或一份 JSON）：端口上答话的不是这个后端。同连不上后端那一类说。只认这两种：`text/plain` 不算——
 * 没写类型的回包（测试里那几种）就是它。
 */
export function notEventStream(contentType: string | null): ChatFailure | null {
  const type = (contentType ?? "").toLowerCase();
  if (!type.startsWith("text/html") && !type.includes("application/json")) return null;
  return {
    kind: "unreachable",
    message: UNREACHABLE_SENTENCE,
    remedy: UNREACHABLE_REMEDY,
    disablesChat: false,
    detail: `返回的内容不是对话流（${contentType}）。`,
  };
}

function isRunErrorCode(value: unknown): value is RunErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RUN_ERROR_SENTENCES, value);
}

/** `RUN_ERROR` 里收着的原文（后端 `rawEvent.detail`，打过码的那一行）。 */
function rawDetailOf(event: { rawEvent?: unknown }): string | null {
  const raw = event.rawEvent;
  if (typeof raw !== "object" || raw === null) return null;
  const detail = (raw as { detail?: unknown }).detail;
  return typeof detail === "string" && detail !== "" ? detail : null;
}

/** 这一次失败之前后端已经自动重试过一次（合同 `contracts/auto-retry.json` 的 `runError`：`rawEvent.autoRetried`）。没有这一格（老后端）当没重试过。 */
function rawAutoRetried(event: { rawEvent?: unknown }): boolean {
  const raw = event.rawEvent;
  return typeof raw === "object" && raw !== null && (raw as { autoRetried?: unknown }).autoRetried === true;
}

/**
 * 后端发来的那一条 `RUN_ERROR`（`makeChatFetch` 在流里截到的）：带着认得出的 `code` 就摆那一句，认不出的摆原文。原文进 `detail`。
 * 已经自动重试过一次（`rawEvent.autoRetried`）：那一句前面加「已自动重试 1 次。」（作者 11-11「重试的话，上一次也提示」；后端 `message` 不另加前缀）。
 */
export function classifyRunError(event: { message?: unknown; code?: unknown; rawEvent?: unknown }): ChatFailure {
  const detail = rawDetailOf(event);
  const said = typeof event.message === "string" && event.message !== "" ? event.message : null;
  const retried = rawAutoRetried(event) ? AUTO_RETRIED_PREFIX : "";
  if (isRunErrorCode(event.code)) {
    return { kind: event.code, message: `${retried}${RUN_ERROR_SENTENCES[event.code]}`, remedy: null, disablesChat: false, detail: detail ?? said };
  }
  // 后端一句话都没给（单 copy-pass A 段第 3 条，~~「这一轮没有说完：Run failed」~~）、给的是英文（A 段补 2）：说通用一句，原文收进「详情」。
  // 给了中文的照旧摆原文（认不出的不编）。
  if (said === null || isAscii(said)) return { kind: "other", message: `${retried}${GENERIC_FAILURE_SENTENCE}`, remedy: null, disablesChat: false, detail: detail ?? said };
  return { kind: "other", message: `${retried}${UNKNOWN_FAILURE_PREFIX}${said}`, remedy: UNKNOWN_FAILURE_REMEDY, disablesChat: false, detail };
}

/** `@ag-ui/client` 校验器那几句的开头（`verifyEvents`）：同一份包里没认出 `AGUIError` 的类时，照话认。 */
const VERIFIER_PREFIXES = ["Cannot send ", "First event must be "];

/**
 * 一轮跑到一半抛到 `useAgUiRuntime` 的 `onError` 里的错（流里的 `RUN_ERROR` 已经由 `makeChatFetch` 先认过了，这里只管别的）：校验器的
 * `AGUIError` 是「格式乱了」，别的认不出、摆原文。
 */
export function classifyRunFailure(error: unknown, isVerifierError: (error: unknown) => boolean): ChatFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (isVerifierError(error) || VERIFIER_PREFIXES.some((prefix) => message.startsWith(prefix))) {
    return { kind: "stream_malformed", message: STREAM_MALFORMED_SENTENCE, remedy: null, disablesChat: false, detail: message };
  }
  // 英文的（`network error` 之类）不上屏（单 copy-pass A 段补 2）：说通用一句，原文收进「详情」；中文的照旧接在「这一轮没有说完：」后面。
  if (isAscii(message)) return { kind: "other", message: GENERIC_FAILURE_SENTENCE, remedy: null, disablesChat: false, detail: message };
  return { kind: "other", message: `${UNKNOWN_FAILURE_PREFIX}${message}`, remedy: UNKNOWN_FAILURE_REMEDY, disablesChat: false, detail: null };
}

/** 流到一半读不下去了（`makeChatFetch` 读响应体时那一下抛的网络错误）：连不上后端那一类，原话进详情。 */
export function streamInterrupted(error: unknown): ChatFailure {
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return { kind: "unreachable", message: STREAM_INTERRUPTED_SENTENCE, remedy: UNREACHABLE_REMEDY, disablesChat: false, detail };
}
