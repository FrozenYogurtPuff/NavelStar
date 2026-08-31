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
 * - `409` —— 这条脉络已经钉在另一个焦点上。作者能做的事：换回原来的焦点，或者
 *   在新焦点上开一条新脉络。
 * - `422 协作历史无法读取` —— 作品包里的协作记录这一版读不动。这一条**不许**
 *   提示作者「换个焦点」（换了也读不动，只会让他以为是自己钉错了），**不许**
 *   清作品包，那句话原样显示。
 * - 连不上 —— 后端没起。
 *
 * 409 与 422 都出现在「流开始之前」，长得最像；把 422 当成 409 处理，作者会去
 * 换焦点、换不好就去动作品包，而正确的做法是保留作品包联系支持人员。所以这里
 * 按**状态码加那句话本身**分，不按「反正都是流没开起来」合并。
 */

export type ChatFailureKind =
  | "model_not_configured"
  | "model_unavailable"
  | "focus_conflict"
  | "history_unreadable"
  | "unreachable"
  | "other";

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
 * 所以这里只在**这一个错误码**上换成前端的说法。`model_unavailable`、409、422
 * 照旧原样转发——它们那几句话现在都还是对的。
 *
 * 这句话里**不许出现任何环境变量名**。作者接下来该按的是那个「去设置里配」的
 * 按钮，而不是去改一个 shell 配置。
 */
export const MODEL_NOT_CONFIGURED_SENTENCE =
  "还没配模型。在「项目设置 · 模型」里填好 Base URL 和 API key，再挑一个要用的模型。";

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
  if (status === null) {
    return {
      kind: "unreachable",
      message: "连不上本机后端。",
      remedy: "启动后端后再试一次。",
      disablesChat: false,
    };
  }

  if (status === 503 && errorCodeOf(body) === "model_not_configured") {
    return {
      kind: "model_not_configured",
      // 故意**不**读 `detailOf(body)`，见上面那段。
      message: MODEL_NOT_CONFIGURED_SENTENCE,
      // 下一步是界面上那个「去设置里配」的按钮。写成 remedy 会在停用态里被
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
      // 服务端那句「这本书指定的模型本机没有，去设置里选」原样用。
      message: detailOf(body) ?? "这本书指定的模型在这台机器上没有启用。",
      // 下一步是界面上那个「去设置里配」的按钮，不是一句话。写成 remedy 会在
      // 停用态里被 `Notice` 丢掉（它只渲染 message），等于什么都没说。
      remedy: null,
      disablesChat: true,
    };
  }

  if (status === 409) {
    return {
      kind: "focus_conflict",
      message: detailOf(body) ?? "这条协作脉络已钉在另一个焦点上。",
      remedy: "回到原来的焦点接着说，或在这个焦点上开一条新的脉络。",
      disablesChat: false,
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

  return {
    kind: "other",
    message: detail ?? errorCodeOf(body) ?? `服务返回了 ${status}。`,
    remedy: null,
    disablesChat: false,
  };
}
